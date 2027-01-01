-- 3.1.1, 3.4. Only the scoped payroll statement gets the time and method
-- of the first recorded transition from pending to calculated. No raw audit payload.
create or replace function app_private.shift_pay_statement(p_shift public.work_shift) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select jsonb_build_object('currency',l.currency,'mode',calc.pay_mode,
    'effective_from',p_shift.pay_policy->'point_pay'->>'effective_from','basis_minor',basis.total,
    'rate_bp',calc.rate_bp,'base_pay_minor',calc.base_pay_minor,'bonus_minor',calc.bonus_minor,
    'pending_review',p_shift.earned_minor is null and coalesce(p_shift.pay_policy ? 'automatic',false),
    'confirmation',case when p_shift.pay_policy ? 'automatic' and p_shift.earned_minor is not null then (
      select jsonb_build_object('at',a.at,'automatic',exists(
        select from public.audit_event t where t.entity_type='location' and t.entity_id=a.entity_id
          and t.partner_id=a.partner_id and t.at=a.at and t.actor_id=a.actor_id
          and t.action='shift.team_submit' and t.diff->'day'=a.diff->'day' and t.diff->'automatic'='true'::jsonb))
      from public.audit_event a
      where a.entity_type='location' and a.entity_id=p_shift.location_id and a.partner_id=p_shift.partner_id
        and a.action='staff.pay_day_confirm' and a.diff->>'day'=p_shift.day::text
        and a.diff->'prior_earnings' @> jsonb_build_array(jsonb_build_object('shift',p_shift.id,'earned_minor',null))
        and exists(select from jsonb_array_elements(a.diff->'new_earnings') x
          where x->>'shift'=p_shift.id::text and jsonb_typeof(x->'earned_minor')='number')
      order by a.id limit 1
    ) end,
    'corrections',coalesce((select jsonb_agg(jsonb_build_object('at',c.created_at,'reason',c.reason,
      'author',a.full_name,'before_minor',c.before_minor,'after_minor',c.after_minor,
      'prior_payment',c.prior_payment) order by c.source_revision desc)
      from app_private.shift_pay_correction c join public.app_user a on a.id=c.actor_id where c.shift_id=p_shift.id),'[]'))
  from public.location l
  left join app_private.automatic_pay_basis confirmed on (confirmed.employee_id,confirmed.location_id,confirmed.day)=
    (p_shift.employee_id,p_shift.location_id,p_shift.day) and p_shift.pay_policy ? 'automatic'
  cross join lateral (select case when p_shift.pay_policy ? 'automatic' then confirmed.total_minor
    when p_shift.shared_till then (select sum(r.total_minor)::bigint from public.daily_revenue r
      where r.location_id=p_shift.location_id and r.day=p_shift.day and r.employee_id is not null) else p_shift.total_minor end total) basis
  left join lateral app_private.shift_pay_components(p_shift.pay_policy,basis.total,confirmed.staff_count,
    p_shift.rate_bp,p_shift.shift_fee_minor) calc on true
  where l.id=p_shift.location_id
$$;
