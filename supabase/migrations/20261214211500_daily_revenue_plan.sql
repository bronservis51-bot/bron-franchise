-- A monthly goal keeps its configured calendar and the weekday weights used
-- when it was saved. Earlier goals still work with the existing calendar.
alter table public.revenue_plan
  add column work_weekdays smallint[] not null default array[1,2,3,4,5,6,7]::smallint[],
  add column planned_days_off date[] not null default '{}',
  add column weekday_weights numeric[],
  add column staff_visible boolean not null default false,
  add constraint revenue_plan_work_weekdays check (
    cardinality(work_weekdays) between 1 and 7
    and work_weekdays <@ array[1,2,3,4,5,6,7]::smallint[]
    and array_position(work_weekdays, null) is null
  ),
  add constraint revenue_plan_weights check (weekday_weights is null or cardinality(weekday_weights) = 7);

create function app_private.plan_month(p_month date) returns date
language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  if p_month is null or not isfinite(p_month) then
    perform app_private.fail('validation', 'Укажите месяц плана', 'month');
  end if;
  return date_trunc('month', p_month)::date;
end $$;

create function app_private.plan_work_week(p_location uuid, p_month date) returns smallint[]
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select coalesce((select work_weekdays from public.revenue_plan
    where location_id = p_location and month <= p_month order by month desc limit 1),
    array[1,2,3,4,5,6,7]::smallint[]);
$$;

create function app_private.plan_calendar(
  p_point public.location, p_month date, p_weekdays smallint[], p_days_off date[]
) returns table(day date, available boolean, working boolean)
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with opening as materialized (
    select least(p_point.opened_on, p_point.first_opened_on) as first_day,
      app_private.point_awaits_opening_date(p_point, app_private.local_today(p_point.id)) as awaiting_date
  ), dates as (
    select p_month + offset_days as day from generate_series(0, (p_month + interval '1 month')::date - p_month - 1) offset_days
  ), available as (
    select d.day, not o.awaiting_date and (p_point.status = 'active' or o.first_day is not null)
      and (o.first_day is null or d.day >= o.first_day) and not (p_point.closed_days @> d.day)
      and not exists (select 1 from app_private.revenue_day_off x where x.location_id = p_point.id and x.day = d.day) as is_open
    from dates d cross join opening o
  )
  select a.day, a.is_open, a.is_open and extract(isodow from a.day)::smallint = any(p_weekdays)
    and not (a.day = any(p_days_off))
  from available a order by a.day;
$$;

create function app_private.plan_weekday_weights(p_point public.location, p_month date) returns numeric[]
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  -- Compare the three latest whole months before the target, using only months
  -- for which every expected day has a report. A recorded zero is a report.
  with bounds as (
    select least(p_month, date_trunc('month', app_private.local_today(p_point.id))::date) as cutoff
  ), months as (
    select (b.cutoff - offset_months * interval '1 month')::date as month
    from bounds b cross join generate_series(1,3) offset_months
  ), facts as materialized (
    select x.day, x.total from bounds b
    cross join lateral app_private.daily_totals(p_point.id, (b.cutoff - interval '3 months')::date, b.cutoff) x
    where not exists (select 1 from public.work_shift w
      where w.partner_id = p_point.partner_id and w.location_id = p_point.id and w.day = x.day and w.status = 'open')
  ), expected as materialized (
    select m.month, c.day, f.total
    from months m
    left join public.revenue_plan p on p.location_id = p_point.id and p.month = m.month
    cross join lateral app_private.plan_calendar(p_point, m.month,
      coalesce(p.work_weekdays, array[1,2,3,4,5,6,7]::smallint[]), coalesce(p.planned_days_off, '{}')) c
    left join facts f on f.day = c.day
    where c.working and m.month >= coalesce(least(p_point.opened_on, p_point.first_opened_on), m.month)
  ), complete as (
    select e.month from expected e group by e.month having count(*) = count(e.total)
  ), averages as (
    select extract(isodow from e.day)::int as weekday, avg(e.total) as weight
    from expected e join complete c using (month) group by 1
  )
  select array_agg(a.weight order by d.weekday)
  from generate_series(1,7) d(weekday) left join averages a using (weekday);
$$;

create function app_private.plan_targets(
  p_point public.location, p_month date, p_weekdays smallint[], p_days_off date[],
  p_amount bigint, p_weights numeric[]
) returns table(day date, available boolean, working boolean, target bigint)
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with calendar as materialized (
    select c.*, p_weights[extract(isodow from c.day)::int] as weight
    from app_private.plan_calendar(p_point, p_month, p_weekdays, p_days_off) c
  ), weights as (
    select sum(c.weight) as total, count(*) as days, count(c.weight) as observed
    from calendar c where c.working
  ), shares as (
    select c.day,
      case when w.observed = w.days and w.total > 0 then p_amount::numeric * c.weight else p_amount::numeric end as numerator,
      case when w.observed = w.days and w.total > 0 then w.total else w.days end as denominator
    from calendar c cross join weights w where c.working and p_amount is not null
  ), rounded as (
    select s.day, div(s.numerator, s.denominator)::bigint as whole,
      row_number() over (order by mod(s.numerator, s.denominator) desc, s.day) as remainder_rank,
      sum(div(s.numerator, s.denominator)) over () as allotted
    from shares s
  )
  select c.day, c.available, c.working,
    r.whole + case when r.remainder_rank <= p_amount - r.allotted then 1 else 0 end
  from calendar c left join rounded r using (day) order by c.day;
$$;

create function app_private.plan_month_report(p_point public.location, p_month date) returns jsonb
language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  v_today date := app_private.local_today(p_point.id);
  v_end date := (p_month + interval '1 month')::date;
  v_plan public.revenue_plan;
  v_weekdays smallint[];
  v_days_off date[];
  v_weights numeric[];
  v_result jsonb;
begin
  select * into v_plan from public.revenue_plan where location_id = p_point.id and month = p_month;
  v_weekdays := coalesce(v_plan.work_weekdays, app_private.plan_work_week(p_point.id, p_month));
  v_days_off := coalesce(v_plan.planned_days_off, '{}');
  if v_plan.amount_minor is not null then
    v_weights := coalesce(v_plan.weekday_weights, app_private.plan_weekday_weights(p_point, p_month));
  end if;

  with open_days as materialized (
    select distinct w.day from public.work_shift w
    where w.partner_id = p_point.partner_id and w.location_id = p_point.id and w.status = 'open' and w.day >= p_month and w.day < v_end
  ), days as materialized (
    select c.*, f.total as fact,
      c.day < v_today and f.total is not null and w.day is null as confirmed
    from app_private.plan_targets(p_point, p_month, v_weekdays, v_days_off, v_plan.amount_minor, v_weights) c
    left join app_private.daily_totals(p_point.id, p_month, least(v_end, v_today + 1)) f using (day)
    left join open_days w using (day)
  ), totals as (
    select count(*) filter (where working) as planned_days,
      count(*) filter (where working and confirmed) as confirmed_days,
      count(*) filter (where working and day < v_today and not confirmed) as missing_days,
      coalesce(sum(fact), 0) as total_fact,
      coalesce(sum(fact) filter (where confirmed), 0) as confirmed_fact,
      sum(fact) filter (where working and confirmed) as sample_fact,
      sum(target) filter (where confirmed) as sample_target,
      coalesce(sum(target) filter (where not confirmed), 0) as remaining_target
    from days
  )
  select jsonb_build_object(
    'location_id', p_point.id, 'location_name', p_point.name, 'currency', p_point.currency,
    'month', p_month, 'today', v_today, 'plan_minor', v_plan.amount_minor::text,
    'work_weekdays', v_weekdays, 'planned_days_off', v_days_off, 'staff_visible', coalesce(v_plan.staff_visible, false),
    'fact_minor', t.total_fact::text, 'confirmed_days', t.confirmed_days, 'missing_days', t.missing_days,
    'forecast_minor', (case
      when v_plan.amount_minor is null or t.planned_days = 0 then null
      when v_today >= v_end and t.missing_days = 0 then t.total_fact
      when v_today < v_end and t.confirmed_days >= least(3, t.planned_days) and t.sample_target > 0
        then round(t.confirmed_fact + t.remaining_target * t.sample_fact / t.sample_target)
      end)::text,
    'days', (select jsonb_agg(jsonb_build_object('day', day, 'available', available, 'working', working,
      'target_minor', target::text, 'fact_minor', fact::text, 'confirmed', confirmed) order by day) from days)
  ) into v_result from totals t;
  return v_result;
end $$;

create function public.revenue_daily_plans(p_locations uuid[], p_month date) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_month date; v_result jsonb;
begin
  perform app_private.require_user();
  v_month := app_private.plan_month(p_month);
  select coalesce(jsonb_agg(app_private.plan_month_report(app_private.revenue_location(x.location, 'revenue.read'), v_month)
    order by x.location), '[]'::jsonb) into v_result
  from (select distinct location from unnest(p_locations) location) x;
  return v_result;
end $$;

create function public.staff_daily_plan() returns jsonb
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
  join public.revenue_plan p on p.location_id = l.id and p.month = date_trunc('month', calendar.today)::date and p.staff_visible
  cross join lateral (select app_private.plan_month_report(l, p.month) data offset 0) report
  cross join lateral (
    select days.value as data from jsonb_array_elements(report.data->'days') as days(value)
    where (days.value->>'day')::date = calendar.today
  ) today
  where l.id = any(v_staff.location_ids) and l.partner_id = v_staff.partner_id and l.status = 'active';
  return v_result;
end $$;

create function public.revenue_plan_suggestions(p_month date, p_growth_bp int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_month date; v_result jsonb;
begin
  perform app_private.require_user();
  if not app_private.has_perm_anywhere('plan.manage') then
    perform app_private.fail('forbidden', 'Недостаточно прав');
  end if;
  v_month := app_private.plan_month(p_month);
  if p_growth_bp is null or p_growth_bp < -2000 or p_growth_bp > 5000 then
    perform app_private.fail('validation', 'Цель роста — от −20 до +50 %', 'growth');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('location_id', l.id, 'location_name', l.name,
    'partner_name', p.name, 'currency', l.currency, 'current_plan_minor', goal.amount_minor::text,
    'workdays', d.workdays, 'proposed_minor', (case when d.workdays = d.comparable_days and d.baseline > 0
      then round(d.baseline * (1 + p_growth_bp / 10000.0)) end)::text) order by p.name, l.name), '[]'::jsonb)
  into v_result
  from public.location l join public.partner p on p.id = l.partner_id
  left join public.revenue_plan goal on goal.location_id = l.id and goal.month = v_month
  cross join lateral (select app_private.plan_weekday_weights(l, v_month) averages offset 0) h
  cross join lateral (
    select count(*) as workdays, count(h.averages[extract(isodow from c.day)::int]) as comparable_days,
      sum(h.averages[extract(isodow from c.day)::int]) as baseline
    from app_private.plan_calendar(l, v_month, app_private.plan_work_week(l.id, v_month), coalesce(goal.planned_days_off, '{}')) c
    where c.working
  ) d
  where l.status = 'active' and p.status = 'active' and app_private.has_perm('plan.manage', l.partner_id);
  return v_result;
end $$;

create function public.revenue_daily_plans_save(p_month date, p_plans jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  v_actor uuid := app_private.require_user();
  v_month date := app_private.plan_month(p_month);
  v_plan record;
  l public.location;
  v_prior public.revenue_plan;
  v_weekdays smallint[];
  v_days_off date[];
  v_staff_visible boolean;
begin
  if jsonb_typeof(p_plans) is distinct from 'array' then
    perform app_private.fail('validation', 'Укажите планы точек', 'plans');
  end if;
  if jsonb_array_length(p_plans) = 0 then
    perform app_private.fail('validation', 'Укажите план хотя бы для одной точки', 'plans');
  end if;
  if exists (select 1 from jsonb_to_recordset(p_plans) as proposed(location_id uuid)
    group by location_id having count(*) > 1) then
    perform app_private.fail('validation', 'План точки нужно указать один раз', 'plans');
  end if;
  for v_plan in select * from jsonb_to_recordset(p_plans) as proposed(location_id uuid, amount_minor bigint,
    work_weekdays smallint[], planned_days_off date[], staff_visible boolean) order by location_id loop
    perform app_private.revenue_location(v_plan.location_id, 'plan.manage');
    -- Serialize partial updates so a bulk amount change cannot restore stale pilot settings.
    select * into l from public.location where id = v_plan.location_id for no key update;
    if v_plan.amount_minor is null or v_plan.amount_minor < 0 then
      perform app_private.fail('validation', 'Укажите неотрицательную сумму плана', 'amount');
    end if;
    if v_plan.amount_minor = 0 then
      v_weekdays := null;
      v_days_off := null;
      v_staff_visible := false;
      delete from public.revenue_plan where location_id = l.id and month = v_month;
    else
      select * into v_prior from public.revenue_plan where location_id = l.id and month = v_month;
      v_weekdays := coalesce(v_plan.work_weekdays, app_private.plan_work_week(l.id, v_month));
      v_days_off := coalesce(v_plan.planned_days_off, v_prior.planned_days_off, '{}');
      v_staff_visible := coalesce(v_plan.staff_visible, v_prior.staff_visible, false);
      if cardinality(v_weekdays) = 0 or array_position(v_weekdays, null) is not null
        or not v_weekdays <@ array[1,2,3,4,5,6,7]::smallint[] then
        perform app_private.fail('validation', 'Выберите рабочие дни недели', 'work_weekdays');
      end if;
      if exists (select 1 from unnest(v_days_off) x where x is null or x < v_month or x >= v_month + interval '1 month') then
        perform app_private.fail('validation', 'Выходные должны быть в месяце плана', 'planned_days_off');
      end if;
      v_weekdays := array(select distinct x from unnest(v_weekdays) x order by x);
      v_days_off := array(select distinct x from unnest(v_days_off) x order by x);
      if not exists (select 1 from app_private.plan_calendar(l, v_month, v_weekdays, v_days_off) where working) then
        perform app_private.fail('validation', 'В месяце нет рабочих дней для плана', 'work_weekdays');
      end if;
      insert into public.revenue_plan(location_id, month, amount_minor, set_by, work_weekdays, planned_days_off, weekday_weights, staff_visible)
      values (l.id, v_month, v_plan.amount_minor, v_actor, v_weekdays, v_days_off,
        coalesce(v_prior.weekday_weights, app_private.plan_weekday_weights(l, v_month)), v_staff_visible)
      on conflict (location_id, month) do update set amount_minor = excluded.amount_minor, set_by = excluded.set_by,
        updated_at = now(), work_weekdays = excluded.work_weekdays, planned_days_off = excluded.planned_days_off,
        weekday_weights = excluded.weekday_weights, staff_visible = excluded.staff_visible;
    end if;
    perform app_private.audit('plan.set', 'location', l.id, l.partner_id, jsonb_build_object('month', v_month,
      'amount', v_plan.amount_minor, 'work_weekdays', v_weekdays, 'planned_days_off', v_days_off, 'staff_visible', v_staff_visible));
  end loop;
end $$;

revoke all on function app_private.plan_month(date), app_private.plan_work_week(uuid,date),
  app_private.plan_calendar(public.location,date,smallint[],date[]), app_private.plan_weekday_weights(public.location,date),
  app_private.plan_targets(public.location,date,smallint[],date[],bigint,numeric[]),
  app_private.plan_month_report(public.location,date)
from public, anon, authenticated, service_role;

insert into app_private.client_command(fn) values
  ('public.revenue_daily_plans(uuid[],date)'),
  ('public.staff_daily_plan()'),
  ('public.revenue_plan_suggestions(date,int)'),
  ('public.revenue_daily_plans_save(date,jsonb)');
select app_private.apply_grants();
