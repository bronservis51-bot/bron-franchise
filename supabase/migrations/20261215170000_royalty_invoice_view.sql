-- The issuing worker reserves one stable request per partner and month. Only
-- provider-confirmed invoices are returned through the existing finance access.
create table app_private.royalty_invoice (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.partner(id),
  month date not null check (isfinite(month) and extract(day from month) = 1),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'preparing' check (status in ('preparing', 'pending', 'paid', 'canceled')),
  provider_invoice_id text unique,
  provider_payment_id text unique,
  payment_url text,
  expires_at timestamptz not null check (isfinite(expires_at)),
  paid_at timestamptz check (isfinite(paid_at)),
  unique (partner_id, month),
  check ((status = 'preparing') = (provider_invoice_id is null)),
  check ((status = 'pending') = (payment_url is not null)),
  check (payment_url is null or (length(payment_url) <= 2048 and
    payment_url ~ '^https://([a-z0-9-]+[.])*(yookassa|yoomoney)[.]ru(/|[?]|$)')),
  check ((status = 'paid') = (paid_at is not null)),
  check ((paid_at is null) = (provider_payment_id is null))
);

alter table app_private.royalty_invoice enable row level security;
revoke all on app_private.royalty_invoice from public, anon, authenticated, service_role;

create or replace function app_private.partner_finance_royalty(p_partner uuid) returns jsonb
language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  p public.partner;
  v_cur date := app_private.current_month();
  v_open record;
  v_elapsed int;
  v_days int;
  v_holidays datemultirange;
  v_show_link boolean;
begin
  select * into p from public.partner where id = p_partner;
  v_show_link := p.status = 'active' and p.currency = 'RUB' and exists (
    select 1 from app_private.active_assignments() a where a.role = 'franchisee' and a.scope_id = p_partner
  );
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
      order by r.paid_on desc) from public.royalty_payment r where r.partner_id = p_partner and r.month is not null), '[]'::jsonb),
    'invoices', coalesce((
      select jsonb_agg(jsonb_build_object('month', i.month, 'amount_minor', i.amount_minor::text,
        'status', case
          when i.status = 'pending' and i.expires_at <= now() then 'expired'
          when i.status = 'pending' and i.amount_minor is distinct from g.debt_minor then 'review'
          else i.status end,
        'payment_url', case when v_show_link and i.status = 'pending' and i.expires_at > now()
          and i.amount_minor = g.debt_minor then i.payment_url end,
        'expires_at', i.expires_at, 'paid_at', i.paid_at
      ) order by i.month desc)
      from app_private.royalty_invoice i
      left join app_private.royalty_ledger(p_partner) g on i.month = g.month
      where i.partner_id = p_partner and i.status <> 'preparing' and i.month < v_cur
    ), '[]'::jsonb));
end $$;

-- Preserve the existing privileges of the shared report. The operational role
-- already allowed to read that report also needs SELECT on its private table.
do $acl$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    grant select on app_private.royalty_invoice to supabase_admin;
    create policy royalty_invoice_admin_read on app_private.royalty_invoice
      for select to supabase_admin using (true);
  end if;
end $acl$;
