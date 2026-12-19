-- Правило 4.4.2. Старые клиенты могут передавать флаг пилота.
-- Для доступа достаточно утверждённого плана на местный месяц и действующего назначения.
create or replace function public.staff_daily_plan() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_staff public.staff_member; v_result jsonb;
begin
  perform app_private.require_user();
  v_staff := app_private.my_staff();
  select coalesce(jsonb_agg(jsonb_build_object('location_id', l.id, 'location_name', l.name,
    'currency', l.currency, 'day', calendar.today, 'working', today.data->'working',
    'target_minor', today.data->'target_minor', 'fact_minor', today.data->'fact_minor',
    'forecast_minor', report.data->'forecast_minor') order by l.name), '[]'::jsonb) into v_result
  from public.location l
  join public.partner partner on partner.id = l.partner_id and partner.status = 'active'
  cross join lateral (select app_private.local_today(l.id) as today offset 0) calendar
  join public.revenue_plan p on p.location_id = l.id and p.month = date_trunc('month', calendar.today)::date and p.amount_minor > 0
  cross join lateral (select app_private.plan_month_report(l, p.month) data offset 0) report
  cross join lateral (
    select days.value as data from jsonb_array_elements(report.data->'days') as days(value)
    where (days.value->>'day')::date = calendar.today
  ) today
  where l.id = any(v_staff.location_ids) and l.partner_id = v_staff.partner_id and l.status = 'active';
  return v_result;
end $$;
revoke all on function public.staff_daily_plan() from public, anon;
grant execute on function public.staff_daily_plan() to authenticated;
