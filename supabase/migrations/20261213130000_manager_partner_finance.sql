-- The owner and network manager read the same scoped report. Only the public
-- wrappers decide which partner and which detail the authenticated caller can see.
create function app_private.partner_finance_royalty(p_partner uuid) returns jsonb
language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare p public.partner; v_cur date := app_private.current_month(); v_open record; v_elapsed int; v_days int; v_holidays datemultirange;
begin
  select * into p from public.partner where id = p_partner;
  v_holidays := app_private.royalty_holidays(p.royalty_holiday_from, p.royalty_extra_holidays);
  select * into v_open from app_private.royalty_ledger(p_partner) g where g.month = v_cur;
  v_days := extract(day from (v_cur + interval '1 month - 1 day'))::int;
  v_elapsed := greatest(1, extract(day from (now() at time zone 'Europe/Moscow'))::int - 1);
  return jsonb_build_object(
    'partner_id', p.id, 'partner_name', p.name, 'currency', p.currency,
    'rate_bp', app_private.rate_bp(p.id, v_cur),
    'debt_minor', (select coalesce(sum(debt_minor), 0) from app_private.royalty_ledger(p_partner) g where not g.is_open),
    'live', jsonb_build_object('month', v_cur,
      'revenue_minor', coalesce(v_open.revenue_minor, 0), 'accrued_minor', coalesce(v_open.accrued_minor, 0),
      -- прогноз на конец месяца по темпу прошедших дней
      'projected_accrual_minor', round(coalesce(v_open.accrued_minor, 0)::numeric / v_elapsed * v_days)::bigint,
      'paid_minor', coalesce(v_open.paid_minor, 0),
      'waived_royalty_minor', round(coalesce(v_open.revenue_minor, 0)::numeric * app_private.rate_bp(p.id, v_cur) / 10000)::bigint
        - coalesce(v_open.accrued_minor, 0))
      || app_private.royalty_holiday_month(v_holidays, v_cur, p.royalty_from),
    'undated', (select to_jsonb(g) from app_private.royalty_ledger(p_partner) g where g.month is null),
    'months', coalesce((select jsonb_agg(to_jsonb(g) || app_private.royalty_manual_breakdown(p_partner, g.month) order by g.month desc) from app_private.royalty_ledger(p_partner) g where g.month is not null), '[]'::jsonb),
    'undated_payments', coalesce((select jsonb_agg(jsonb_build_object('month', r.month, 'amount_minor', r.amount_minor,
      'paid_on', r.paid_on, 'note', r.note) order by r.paid_on desc) from public.royalty_payment r
      where r.partner_id = p_partner and r.month is null), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('month', r.month, 'amount_minor', r.amount_minor, 'paid_on', r.paid_on, 'note', r.note)
      order by r.paid_on desc) from public.royalty_payment r where r.partner_id = p_partner and r.month is not null), '[]'::jsonb));
end $$;

create function app_private.partner_finance_report(p_partner uuid, p_month date, p_location uuid, p_staff boolean, p_royalty boolean)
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
      order by e.category, l.name nulls first)
      from app_private.expense_rows(p_partner, v_locs, v_month, v_include_common) e left join public.location l on l.id = e.location_id), '[]'::jsonb),
    'expense_categories', coalesce((select jsonb_agg(c order by n desc, c) from (
        select category c, count(*) n from public.expense where partner_id = p_partner group by category) t), '[]'::jsonb),
    'prev_expenses_count', (select count(*) from app_private.expense_repeat_candidates(p_partner, v_month)),
    'royalty', case when v_include_common and p_royalty then app_private.partner_finance_royalty(p_partner) end);
end $$;

create or replace function public.royalty_my() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_partner uuid; v_partners uuid[];
begin
  perform app_private.require_user();
  select array_agg(distinct scope_id) into v_partners
    from app_private.active_assignments() a where a.role = 'franchisee' and a.scope_id is not null;
  if v_partners is null then perform app_private.fail('forbidden', 'Роялти видит франчайзи'); end if;
  if cardinality(v_partners) > 1 then perform app_private.fail('validation', 'К аккаунту привязано несколько франчайзи. Обратитесь в управляющую компанию'); end if;
  v_partner := v_partners[1];
  perform app_private.require_perm('revenue.read', v_partner);
  return app_private.partner_finance_royalty(v_partner);
end $$;

create or replace function public.finance_my(p_month date, p_location uuid default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_partner uuid; v_partners uuid[];
begin
  perform app_private.require_user();
  select array_agg(distinct scope_id) into v_partners
    from app_private.active_assignments() a where a.role = 'franchisee' and a.scope_id is not null;
  if v_partners is null then perform app_private.fail('forbidden', 'Финансы видит франчайзи'); end if;
  if cardinality(v_partners) > 1 then perform app_private.fail('validation', 'К аккаунту привязано несколько франчайзи. Обратитесь в управляющую компанию'); end if;
  v_partner := v_partners[1];
  perform app_private.require_perm('revenue.read', v_partner);
  return app_private.partner_finance_report(v_partner, p_month, p_location, true, true);
end $$;

create function public.manager_partner_finance(p_partner uuid, p_month date, p_location uuid default null)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_staff boolean;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform app_private.require_perm('revenue.read');
  if p_month is null or not isfinite(p_month) then
    perform app_private.fail('validation', 'Укажите месяц отчёта', 'month');
  end if;
  -- The aggregate remains available, but named payroll requires network staff access.
  v_staff := app_private.has_perm('staff.view') or app_private.has_perm('staff.manage');
  return app_private.partner_finance_report(p_partner, p_month, p_location, v_staff, app_private.has_perm('royalty.manage'));
end $$;

revoke all on function app_private.partner_finance_royalty(uuid),
  app_private.partner_finance_report(uuid,date,uuid,boolean,boolean),
  public.manager_partner_finance(uuid,date,uuid) from public, anon, authenticated, service_role;
-- Replacing a public wrapper retains its owner on existing installations.
do $finance_acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres', 'supabase_admin') loop
    execute format('grant execute on function app_private.partner_finance_royalty(uuid),
      app_private.partner_finance_report(uuid,date,uuid,boolean,boolean) to %I', trusted);
  end loop;
end
$finance_acl$;
grant execute on function public.manager_partner_finance(uuid,date,uuid) to authenticated;
insert into app_private.client_command(fn) values ('public.manager_partner_finance(uuid,date,uuid)');
