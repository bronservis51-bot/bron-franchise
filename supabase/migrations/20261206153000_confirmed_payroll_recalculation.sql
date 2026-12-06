-- An explicit payroll correction keeps the two calculations and their provenance.
create table app_private.shift_pay_correction (
  -- Keep the correction history when a duplicate shift is removed.
  shift_id uuid not null,
  source_revision bigint not null,
  before_minor bigint,
  after_minor bigint not null,
  before_policy jsonb,
  after_policy jsonb not null,
  rate_bp integer not null,
  base_pay_minor bigint not null,
  prior_payment boolean not null,
  actor_id uuid not null references public.app_user(id),
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (shift_id,source_revision)
);
alter table app_private.shift_pay_correction enable row level security;
revoke all on app_private.shift_pay_correction from public,anon,authenticated,service_role;

create function app_private.shift_pay_components(p_policy jsonb,p_basis bigint,p_staff_count integer,
  p_legacy_rate integer default null,p_legacy_fee bigint default null)
returns table(earned_minor bigint,rate_bp integer,base_pay_minor bigint,bonus_minor bigint,pay_mode text)
language sql immutable set search_path=pg_catalog,app_private,pg_temp as $$
  with terms as (
    select case when p_policy ? 'automatic' then app_private.automatic_pay_for_staff(p_policy,p_staff_count)
      when p_policy is null and p_legacy_rate is not null then
        jsonb_build_object('mode','legacy','rate_bp',p_legacy_rate,'fee_minor',coalesce(p_legacy_fee,0))
      else p_policy end as policy
  ), reached as (
    select policy, case when policy->>'mode'='legacy' then 'fixed'
      when policy ? 'automatic' then 'automatic' when policy ? 'tiers' then 'tiers' end as mode,
      coalesce((tier->>'rate_bp')::integer,(policy->>'rate_bp')::integer) as rate,
      coalesce((policy->>'fee_minor')::bigint,(policy->>'floor_minor')::bigint) as base_pay,
      coalesce((tier->>'bonus_minor')::bigint,0) as bonus
    from terms left join lateral (
      select value as tier from jsonb_array_elements(coalesce(policy->'rate_tiers',policy->'tiers'))
      where (value->>'from_minor')::bigint<=p_basis order by (value->>'from_minor')::bigint desc limit 1
    ) step on true
  )
  select case when mode='fixed' then app_private.shift_pay(p_basis,rate,base_pay)
    else app_private.motivation_pay(p_basis,policy) end,rate,base_pay,bonus,mode
  from reached where mode is not null and p_basis is not null
$$;

create function app_private.payroll_recalculation_point(p_location uuid) returns public.location
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare point public.location;
begin
  perform app_private.require_user();
  select * into point from public.location where id=p_location;
  if not found or not app_private.staff_location_scope(p_location) then
    perform app_private.fail('not-found','Точка не найдена');
  end if;
  perform app_private.require_perm('team.manage',point.partner_id);
  return point;
end $$;

create function app_private.payroll_recalculation_rows(p_point public.location,p_from date,p_through date,p_proposed jsonb)
returns table(shift_id uuid,revision bigint,employee text,day date,before_minor bigint,after_minor bigint,
  basis_minor bigint,staff_count integer,roster_hash text,rate_bp integer,base_pay_minor bigint,
  bonus_minor bigint,pay_mode text,policy jsonb,blocked text)
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select w.id,w.revision,u.full_name,w.day,w.earned_minor,calc.earned_minor,basis.total,attendance.staff_count,
    attendance.roster_hash,calc.rate_bp,calc.base_pay_minor,calc.bonus_minor,calc.pay_mode,terms.policy,
    case when calc.earned_minor is null then 'automatic_basis' end
  from public.work_shift w
  join public.app_user u on u.id=w.employee_id
  cross join lateral (
    select coalesce(p_proposed,app_private.staff_pay_policy_at_point(w.employee_id,w.location_id,w.day)) as chosen
  ) chosen
  cross join lateral (
    select case when w.counts_as_exit then chosen.chosen else app_private.pay_without_exit(chosen.chosen) end as policy
  ) terms
  left join lateral (
    select count(*) filter(where s.status='closed')::integer as staff_count,
      bool_or(s.status='open') as has_open,
      md5(string_agg(s.id::text,',' order by s.id) filter(where s.status='closed')) as roster_hash
    from public.work_shift s where s.location_id=w.location_id and s.day=w.day
  ) attendance on terms.policy ? 'automatic'
  cross join lateral (
    select case when not (terms.policy ? 'automatic') then w.total_minor
      when not attendance.has_open and app_private.automatic_pay_is_configured(terms.policy,w.location_id,p_point.currency,attendance.staff_count)
      then (select sum(r.total_minor)::bigint from public.daily_revenue r
        where r.location_id=w.location_id and r.day=w.day and r.currency=p_point.currency) end as total
  ) basis
  left join lateral app_private.shift_pay_components(terms.policy,basis.total,attendance.staff_count) calc on true
  where w.partner_id=p_point.partner_id and w.location_id=p_point.id and w.status='closed'
    and w.day between p_from and p_through and app_private.can_manage_user(w.employee_id)
    and terms.policy ? 'point_pay'
    and ((w.pay_policy-array['point_pay','name']) is distinct from (terms.policy-array['point_pay','name'])
      or (calc.earned_minor is not null and w.earned_minor is distinct from calc.earned_minor))
$$;

create function app_private.payroll_recalculation_plan(p_point public.location,p_from date,p_through date,p_proposed jsonb)
returns jsonb language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  with items as (
    select coalesce(jsonb_agg(to_jsonb(r) order by r.day,r.employee,r.shift_id),'[]') as rows
    from app_private.payroll_recalculation_rows(p_point,p_from,p_through,p_proposed) r
  )
  select jsonb_build_object('from',p_from,'through',p_through,'currency',p_point.currency,
    'version',md5(rows::text),'rows',rows) from items
$$;

create function public.staff_payroll_recalculation_preview(p_location uuid,p_from date,p_through date,
  p_policy jsonb default null,p_move_from date default null,p_expected_revision integer default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare point public.location; today date; until_day date; next_change date; current_revision integer;
  source app_private.location_pay_policy_version; proposed jsonb; scheme_id uuid; scheme_version integer;
begin
  point:=app_private.payroll_recalculation_point(p_location);
  today:=app_private.local_today(point.id);
  if p_from is null or not isfinite(p_from) or (p_through is not null and not isfinite(p_through))
    or (p_through is not null and p_through<p_from) then
    perform app_private.fail('validation','Проверьте даты перерасчёта');
  end if;
  until_day:=least(p_through,today);
  if p_policy is not null or p_move_from is not null then
    select coalesce(max(v.revision),0),min(v.effective_from) filter(where v.effective_from>p_from)
      into current_revision,next_change from app_private.location_pay_policy_version v where v.location_id=point.id;
    if current_revision is distinct from p_expected_revision then
      perform app_private.fail('version-conflict','Условия точки изменились. Обновите список точек');
    end if;
    if p_move_from is not null then
      select * into source from app_private.location_pay_policy_version v
        where v.location_id=point.id and v.effective_from<=today order by v.effective_from desc limit 1;
      if not isfinite(p_move_from) or p_move_from<=p_from or source.effective_from is distinct from p_move_from or source.policy is null then
        perform app_private.fail('version-conflict','Проверьте дату начала действующей схемы');
      end if;
      proposed:=source.policy;
      scheme_id:=source.scheme_id;
      scheme_version:=source.scheme_version;
      until_day:=least(until_day,p_move_from-1);
    else
      perform app_private.staff_custom_pay_validate(p_policy);
      proposed:=p_policy;
      until_day:=least(until_day,next_change-1);
    end if;
    if proposed ? 'automatic' and not app_private.automatic_pay_is_configured(proposed,point.id,point.currency,1) then
      perform app_private.fail('validation','Схема оплаты настроена для другой точки или валюты');
    end if;
    proposed:=proposed||jsonb_build_object('point_pay',jsonb_build_object('location_id',point.id,
      'effective_from',p_from,'scheme_id',scheme_id,'scheme_version',scheme_version));
  end if;
  return app_private.payroll_recalculation_plan(point,p_from,until_day,proposed);
end $$;

-- Only the restricted confirmation command can create a matching correction.
-- Run after shift_motivation and before the normal shift_revision trigger.
create function app_private.shift_pay_apply_confirmed() returns trigger
language plpgsql set search_path=pg_catalog,app_private,pg_temp as $$
declare correction app_private.shift_pay_correction;
begin
  select * into correction from app_private.shift_pay_correction c
    where c.shift_id=old.id and c.source_revision=old.revision;
  if found then
    new.pay_policy:=correction.after_policy;
    new.earned_minor:=correction.after_minor;
    new.rate_bp:=correction.rate_bp;
    new.shift_fee_minor:=correction.base_pay_minor;
  end if;
  return new;
end $$;
create trigger shift_pay_apply_confirmed before update on public.work_shift
  for each row when (old.status='closed' and new.status='closed') execute function app_private.shift_pay_apply_confirmed();

create function public.staff_payroll_recalculation_apply(p_location uuid,p_from date,p_through date,p_expected_version text,
  p_paid uuid[],p_reason text,p_operation uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare actor uuid:=app_private.require_user(); point public.location; today date; until_day date;
  lock_day date; plan jsonb; row_to_apply record; receipt app_private.operation_receipt; payload jsonb;
  result jsonb; updated integer:=0; paid uuid[]:=coalesce(p_paid,'{}');
begin
  point:=app_private.payroll_recalculation_point(p_location);
  perform app_private.require_perm('staff.manage',point.partner_id);
  perform app_private.require_partner_operational(point.partner_id);
  today:=app_private.local_today(point.id);
  if p_operation is null or p_from is null or not isfinite(p_from) or p_through is null or not isfinite(p_through)
    or p_from>p_through or p_from>today or coalesce(length(btrim(p_reason)),0) not between 3 and 1000 then
    perform app_private.fail('validation','Проверьте даты и укажите причину перерасчёта');
  end if;
  payload:=jsonb_build_object('location',p_location,'from',p_from,'through',p_through,
    'version',p_expected_version,'paid',paid,'reason',btrim(p_reason));
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation::text,0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command<>'staff_payroll_recalculation_apply' or receipt.payload<>payload then
      perform app_private.fail('idempotency-conflict','Операция содержит другие данные');
    end if;
    return receipt.result;
  end if;
  until_day:=least(today,p_through);
  for lock_day in select distinct w.day from public.work_shift w
    where w.location_id=point.id and w.day between p_from and until_day order by w.day
  loop
    perform app_private.revenue_day_lock(point.id,lock_day);
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||point.id,0));
  -- Take row locks before comparing the preview and keep them through the update.
  perform 1 from public.work_shift w where w.location_id=point.id and w.day between p_from and until_day
    order by w.day,w.id for update;
  plan:=app_private.payroll_recalculation_plan(point,p_from,until_day,null);
  if p_expected_version is distinct from plan->>'version' then
    perform app_private.fail('version-conflict','Смены или условия оплаты изменились. Сверьте расчёт заново');
  end if;
  if exists (select 1 from unnest(paid) as selected(id) where not exists (
    select 1 from jsonb_array_elements(plan->'rows') r where (r->>'shift_id')::uuid=selected.id
      and (r->>'before_minor')::bigint is not null and (r->>'after_minor')::bigint is distinct from (r->>'before_minor')::bigint
      and r->>'blocked' is null)) then
    perform app_private.fail('validation','Проверьте, по каким сменам уже была выплата');
  end if;

  for row_to_apply in select * from app_private.payroll_recalculation_rows(point,p_from,until_day,null) r
    where r.blocked is null order by r.day,r.shift_id
  loop
    insert into app_private.shift_pay_correction(shift_id,source_revision,before_minor,after_minor,before_policy,
      after_policy,rate_bp,base_pay_minor,prior_payment,actor_id,reason)
    select w.id,w.revision,w.earned_minor,row_to_apply.after_minor,w.pay_policy,row_to_apply.policy,
      row_to_apply.rate_bp,row_to_apply.base_pay_minor,w.id=any(paid),actor,btrim(p_reason)
    from public.work_shift w where w.id=row_to_apply.shift_id and w.revision=row_to_apply.revision;
    if not found then perform app_private.fail('version-conflict','Смена изменилась. Сверьте расчёт заново'); end if;
    if row_to_apply.pay_mode='automatic' then
      insert into app_private.automatic_pay_basis(employee_id,location_id,day,total_minor,staff_count,roster_hash)
      select w.employee_id,w.location_id,w.day,row_to_apply.basis_minor,row_to_apply.staff_count,row_to_apply.roster_hash
      from public.work_shift w where w.id=row_to_apply.shift_id
      on conflict(location_id,day,employee_id) do update set total_minor=excluded.total_minor,
        staff_count=excluded.staff_count,roster_hash=excluded.roster_hash;
    end if;
    update public.work_shift w set earned_minor=w.earned_minor where w.id=row_to_apply.shift_id;
    updated:=updated+1;
  end loop;
  result:=jsonb_build_object('updated',updated);
  insert into app_private.operation_receipt(user_id,operation_id,command,payload,result)
    values(actor,p_operation,'staff_payroll_recalculation_apply',payload,result);
  return result;
end $$;

create function app_private.shift_pay_statement(p_shift public.work_shift) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select jsonb_build_object('currency',l.currency,'mode',calc.pay_mode,
    'effective_from',p_shift.pay_policy->'point_pay'->>'effective_from','basis_minor',basis.total,
    'rate_bp',calc.rate_bp,'base_pay_minor',calc.base_pay_minor,'bonus_minor',calc.bonus_minor,
    'corrections',coalesce((select jsonb_agg(jsonb_build_object('at',c.created_at,'reason',c.reason,
      'author',a.full_name,'before_minor',c.before_minor,'after_minor',c.after_minor,
      'prior_payment',c.prior_payment) order by c.source_revision desc)
      from app_private.shift_pay_correction c join public.app_user a on a.id=c.actor_id where c.shift_id=p_shift.id),'[]'))
  from public.location l
  left join app_private.automatic_pay_basis confirmed on (confirmed.employee_id,confirmed.location_id,confirmed.day)=
    (p_shift.employee_id,p_shift.location_id,p_shift.day) and p_shift.pay_policy ? 'automatic'
  cross join lateral (select case when p_shift.pay_policy ? 'automatic' then confirmed.total_minor else p_shift.total_minor end total) basis
  left join lateral app_private.shift_pay_components(p_shift.pay_policy,basis.total,confirmed.staff_count,
    p_shift.rate_bp,p_shift.shift_fee_minor) calc on true
  where l.id=p_shift.location_id
$$;

revoke all on function app_private.shift_pay_components(jsonb,bigint,integer,integer,bigint),
  app_private.payroll_recalculation_point(uuid),app_private.payroll_recalculation_rows(public.location,date,date,jsonb),
  app_private.payroll_recalculation_plan(public.location,date,date,jsonb),app_private.shift_pay_apply_confirmed(),
  app_private.shift_pay_statement(public.work_shift),public.staff_payroll_recalculation_preview(uuid,date,date,jsonb,date,integer),
  public.staff_payroll_recalculation_apply(uuid,date,date,text,uuid[],text,uuid) from public,anon,authenticated,service_role;
-- Existing payroll RPCs and triggers can execute under a different trusted owner.
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.shift_pay_correction to %I',trusted);
    execute format('grant execute on function app_private.shift_pay_components(jsonb,bigint,integer,integer,bigint),
      app_private.shift_pay_statement(public.work_shift) to %I',trusted);
  end loop;
end $acl$;
grant execute on function public.staff_payroll_recalculation_preview(uuid,date,date,jsonb,date,integer),
  public.staff_payroll_recalculation_apply(uuid,date,date,text,uuid[],text,uuid) to authenticated;
insert into app_private.client_command(fn) values
  ('public.staff_payroll_recalculation_preview(uuid,date,date,jsonb,date,integer)'),
  ('public.staff_payroll_recalculation_apply(uuid,date,date,text,uuid[],text,uuid)');

create or replace function public.staff_list(p_partner uuid,p_month date) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare v_month date := date_trunc('month',p_month)::date; may_view boolean;
begin
  perform app_private.require_user();
  if not app_private.has_perm('staff.manage',p_partner) then
    may_view := app_private.has_perm('staff.view',p_partner);
    if not (may_view or app_private.has_perm('staff.pay_edit',p_partner)) then
      perform app_private.fail('forbidden','Нет доступа к списку сотрудников');
    end if;
    return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id',s.user_id,'full_name',u.full_name,'phone','','active',s.active,'can_manage',false,
      'location_ids',(select coalesce(jsonb_agg(x),'[]') from unnest(s.location_ids) x where app_private.staff_location_scope(x)),
      'location_names',(select coalesce(jsonb_agg(l.name order by l.name),'[]') from public.location l
        where l.id=any(s.location_ids) and app_private.staff_location_scope(l.id)),
      'position',case when s.manager_enabled then 'manager' when s.employee_kind='trainee' then 'trainee' else 'sales_manager' end,
      'is_manager',s.manager_enabled,'employee_kind',s.employee_kind,
      'internship_completed',s.employee_kind='trainee' and s.internship_until<app_private.local_today(s.location_ids[1]),
      'month_shifts',0,'month_revenue_minor',0,'month_earned_minor',0,'shifts','[]'::jsonb,'open_shift',null
    ) order by s.active desc,u.full_name)
      from public.staff_member s join public.app_user u on u.id=s.user_id
      where s.partner_id=p_partner and app_private.staff_member_scope(s.user_id)
        and (may_view or app_private.can_edit_staff_pay(s))), '[]'::jsonb);
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object(
    'user_id',s.user_id,'full_name',u.full_name,'phone',s.phone,'active',s.active,
    'position',case when s.manager_enabled then 'manager' when s.employee_kind='trainee' then 'trainee' else 'sales_manager' end,
    'access',app_private.staff_access_flags(s),'can_manage',app_private.can_manage_user(s.user_id),
    'is_manager',exists(select 1 from public.role_assignment a
      where a.user_id=s.user_id and a.role='franchisee_manager' and a.revoked_at is null),
    'location_ids',(select coalesce(jsonb_agg(x),'[]') from unnest(s.location_ids) x where app_private.staff_location_scope(x)),
    'location_names',(select coalesce(jsonb_agg(l.name order by l.name),'[]') from public.location l
      where l.id=any(s.location_ids) and app_private.staff_location_scope(l.id)),
    'employee_kind',s.employee_kind,'learning_enabled',s.learning_enabled,
    'internship_from',s.internship_from,'internship_until',s.internship_until,
    'internship_completed',s.employee_kind='trainee' and s.internship_until<app_private.local_today(s.location_ids[1]),
    'open_shift',(select jsonb_build_object('id',w.id,'location_name',l.name,'opened_at',w.opened_at)
      from public.work_shift w join public.location l on l.id=w.location_id
      where w.employee_id=s.user_id and app_private.staff_location_scope(w.location_id) and w.status='open'),
    'month_shifts',payroll.exits,'month_revenue_minor',payroll.revenue,'month_earned_minor',payroll.earned,
    'shifts',payroll.shifts
  ) order by s.active desc,u.full_name)
    from public.staff_member s join public.app_user u on u.id=s.user_id
    cross join lateral (
      select count(*) filter (where w.counts_as_exit) exits,coalesce(sum(w.total_minor),0) revenue,
        coalesce(sum(w.earned_minor),0) earned,
        coalesce(jsonb_agg(jsonb_build_object('id',w.id,'day',w.day,'location_name',l.name,'total_minor',w.total_minor,
          'earned_minor',w.earned_minor,'return_minor',w.return_minor,'counts_as_exit',w.counts_as_exit,
          'opened_at',w.opened_at,'closed_at',w.closed_at,'timezone',l.timezone,'submitted_without_open',w.submitted_without_open,
          'cash_minor',w.cash_minor,'card_minor',w.card_minor,'revision',w.revision,
          'pay_statement',app_private.shift_pay_statement(w),
          'pay_pending_reason',case when w.pay_policy->>'point_pay_error'='missing_scheme' then 'missing_scheme' end,
          'can_correct',app_private.can_manage_user(s.user_id) and app_private.has_perm('revenue.enter',w.partner_id)
            and w.day<=app_private.local_today(l.id) and app_private.revenue_day_open(l.id,w.day)) order by w.day desc),'[]') shifts
      from public.work_shift w join public.location l on l.id=w.location_id
      where w.employee_id=s.user_id and app_private.staff_location_scope(w.location_id) and w.status='closed'
        and w.day>=v_month and w.day<v_month+interval '1 month'
    ) payroll
    where s.partner_id=p_partner and app_private.staff_member_scope(s.user_id)), '[]'::jsonb);
end $$;
