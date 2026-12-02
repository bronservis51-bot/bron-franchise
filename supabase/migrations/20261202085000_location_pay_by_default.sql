-- A configured point provides the dated terms for any shift at that point.
create or replace function app_private.staff_pay_policy_at_point(p_user uuid,p_location uuid,p_day date) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare point_terms app_private.location_pay_policy_version; employee_terms jsonb; fallback jsonb;
begin
  select v.* into point_terms from app_private.location_pay_policy_version v
  join public.location l on l.id=v.location_id
  join public.staff_member s on s.user_id=p_user and s.partner_id=l.partner_id
  where v.location_id=p_location and v.effective_from<=p_day order by v.effective_from desc limit 1;

  if point_terms.policy is null then
    fallback:=app_private.staff_pay_policy(p_user,p_day);
    if fallback ? 'automatic' and not coalesce(app_private.automatic_pay_is_configured(
      fallback,p_location,(select currency from public.location where id=p_location),1),false) then
      return fallback || '{"point_pay_error":"automatic_fallback_mismatch"}'::jsonb;
    end if;
    return fallback;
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
