-- Use the same purchase entries in the partner report, network totals and export.
create or replace function app_private.partner_finance_report(p_partner uuid, p_month date, p_location uuid, p_staff boolean, p_royalty boolean)
returns jsonb language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare p public.partner; v_month date := date_trunc('month', p_month)::date; v_locs uuid[]; v_all uuid[]; m date;
  v_months jsonb := '[]'::jsonb;
  v_include_common boolean := p_location is null;
begin
  select * into p from public.partner where id = p_partner;
  if not found then perform app_private.fail('not-found', 'Франчайзи не найден'); end if;
  select coalesce(array_agg(id order by name), '{}'::uuid[]) into v_all from public.location where partner_id = p_partner;
  if p_location is not null and not (p_location = any(v_all)) then perform app_private.fail('not-found', 'Точка не найдена'); end if;
  v_locs := case when v_include_common then v_all else array[p_location] end;
  for m in select generate_series(v_month - interval '5 months', v_month, interval '1 month')::date loop
    v_months := v_months || jsonb_build_array(app_private.finance_month_with_payroll_status(p_partner, v_locs, m, v_include_common));
  end loop;
  return jsonb_build_object(
    'partner_name', p.name, 'partner_status', p.status, 'currency', p.currency, 'month', v_month, 'location_id', p_location,
    'locations', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'status', status) order by name)
      from public.location where partner_id = p_partner), '[]'::jsonb),
    'current', app_private.finance_month_with_payroll_status(p_partner, v_locs, v_month, v_include_common),
    'months', v_months,
    'by_location', case when v_include_common then coalesce((select jsonb_agg(app_private.finance_month_with_payroll_status(p_partner, array[l.id], v_month, false)
        || jsonb_build_object('location_id', l.id, 'location_name', l.name) order by l.name)
      from public.location l where l.partner_id = p_partner), '[]'::jsonb) end,
    'by_staff', case when p_staff then coalesce((select jsonb_agg(jsonb_build_object('user_id', u.id, 'full_name', u.full_name,
        'shifts', x.n, 'revenue_minor', x.t, 'earned_minor', x.e,
        'payroll_halves', jsonb_build_array(x.first_half, x.second_half)) order by x.e desc)
      from (select employee_id, (count(*) filter (where counts_as_exit))::int n,
            sum(total_minor)::bigint t, sum(earned_minor)::bigint e,
            coalesce(sum(earned_minor) filter (where day < v_month + 15), 0)::bigint first_half,
            coalesce(sum(earned_minor) filter (where day >= v_month + 15), 0)::bigint second_half
          from public.work_shift
          where location_id = any(v_locs) and status = 'closed' and day >= v_month and day < v_month + interval '1 month'
          group by employee_id) x
      join public.app_user u on u.id = x.employee_id), '[]'::jsonb) else '[]'::jsonb end,
    'expenses', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'month', e.month, 'location_id', e.location_id, 'location_name', l.name,
        'category', e.category, 'amount_minor', e.amount_minor, 'note', e.note, 'recurring', e.recurring)
      || case when e.repeat_series_id is null then '{}'::jsonb else jsonb_build_object('repeat_series_id', e.repeat_series_id) end
      || case when d.id is not null then jsonb_build_object('source', 'moysklad',
        'document_kind', d.kind, 'document_day', d.document_day)
        when e.id = app_private.purchase_allocation_id(p_partner, v_month, e.location_id)
          then jsonb_build_object('source', 'moysklad') else '{}'::jsonb end
      order by e.category, l.name nulls first, d.document_day, e.id)
      from app_private.expense_rows(p_partner, v_locs, v_month, v_include_common) e
      left join app_private.purchase_expense_entries(p_partner, v_month, (v_month + interval '1 month - 1 day')::date) d
        on d.id = e.id
      left join public.location l on l.id = e.location_id), '[]'::jsonb),
    'purchase_sync', app_private.purchase_expense_status(p_partner,p_location,v_month),
    'expense_categories', coalesce((select jsonb_agg(c order by n desc, c) from (
        select category c, count(*) n from public.expense where partner_id = p_partner group by category) t), '[]'::jsonb),
    'prev_expenses_count', (select count(*) from app_private.expense_repeat_candidates(p_partner, v_month)),
    'royalty', case when v_include_common and p_royalty then app_private.partner_finance_royalty(p_partner) end);
end $$;

create or replace function public.manager_economy(p_month date) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare v_month date := date_trunc('month',p_month)::date;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  return jsonb_build_object(
    'month',v_month,
    'company_expenses',coalesce((select jsonb_agg(jsonb_build_object(
      'id',e.id,'category',e.category,'amount_minor',e.amount_minor,'note',e.note,'created_at',e.created_at
    ) order by e.category,e.created_at,e.id) from app_private.network_expense e where e.month=v_month),'[]'::jsonb),
    'company_expense_totals',coalesce((select jsonb_agg(jsonb_build_object('category',x.category,'amount_minor',x.amount_minor)
      order by x.category) from (select category,sum(amount_minor)::bigint amount_minor
        from app_private.network_expense where month=v_month group by category) x),'[]'::jsonb),
    'partners',coalesce((select jsonb_agg(jsonb_build_object(
      'partner_id',p.id,'partner_name',p.name,'currency',p.currency,
      'payroll_minor',coalesce(w.payroll_minor,0),
      'payroll_pending',coalesce(w.payroll_pending,0),
      'payroll_halves',jsonb_build_array(coalesce(w.first_half,0),coalesce(w.second_half,0)),
      'closed_shifts',coalesce(w.closed_shifts,0),
      'expenses_minor',coalesce(x.expenses_minor,0),
      'expense_categories',coalesce(x.categories,'[]'::jsonb)
    ) order by p.name) from public.partner p
      left join lateral (
        select sum(s.earned_minor)::bigint payroll_minor, count(*)::int closed_shifts,
          count(*) filter (where s.pay_policy ? 'automatic' and s.earned_minor is null) payroll_pending,
          sum(s.earned_minor) filter (where s.day < v_month + 15)::bigint first_half,
          sum(s.earned_minor) filter (where s.day >= v_month + 15)::bigint second_half
        from public.work_shift s where s.partner_id=p.id and s.status='closed'
          and s.day>=v_month and s.day<(v_month+interval '1 month')::date
      ) w on true
      left join lateral (
        select sum(e.category_total)::bigint expenses_minor,
          jsonb_agg(jsonb_build_object('category',e.category,'amount_minor',e.category_total) order by e.category) categories
        from (select category,sum(amount_minor)::bigint category_total
          from app_private.expense_finance_rows(p.id, v_month, v_month) group by category) e
      ) x on true where p.status='active'),'[]'::jsonb)
  );
end $$;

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
    select d.partner_id, d.location_id, d.month, d.document_day, p.currency,
      'expense', 'expense:' || d.id, 'Плёнки и материалы', d.amount_minor, null, null
    from app_private.purchase_expense_entries(null, p_from, p_through) d
    join public.partner p on p.id = d.partner_id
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
