-- Some points start mandatory reporting after their first recorded revenue.
alter table public.location add column revenue_required_from date
  check (isfinite(revenue_required_from));

comment on column public.location.revenue_required_from is
  'First required reporting day. Earlier revenue stays editable and in financial totals.';

create or replace function app_private.location_month(l public.location, p_month date) returns jsonb
language plpgsql stable security definer set search_path = public, app_private, pg_temp as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_today date := app_private.local_today(l.id);
  v_plan bigint; v_fact bigint; v_cash bigint; v_card bigint; v_missing date[]; v_editable date[]; v_days_off date[]; v_left int; v_last date;
begin
  select amount_minor into v_plan from public.revenue_plan where location_id = l.id and month = v_month;
  select coalesce(sum(total_minor), 0), coalesce(sum(cash_minor), 0), coalesce(sum(card_minor), 0), max(day)
    into v_fact, v_cash, v_card, v_last
  from public.daily_revenue where location_id = l.id and day between v_month and v_end;
  select coalesce(array_agg(day order by day), '{}') into v_days_off
    from app_private.revenue_day_off where location_id = l.id and day between v_month and v_end;
  select coalesce(array_agg(d::date order by d), '{}') into v_editable
  from generate_series(v_month,least(v_end,v_today),interval '1 day') d
  where app_private.revenue_day_open(l.id,d::date);
  select coalesce(array_agg(d order by d), '{}') into v_missing
  from unnest(v_editable) d
  where d < v_today
    and d >= coalesce(l.revenue_required_from, '-infinity'::date)
    and not (d = any(v_days_off))
    and not exists (select 1 from public.daily_revenue r where r.location_id=l.id and r.day=d);
  v_left := case when v_today between v_month and v_end then (v_end - v_today + 1) else 0 end;
  return jsonb_build_object(
    'location_id', l.id, 'location_name', l.name, 'city', l.city, 'currency', l.currency, 'status', l.status, 'opened_on', l.opened_on,
    'partner_id', l.partner_id, 'partner_name', (select name from public.partner where id = l.partner_id),
    'month', v_month, 'today', v_today, 'plan_minor', v_plan, 'fact_minor', v_fact, 'cash_minor', v_cash, 'card_minor', v_card,
    'pct', case when coalesce(v_plan, 0) > 0 then round(v_fact * 100.0 / v_plan, 1) end,
    'days_in_month', extract(day from v_end)::int,
    'days_left', v_left,
    'need_per_day_minor', case when v_plan is not null and v_left > 0 and v_plan > v_fact then (ceil((v_plan - v_fact)::numeric / v_left / 100) * 100)::bigint end,
    'editable_days', to_jsonb(v_editable), 'missing_days', to_jsonb(v_missing), 'days_off', to_jsonb(v_days_off),
    'last_day', v_last,
    'fx_rub', app_private.fx_rub(l.currency, least(v_end, v_today)));
end $$;

create or replace function public.staff_home(p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = public, app_private, pg_temp as $$
declare v_user uuid := app_private.require_user(); s public.staff_member; v_month date; v_today date;
begin
  s := app_private.my_staff();
  v_today := app_private.local_today(s.location_ids[1]);
  v_month := date_trunc('month', coalesce(p_month, v_today))::date;
  return jsonb_build_object(
    'month', v_month, 'today', v_today,
    'employee_kind',s.employee_kind,'internship_from',s.internship_from,'internship_until',s.internship_until,'learning_enabled',s.learning_enabled,
    'partner_name', (select name from public.partner where id = s.partner_id),
    'open_shift', (select to_jsonb(w) || jsonb_build_object('location_name', l.name, 'currency', l.currency, 'pay_policy',app_private.pay_at_point(v_user,l.id,w.day,w.pay_policy))
                   from public.work_shift w join public.location l on l.id = w.location_id where w.employee_id = v_user and w.status = 'open'),
    -- Reminders describe the assigned point; correction links contain only this employee’s shifts.
    'locations', coalesce((select jsonb_agg(jsonb_build_object('location_id', l.id, 'location_name', l.name, 'currency', l.currency,
        'today', app_private.local_today(l.id), 'opened_on', least(l.opened_on,l.first_opened_on),
        'awaiting_opening_date', app_private.point_awaits_opening_date(l, app_private.local_today(l.id)),
        'missing_count', gaps.days, 'missing_periods', gaps.periods,
        'recent_corrections', coalesce((select jsonb_agg(to_jsonb(w) order by w.closed_at desc)
          from public.work_shift w where w.employee_id=v_user and w.location_id=l.id and w.status='closed'
            and w.day < calendar.today - 1 and w.closed_at > now() - interval '5 minutes'), '[]'::jsonb),
        'days_off', coalesce((select jsonb_agg(unavailable.day order by unavailable.day) from (
          select d.day from app_private.revenue_day_off d where d.location_id = l.id
            and (d.day between calendar.today - 1 and calendar.today
              or (d.day >= v_month and d.day < v_month + interval '1 month'))
          union
          select day::date from unnest(l.closed_days * datemultirange(
              daterange(v_month,(v_month + interval '1 month')::date),
              daterange(calendar.today - 1,calendar.today + 1))) closure
            cross join lateral generate_series(lower(closure),upper(closure) - 1,interval '1 day') day
        ) unavailable), '[]'::jsonb),
        'pay_today', app_private.pay_at_point(v_user,l.id,app_private.local_today(l.id),app_private.staff_pay_policy_at_point(v_user,l.id,app_private.local_today(l.id))),
        'pay_yesterday', app_private.pay_at_point(v_user,l.id,app_private.local_today(l.id) - 1,app_private.staff_pay_policy_at_point(v_user,l.id,app_private.local_today(l.id) - 1)),
        'my_today', (select to_jsonb(w) from public.work_shift w where w.employee_id = v_user and w.location_id = l.id and w.day = app_private.local_today(l.id)),
        'my_yesterday', (select to_jsonb(w) from public.work_shift w where w.employee_id = v_user and w.location_id = l.id and w.day = app_private.local_today(l.id) - 1))
        order by l.name)
      from public.location l
      cross join lateral (select app_private.local_today(l.id) as today) calendar
      cross join lateral (
        -- For an undated legacy point use recorded activity and the current reporting month.
        select case when app_private.point_awaits_opening_date(l, calendar.today) then calendar.today
          else least(calendar.today, greatest(l.revenue_required_from, coalesce(least(l.opened_on,l.first_opened_on), least(date_trunc('month', calendar.today)::date,
            (select min(r.day) from public.daily_revenue r where r.location_id=l.id),
            (select min(w.day) from public.work_shift w where w.location_id=l.id))))) end as start_day
      ) bounds
      cross join lateral (
        -- Subtract reported and explicitly closed dates as ranges. Large gaps stay compact.
        select datemultirange(daterange(bounds.start_day, calendar.today, '[)'))
          - coalesce(range_agg(daterange(reported.day, reported.day + 1, '[)')), '{}'::datemultirange) as missing
        from (
          select r.day from public.daily_revenue r where r.location_id=l.id and r.day >= bounds.start_day and r.day < calendar.today
          union all
          select d.day from app_private.revenue_day_off d where d.location_id=l.id and d.day >= bounds.start_day and d.day < calendar.today
        ) reported
      ) outstanding
      cross join lateral (
        select coalesce(sum(upper(gap) - lower(gap)),0) as days,
          coalesce(jsonb_agg(jsonb_build_object('from',lower(gap),'until',upper(gap) - 1) order by lower(gap)), '[]'::jsonb) as periods
        from unnest(outstanding.missing - l.closed_days) gap
      ) gaps
      where l.partner_id=s.partner_id and l.id = any(s.location_ids) and l.status = 'active'), '[]'::jsonb),
    'month_earned_minor', (select coalesce(sum(earned_minor), 0) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'month_revenue_minor', (select coalesce(sum(total_minor), 0) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'month_shifts', (select count(*) filter (where counts_as_exit) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'currency', (select currency from public.partner where id = s.partner_id),
    'shifts', coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object('location_name', l.name) order by w.day desc, w.opened_at desc)
      from public.work_shift w join public.location l on l.id = w.location_id
      where w.employee_id = v_user and w.status = 'closed' and w.day >= v_month and w.day < v_month + interval '1 month'), '[]'::jsonb));
end $$;
