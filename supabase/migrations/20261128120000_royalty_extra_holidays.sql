-- Discretionary periods are independent of the opening date and retained individually for editing.
alter table public.partner add column royalty_extra_holidays daterange[] not null default '{}',
  add column royalty_extra_holidays_revision integer not null default 0;

create function app_private.royalty_holidays(p_opening date, p_extra daterange[]) returns datemultirange
language sql immutable set search_path=pg_catalog,pg_temp as $$
  select coalesce(range_agg(period), '{}'::datemultirange)
  from (
    select daterange(p_opening, (p_opening + interval '2 months')::date, '[)') as period where p_opening is not null
    union all select unnest(p_extra)
  ) periods
$$;

create function app_private.royalty_holiday_periods(p_periods daterange[]) returns jsonb
language sql immutable set search_path=pg_catalog,pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('starts_on', lower(r), 'ends_on', upper(r) - 1) order by r), '[]'::jsonb)
  from unnest(p_periods) r
$$;

create function app_private.royalty_holiday_month(p_holidays datemultirange, p_month date, p_royalty_from date) returns jsonb
language sql immutable set search_path=pg_catalog,app_private,pg_temp as $$
  select jsonb_build_object(
    'royalty_holiday_periods', app_private.royalty_holiday_periods(array_agg(r)),
    'royalty_holiday_until', max(upper(r)),
    'royalty_accrual_from', case when count(*) > 0 then greatest(max(upper(r)), p_royalty_from) end)
  from unnest(p_holidays) r
  where r && daterange(p_month, (p_month + interval '1 month')::date, '[)')
$$;

create function public.royalty_extra_holiday_set(p_partner uuid, p_starts_on date, p_ends_on date,
  p_expected_start date, p_expected_end date, p_expected_revision integer, p_operation uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare actor uuid := app_private.require_user(); saved daterange[]; updated daterange[]; revision integer;
  prior_period daterange; next_period daterange; payload jsonb; receipt app_private.operation_receipt;
begin
  perform app_private.royalty_partner_check(p_partner);
  if p_operation is null or p_expected_revision is null or ((p_starts_on is null) <> (p_ends_on is null))
    or ((p_expected_start is null) <> (p_expected_end is null))
    or (p_starts_on is null and p_expected_start is null)
    or p_starts_on < date '0001-01-01' or p_ends_on > date '9999-12-31'
    or p_expected_start < date '0001-01-01' or p_expected_end > date '9999-12-31'
    or p_starts_on > p_ends_on or p_expected_start > p_expected_end then
    perform app_private.fail('validation', 'Укажите первый и последний день каникул');
  end if;
  if p_expected_start is not null then prior_period := daterange(p_expected_start, p_expected_end, '[]'); end if;
  if p_starts_on is not null then next_period := daterange(p_starts_on, p_ends_on, '[]'); end if;

  payload := jsonb_build_object('partner', p_partner, 'period', next_period, 'prior_period', prior_period,
    'expected_revision', p_expected_revision);
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_operation::text, 0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command <> 'royalty_extra_holiday_set' or receipt.payload <> payload then
      perform app_private.fail('idempotency-conflict', 'Эта операция уже выполнена с другими данными');
    end if;
    return;
  end if;
  select royalty_extra_holidays, royalty_extra_holidays_revision into saved, revision
    from public.partner where id=p_partner for update;
  if revision is distinct from p_expected_revision or (prior_period is not null and array_position(saved, prior_period) is null) then
    perform app_private.fail('version-conflict', 'Период уже изменился. Откройте каникулы заново');
  end if;
  updated := array_remove(saved, prior_period);
  if next_period is not null and array_position(updated, next_period) is null then
    updated := array_append(updated, next_period);
  end if;
  updated := array(select r from unnest(updated) r order by r);
  if saved <> updated then
    update public.partner set royalty_extra_holidays=updated, royalty_extra_holidays_revision=revision+1,
      updated_at=now() where id=p_partner;
    perform app_private.audit('royalty.extra_holiday', 'partner', p_partner, p_partner,
      jsonb_build_object('before', app_private.royalty_holiday_periods(array_remove(array[prior_period], null)),
        'after', app_private.royalty_holiday_periods(array_remove(array[next_period], null))));
  end if;
  insert into app_private.operation_receipt(user_id,operation_id,command,payload,result)
    values(actor,p_operation,'royalty_extra_holiday_set',payload,'null'::jsonb);
end $$;

revoke all on function public.royalty_extra_holiday_set(uuid,date,date,date,date,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.royalty_extra_holiday_set(uuid,date,date,date,date,integer,uuid) to authenticated;
insert into app_private.client_command(fn) values ('public.royalty_extra_holiday_set(uuid,date,date,date,date,integer,uuid)');

-- Replaced existing RPCs retain their owners on upgraded installations.
revoke all on function app_private.royalty_holidays(date,daterange[]),
  app_private.royalty_holiday_periods(daterange[]), app_private.royalty_holiday_month(datemultirange,date,date)
  from public,anon,authenticated,service_role;
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.royalty_holidays(date,daterange[]),
      app_private.royalty_holiday_periods(daterange[]), app_private.royalty_holiday_month(datemultirange,date,date) to %I', trusted);
  end loop;
end
$acl$;

create or replace function app_private.royalty_ledger(p_partner uuid)
returns table (month date, revenue_minor bigint, rate_bp int, accrued_minor bigint, manual_minor bigint, paid_minor bigint,
  debt_minor bigint, is_open boolean)
language sql stable security definer set search_path = public, app_private, pg_temp as $$
  with start as (
    select royalty_from as f, app_private.royalty_holidays(royalty_holiday_from, royalty_extra_holidays) as holidays from public.partner where id = p_partner
  ), months as (
    select date_trunc('month', day)::date as m from public.daily_revenue, start
      where partner_id = p_partner and (start.f is null or day >= start.f)
    union select month from public.royalty_manual where partner_id = p_partner
    union select month from public.royalty_payment where partner_id = p_partner
  ), rev as (
    select date_trunc('month', day)::date as m, sum(total_minor)::bigint as v,
      sum(total_minor) filter (where not (day <@ start.holidays)) as billable from public.daily_revenue, start
      where partner_id = p_partner and (start.f is null or day >= start.f) group by 1
  ), x as (
    select m.m, coalesce(rev.v, 0) as revenue, coalesce(rev.billable, 0) as billable, app_private.rate_bp(p_partner, m.m) as bp,
      coalesce((select sum(amount_minor) from public.royalty_manual r where r.partner_id = p_partner and r.month is not distinct from m.m), 0)::bigint as manual,
      coalesce((select sum(amount_minor) from public.royalty_payment r where r.partner_id = p_partner and r.month is not distinct from m.m), 0)::bigint as paid,
      coalesce(m.m >= app_private.current_month(), false) as open
    from months m left join rev on rev.m = m.m
  )
  select x.m, x.revenue, x.bp, round(x.billable * x.bp / 10000.0)::bigint, x.manual, x.paid,
    case when x.open then x.manual - x.paid else round(x.billable * x.bp / 10000.0)::bigint + x.manual - x.paid end,
    x.open
  from x order by x.m
$$;

create or replace function app_private.fin_month(p_partner uuid, p_locations uuid[], p_month date, p_include_common boolean)
returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with rate as (
    select royalty_from, app_private.rate_bp(p_partner, p_month) bp,
      app_private.royalty_holidays(royalty_holiday_from, royalty_extra_holidays) as holidays
    from public.partner where id = p_partner
  ), r as (
    select coalesce(sum(total_minor), 0)::bigint t, coalesce(sum(cash_minor), 0)::bigint c, coalesce(sum(card_minor), 0)::bigint k,
      coalesce(sum(total_minor) filter (where day <@ rate.holidays), 0) as waived
    from public.daily_revenue cross join rate where location_id = any(p_locations) and day >= p_month and day < (p_month + interval '1 month')::date
  ), w as (
    select coalesce(sum(earned_minor), 0)::bigint e, coalesce(sum(return_minor), 0)::bigint refunds,
      coalesce(sum(earned_minor) filter (where day < p_month + 15), 0)::bigint first_half,
      coalesce(sum(earned_minor) filter (where day >= p_month + 15), 0)::bigint second_half,
      (count(*) filter (where counts_as_exit))::int n from public.work_shift
    where location_id = any(p_locations) and status = 'closed' and day >= p_month and day < (p_month + interval '1 month')::date
  ), p as (
    select case when count(*) = cardinality(p_locations) then sum(amount_minor)::bigint end v
    from public.revenue_plan where location_id = any(p_locations) and month = p_month
  ), x as (
    select coalesce(sum(amount_minor), 0)::bigint v from app_private.expense_rows(p_partner, p_locations, p_month, p_include_common)
  ), q as (
    select bp, holidays, royalty_from,
      case when p_month < royalty_from then 0 else round((r.t - r.waived) * bp / 10000)::bigint end v,
      case when p_month < royalty_from then 0 else round(r.t::numeric * bp / 10000)::bigint
          - round((r.t - r.waived) * bp / 10000)::bigint end as waived
    from r, rate
  )
  select jsonb_build_object(
    'month', p_month, 'revenue_minor', r.t, 'cash_minor', r.c, 'card_minor', r.k, 'plan_minor', p.v,
    'pct', case when p.v > 0 then round(r.t * 100.0 / p.v, 1) end,
    'payroll_minor', w.e, 'payroll_halves', jsonb_build_array(w.first_half, w.second_half),
    'shifts', w.n, 'return_minor', w.refunds,
    'rate_bp', q.bp,
    'royalty_minor', q.v,
    'waived_royalty_minor', q.waived,
    'expenses_minor', x.v,
    'net_minor', r.t - w.refunds - w.e - q.v - x.v,
    'is_open', p_month >= app_private.current_month())
    || app_private.royalty_holiday_month(q.holidays, p_month, q.royalty_from)
  from r, w, p, x, q
$$;

create or replace function app_private.google_finance_rows(p_from date, p_through date)
returns table (
  partner_id uuid, partner text, point_id uuid, point text, month text, day text,
  currency text, minor_unit int, kind text, key text, category text, amount text, cash text, card text
)
language sql stable security definer
set search_path = pg_catalog, public, app_private, pg_temp as $$
  with daily as (
    select r.partner_id, r.location_id, date_trunc('month', r.day)::date as month, r.day,
      r.currency, 'revenue'::text as kind, 'revenue:' || r.location_id || ':' || r.day || ':' || r.currency as key,
      null::text as category, sum(r.total_minor) as amount,
      case when sum(r.unallocated_minor) < sum(r.total_minor) or sum(r.total_minor) = 0 then sum(r.cash_minor) end as cash,
      case when sum(r.unallocated_minor) < sum(r.total_minor) or sum(r.total_minor) = 0 then sum(r.card_minor) end as card
    from public.daily_revenue r
    join public.location l on l.id = r.location_id and l.partner_id = r.partner_id
    where r.day between p_from and p_through
    group by r.partner_id, r.location_id, r.day, r.currency
  ), source as (
    select * from daily
    union all
    select l.partner_id, d.location_id, date_trunc('month', d.day)::date, d.day, l.currency,
      'day_off', 'day_off:' || d.location_id || ':' || d.day, null, null, null, null
    from app_private.revenue_day_off d join public.location l on l.id = d.location_id
    where d.day between p_from and p_through
    union all
    select l.partner_id, x.location_id, x.month, null, l.currency,
      'plan', 'plan:' || x.location_id || ':' || x.month, null, x.amount_minor, null, null
    from public.revenue_plan x join public.location l on l.id = x.location_id
    where x.month between p_from and p_through
    union all
    select w.partner_id, w.location_id, date_trunc('month', w.day)::date, w.day, l.currency,
      'payroll', 'payroll:' || w.location_id || ':' || w.day,
      case when bool_or(w.pay_policy ? 'automatic' and w.earned_minor is null) then 'Смены на подтверждение' end,
      sum(w.earned_minor), null, null
    from public.work_shift w join public.location l on l.id = w.location_id
    where w.status = 'closed' and w.day between p_from and p_through
    group by w.partner_id, w.location_id, w.day, l.currency
    union all
    select w.partner_id, w.location_id, date_trunc('month', w.day)::date, w.day, l.currency,
      'return', 'return:' || w.location_id || ':' || w.day, null, sum(w.return_minor), null, null
    from public.work_shift w join public.location l on l.id = w.location_id
    where w.status = 'closed' and w.return_minor > 0 and w.day between p_from and p_through
    group by w.partner_id, w.location_id, w.day, l.currency
    union all
    select e.partner_id, e.location_id, e.month, null, p.currency,
      'expense', 'expense:' || e.id, e.category, e.amount_minor, null, null
    from app_private.expense_effective_rows(null, p_from, p_through) e join public.partner p on p.id = e.partner_id
    where e.month between p_from and p_through
    union all
    select p.id, null, d.month, null, p.currency,
      'royalty', 'royalty:' || p.id || ':' || d.month, null,
      round(coalesce(sum(d.amount) filter (where not (d.day <@ app_private.royalty_holidays(p.royalty_holiday_from, p.royalty_extra_holidays))), 0)
        * app_private.rate_bp(p.id, d.month) / 10000.0), null, null
    from daily d join public.partner p on p.id = d.partner_id and p.currency = d.currency
    where not p.is_demo and (p.royalty_from is null or d.month >= p.royalty_from)
    group by p.id, d.month
    union all
    select a.partner_id, null, a.month, null, p.currency,
      case when a.kind = 'past_debt' then 'royalty_past_debt' else 'royalty_adjustment' end,
      'royalty_adjustment:' || a.id, null, a.amount_minor, null, null
    from public.royalty_manual a join public.partner p on p.id = a.partner_id
    where a.month between p_from and p_through
      or (a.month is null and (a.created_at at time zone 'Europe/Moscow')::date between p_from and p_through)
    union all
    select x.partner_id, null, x.month, x.paid_on, p.currency,
      'royalty_payment', 'royalty_payment:' || x.id, case when x.paid_on is null then 'Оплата подтверждена без даты' end, x.amount_minor, null, null
    from public.royalty_payment x join public.partner p on p.id = x.partner_id
    where (x.paid_on <= p_through and (x.month >= p_from or x.paid_on >= p_from))
      or (x.paid_on is null and (x.created_at at time zone 'Europe/Moscow')::date <= p_through
          and (x.month >= p_from or (x.created_at at time zone 'Europe/Moscow')::date >= p_from))
  )
  select s.partner_id, p.name, s.location_id, l.name, s.month::text, s.day::text, s.currency,
    c.minor_unit::int, s.kind, s.key, s.category, s.amount::text, s.cash::text, s.card::text
  from source s
  join public.partner p on p.id = s.partner_id and not p.is_demo
  left join public.location l on l.id = s.location_id and l.partner_id = s.partner_id
  join public.currency c on c.code = s.currency
  where p_from <= p_through and p_from = date_trunc('month', p_from)::date
    and (s.location_id is null or l.id is not null)
  order by s.month desc, p.name, s.partner_id, s.currency, s.day, s.key
$$;

create or replace function public.royalty_my() returns jsonb
language plpgsql stable security definer set search_path = public, app_private, pg_temp as $$
declare v_partner uuid; v_partners uuid[]; p public.partner; v_cur date := app_private.current_month(); v_open record; v_elapsed int; v_days int; v_holidays datemultirange;
begin
  perform app_private.require_user();
  select array_agg(distinct scope_id) into v_partners
    from app_private.active_assignments() a where a.role = 'franchisee' and a.scope_id is not null;
  if v_partners is null then perform app_private.fail('forbidden', 'Роялти видит франчайзи'); end if;
  if cardinality(v_partners) > 1 then perform app_private.fail('validation', 'К аккаунту привязано несколько франчайзи. Обратитесь в управляющую компанию'); end if;
  v_partner := v_partners[1];
  perform app_private.require_perm('revenue.read', v_partner);
  select * into p from public.partner where id = v_partner;
  v_holidays := app_private.royalty_holidays(p.royalty_holiday_from, p.royalty_extra_holidays);
  select * into v_open from app_private.royalty_ledger(v_partner) g where g.month = v_cur;
  v_days := extract(day from (v_cur + interval '1 month - 1 day'))::int;
  v_elapsed := greatest(1, extract(day from (now() at time zone 'Europe/Moscow'))::int - 1);
  return jsonb_build_object(
    'partner_id', p.id, 'partner_name', p.name, 'currency', p.currency,
    'rate_bp', app_private.rate_bp(p.id, v_cur),
    'debt_minor', (select coalesce(sum(debt_minor), 0) from app_private.royalty_ledger(v_partner) g where not g.is_open),
    'live', jsonb_build_object('month', v_cur,
      'revenue_minor', coalesce(v_open.revenue_minor, 0), 'accrued_minor', coalesce(v_open.accrued_minor, 0),
      -- прогноз на конец месяца по темпу прошедших дней
      'projected_accrual_minor', round(coalesce(v_open.accrued_minor, 0)::numeric / v_elapsed * v_days)::bigint,
      'paid_minor', coalesce(v_open.paid_minor, 0),
      'waived_royalty_minor', round(coalesce(v_open.revenue_minor, 0)::numeric * app_private.rate_bp(p.id, v_cur) / 10000)::bigint
        - coalesce(v_open.accrued_minor, 0))
      || app_private.royalty_holiday_month(v_holidays, v_cur, p.royalty_from),
    'undated', (select to_jsonb(g) from app_private.royalty_ledger(v_partner) g where g.month is null),
    'months', coalesce((select jsonb_agg(to_jsonb(g) || app_private.royalty_manual_breakdown(v_partner, g.month) order by g.month desc) from app_private.royalty_ledger(v_partner) g where g.month is not null), '[]'::jsonb),
    'undated_payments', coalesce((select jsonb_agg(jsonb_build_object('month', r.month, 'amount_minor', r.amount_minor,
      'paid_on', r.paid_on, 'note', r.note) order by r.paid_on desc) from public.royalty_payment r
      where r.partner_id = v_partner and r.month is null), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('month', r.month, 'amount_minor', r.amount_minor, 'paid_on', r.paid_on, 'note', r.note)
      order by r.paid_on desc) from public.royalty_payment r where r.partner_id = v_partner and r.month is not null), '[]'::jsonb));
end $$;

create or replace function public.royalty_partner(p_partner uuid) returns jsonb
language plpgsql stable security definer set search_path = public, app_private, pg_temp as $$
declare p public.partner; v_holidays datemultirange;
begin
  perform app_private.require_user();
  perform app_private.require_perm('royalty.manage');
  select * into p from public.partner where id = p_partner;
  if not found then perform app_private.fail('not-found', 'Франчайзи не найден'); end if;
  v_holidays := app_private.royalty_holidays(p.royalty_holiday_from, p.royalty_extra_holidays);
  return jsonb_build_object(
    'partner_id', p.id, 'partner_name', p.name, 'currency', p.currency,
    'rate_bp', app_private.rate_bp(p.id, app_private.current_month()),
    'extra_holidays', app_private.royalty_holiday_periods(p.royalty_extra_holidays),
    'extra_holidays_revision', p.royalty_extra_holidays_revision,
    'royalty_holiday_from', p.royalty_holiday_from,
    'royalty_holiday_until', (p.royalty_holiday_from + interval '2 months')::date,
    'royalty_accrual_from', greatest((p.royalty_holiday_from + interval '2 months')::date, p.royalty_from),
    'undated', (select to_jsonb(g) from app_private.royalty_ledger(p.id) g where g.month is null),
    'months', coalesce((select jsonb_agg(to_jsonb(g) || app_private.royalty_manual_breakdown(p.id, g.month)
      || jsonb_build_object('waived_royalty_minor', round(g.revenue_minor::numeric * g.rate_bp / 10000)::bigint - g.accrued_minor)
      || app_private.royalty_holiday_month(v_holidays, g.month, p.royalty_from)
      order by g.month desc) from app_private.royalty_ledger(p.id) g where g.month is not null), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'month', r.month, 'amount_minor', r.amount_minor, 'paid_on', r.paid_on,
        'note', r.note, 'created_at', r.created_at) order by r.paid_on desc, r.created_at desc)
      from public.royalty_payment r where r.partner_id = p.id), '[]'::jsonb),
    'manual', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'month', r.month, 'amount_minor', r.amount_minor, 'note', r.note,
        'created_at', r.created_at) order by r.month desc)
      from public.royalty_manual r where r.partner_id = p.id), '[]'::jsonb),
    'rates', coalesce((select jsonb_agg(jsonb_build_object('effective_from', r.effective_from, 'rate_bp', r.rate_bp) order by r.effective_from desc)
      from public.royalty_rate r where r.partner_id = p.id), '[]'::jsonb));
end $$;
