-- A configured point provides the dated terms for any shift at that point.
create or replace function app_private.staff_pay_policy_at_point(p_user uuid,p_location uuid,p_day date) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare point_terms app_private.location_pay_policy_version; employee_terms jsonb;
begin
  select v.* into point_terms from app_private.location_pay_policy_version v
  join public.location l on l.id=v.location_id
  join public.staff_member s on s.user_id=p_user and s.partner_id=l.partner_id
  where v.location_id=p_location and v.effective_from<=p_day order by v.effective_from desc limit 1;

  if point_terms.policy is null then
    return app_private.staff_pay_policy(p_user,p_day);
  end if;

  select terms into employee_terms from app_private.employee_pay_version
  where employee_id=p_user and effective_from<=p_day order by effective_from desc limit 1;
  if employee_terms->>'kind'='trainee' and p_day between (employee_terms->>'start')::date and (employee_terms->>'end')::date then
    point_terms.policy:=jsonb_set(point_terms.policy,
      case when point_terms.policy->>'mode'='legacy' then '{fee_minor}'::text[] else '{floor_minor}'::text[] end,
      employee_terms->'floor');
  end if;
  return point_terms.policy || jsonb_build_object('point_pay',jsonb_build_object('location_id',p_location,
    'effective_from',point_terms.effective_from,'scheme_id',point_terms.scheme_id,'scheme_version',point_terms.scheme_version));
end $$;

delete from app_private.client_command where fn='public.staff_location_pay_set(uuid,uuid,boolean,date,int)'::regprocedure;
drop function public.staff_location_pay_set(uuid,uuid,boolean,date,int);
comment on table app_private.staff_location_pay_version is
  'Archived employee activation history retained for backup and restore. Current payroll terms are selected by point and date.';

create function public.staff_location_pay_covered(p_partner uuid,p_locations uuid[]) returns boolean
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  perform app_private.require_user();
  if not app_private.has_perm('staff.manage',p_partner) then
    perform app_private.require_perm('staff.create',p_partner);
  end if;
  perform app_private.check_staff_locations(p_partner,p_locations);
  return not exists (
    select 1 from public.location l where l.id=any(p_locations) and (l.status<>'active' or (
      select v.policy from app_private.location_pay_policy_version v
      where v.location_id=l.id and v.effective_from<=app_private.local_today(l.id)
      order by v.effective_from desc limit 1
    ) is null)
  );
end $$;

revoke all on function public.staff_location_pay_covered(uuid,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.staff_location_pay_covered(uuid,uuid[]) to authenticated;
insert into app_private.client_command(fn) values ('public.staff_location_pay_covered(uuid,uuid[])');

create or replace function app_private.shift_motivation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare claimed_point uuid; basis bigint; policy jsonb; declared bigint; staff_count integer; solo_shift uuid;
begin
  if tg_op='INSERT' then
    -- shift_store tries INSERT first. On conflict, the UPDATE trigger uses the
    -- saved terms and handles the actual state transition.
    if exists (
      select 1 from public.work_shift w where w.employee_id=new.employee_id and w.location_id=new.location_id and w.day=new.day
      for key share
    ) then
      return new;
    end if;
    new.pay_policy:=app_private.staff_pay_policy_at_point(new.employee_id,new.location_id,new.day);
  else
    new.pay_policy:=old.pay_policy;
    if old.status='closed' then
      new.counts_as_exit:=old.counts_as_exit;
      if (new.cash_minor,new.card_minor) is not distinct from (old.cash_minor,old.card_minor)
        and not coalesce(old.pay_policy ? 'automatic',false) then
        new.earned_minor:=old.earned_minor;
        new.rate_bp:=old.rate_bp;
        new.shift_fee_minor:=old.shift_fee_minor;
        return new;
      end if;
    end if;
  end if;
  if new.status<>'closed' then return new; end if;
  if tg_op='INSERT' or old.status<>'closed' then
    -- INSERT ... ON CONFLICT returns the winner, including when concurrent
    -- reports arrived through different point or supervisor entry points.
    insert into app_private.employee_daily_exit as e(employee_id,day,location_id) values(new.employee_id,new.day,new.location_id)
      on conflict(employee_id,day) do update set location_id=e.location_id
      returning location_id into claimed_point;
    new.counts_as_exit:=claimed_point=new.location_id;
    if not new.counts_as_exit then
      if new.pay_policy is null then
        new.pay_policy:=jsonb_build_object('mode','legacy','rate_bp',coalesce(new.rate_bp,0),'fee_minor',0);
      else new.pay_policy:=app_private.pay_without_exit(new.pay_policy); end if;
    end if;
  end if;
  basis:=new.cash_minor+new.card_minor;
  policy:=new.pay_policy;
  if policy ? 'automatic' then
    -- The only unattended confirmation is today's sole assigned cashier at
    -- this point, using a single complete shift or a reconciled day declaration.
    if (tg_op='INSERT' or old.status<>'closed') and policy->'automatic'->>'location_id'=new.location_id::text
       and new.day=app_private.local_today(new.location_id)
       and (select array_agg(s.user_id) from public.staff_member s where s.partner_id=new.partner_id
          and s.active and new.location_id=any(s.location_ids)) = array[new.employee_id]
       and not exists(select 1 from public.work_shift w where w.location_id=new.location_id
          and w.day=new.day and w.employee_id<>new.employee_id) then
      select reported_total_minor into declared from public.daily_revenue r
      where r.location_id=new.location_id and r.day=new.day and r.employee_id is null;
      if declared is not null or not found then
        select id into solo_shift from public.work_shift where location_id=new.location_id
          and day=new.day and employee_id=new.employee_id;
        insert into app_private.automatic_pay_basis(employee_id,location_id,day,total_minor,staff_count,roster_hash)
          values(new.employee_id,new.location_id,new.day,greatest(basis,declared),1,md5(coalesce(solo_shift,new.id)::text))
          on conflict(location_id,day,employee_id) do nothing;
      end if;
    end if;
    select b.total_minor,b.staff_count into basis,staff_count
      from app_private.automatic_pay_basis b
      where b.location_id=new.location_id and b.day=new.day and b.employee_id=new.employee_id;
    policy:=app_private.automatic_pay_for_staff(policy,staff_count);
    if basis is null or policy is null then
      new.earned_minor:=null;
      new.rate_bp:=null;
      new.shift_fee_minor:=null;
      return new;
    end if;
  end if;
  if new.pay_policy->>'mode'='legacy' then
    new.rate_bp:=(new.pay_policy->>'rate_bp')::integer;
    if new.pay_policy ? 'rate_tiers' then
      select (tier->>'rate_bp')::integer into new.rate_bp
      from jsonb_array_elements(new.pay_policy->'rate_tiers') tier
      where (tier->>'from_minor')::bigint<=basis
      order by (tier->>'from_minor')::bigint desc limit 1;
    end if;
    new.shift_fee_minor:=(new.pay_policy->>'fee_minor')::bigint;
    new.earned_minor:=app_private.shift_pay(new.cash_minor+new.card_minor,new.rate_bp,new.shift_fee_minor);
  elsif new.pay_policy is not null then
    new.earned_minor:=app_private.motivation_pay(basis,policy);
    select (x->>'rate_bp')::int into new.rate_bp from jsonb_array_elements(policy->'tiers') x
      where (x->>'from_minor')::bigint<=basis order by (x->>'from_minor')::bigint desc limit 1;
    new.shift_fee_minor:=(new.pay_policy->>'floor_minor')::bigint;
  end if;
  return new;
end $$;

create or replace function app_private.staff_pay_details(s public.staff_member) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  with clock as (select app_private.local_today(s.location_ids[1]) as today),
  effective as (
    select v.terms from app_private.employee_pay_version v,clock
    where v.employee_id=s.user_id and v.effective_from<=today order by v.effective_from desc limit 1
  )
  select jsonb_build_object('rate_bp',s.rate_bp,'shift_fee_minor',s.shift_fee_minor,
    'custom_pay',s.custom_pay,'use_partner_motivation',s.use_partner_motivation,
    'pay_revision',s.pay_revision,'pay_effective_from',s.pay_effective_from,'internship_from',s.internship_from,
    'internship_until',s.internship_until,'internship_floor_minor',s.internship_floor_minor,
    'pay_current_common',coalesce((e.terms->>'partner')::boolean,true) or
      coalesce(e.terms->>'kind'='trainee' and today between (e.terms->>'start')::date and (e.terms->>'end')::date,false),
    'pay_current_trainee_floor',case when e.terms->>'kind'='trainee' and today between (e.terms->>'start')::date and (e.terms->>'end')::date then e.terms->'floor' end,
    'pay_policy',app_private.staff_pay_policy(s.user_id,today),
    'pay_scheduled',coalesce((select jsonb_agg(jsonb_build_object('effective_from',v.effective_from,
      'common',(v.terms->>'partner')::boolean,
      'name',case when (v.terms->>'partner')::boolean then app_private.team_pay_on(s.partner_id,v.effective_from)->>'name' else v.terms->'custom'->>'name' end,
      'label',case when (v.terms->>'partner')::boolean then 'Общая схема' when v.terms->'custom'->>'name' is not null then v.terms->'custom'->>'name' else 'Фикс + процент' end)
      order by v.effective_from) from app_private.employee_pay_version v where v.employee_id=s.user_id and v.effective_from>today),'[]'::jsonb))
  from clock left join effective e on true
$$;
