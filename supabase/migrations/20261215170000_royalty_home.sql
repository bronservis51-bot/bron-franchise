create table app_private.royalty_invoice_pilot (
  partner_id uuid primary key references public.partner(id),
  starts_month date not null check (isfinite(starts_month) and extract(day from starts_month) = 1)
);

create table app_private.royalty_invoice (
  id uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.partner(id),
  month date not null check (isfinite(month) and extract(day from month) = 1),
  amount_minor bigint not null check (amount_minor > 0),
  status text not null default 'preparing' check (status in ('preparing', 'pending', 'paid', 'canceled')),
  checkout_request_id uuid unique,
  provider_reference text unique,
  provider_payment_id text unique,
  payment_url text,
  expires_at timestamptz not null check (isfinite(expires_at)),
  paid_at timestamptz check (isfinite(paid_at)),
  unique (partner_id, month),
  check ((status = 'preparing') = (provider_reference is null)),
  check ((status = 'pending') = (payment_url is not null)),
  check (payment_url is null or (length(payment_url) <= 2048 and
    payment_url ~ '^https://([a-z0-9-]+[.])*(yookassa|yoomoney)[.]ru(/|[?]|$)')),
  check ((status = 'paid') = (paid_at is not null)),
  check ((paid_at is null) = (provider_payment_id is null))
);

alter table app_private.royalty_invoice_pilot enable row level security;
alter table app_private.royalty_invoice enable row level security;
revoke all on app_private.royalty_invoice_pilot, app_private.royalty_invoice from public, anon, authenticated, service_role;

-- Use the same calendar as the revenue report, including closed days, days off
-- and declared zero revenue. The billing period must already have ended locally.
create function app_private.royalty_revenue_gaps(p_partner uuid, p_month date)
returns table (location_id uuid, day date)
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select l.id, days.day::date
  from public.location l
  cross join lateral jsonb_array_elements_text(app_private.location_month(l,p_month)->'missing_days') days(day)
  where l.partner_id = p_partner
$$;
revoke all on function app_private.royalty_revenue_gaps(uuid,date) from public, anon, authenticated, service_role;

create function public.royalty_home() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  v_partners uuid[];
  v_partner uuid;
  v_start date;
  v_last date;
  v_period record;
  v_month date;
  v_missing record;
  v_invoice app_private.royalty_invoice;
  v_debt bigint;
begin
  perform app_private.require_user();
  select array_agg(distinct scope_id) into v_partners
    from app_private.active_assignments() where role = 'franchisee' and scope_id is not null;
  if v_partners is null then perform app_private.fail('forbidden', 'Роялти видит франчайзи'); end if;
  if cardinality(v_partners) <> 1 then return null; end if;
  v_partner := v_partners[1];
  perform app_private.require_perm('revenue.read', v_partner);

  select s.starts_month into v_start
  from app_private.royalty_invoice_pilot s join public.partner p on p.id=s.partner_id
  where s.partner_id=v_partner and p.status='active' and p.currency='RUB' and not p.is_demo;
  if not found then return null; end if;

  select (least(app_private.current_month(), min(date_trunc('month', app_private.local_today(l.id))::date))
    - interval '1 month')::date into v_last from public.location l where l.partner_id=v_partner;

  -- Keep the first unfinished period visible if completion takes more than a month.
  for v_period in
    select period.day::date as month, g.debt_minor, i as invoice
    from generate_series(v_start, v_last, interval '1 month') period(day)
    left join app_private.royalty_ledger(v_partner) g on g.month=period.day::date
    left join app_private.royalty_invoice i on i.partner_id=v_partner and i.month=period.day::date
    where i.status is distinct from 'paid' or g.debt_minor > 0
    order by period.day
  loop
    v_month := v_period.month;
    v_debt := v_period.debt_minor;
    v_invoice := v_period.invoice;
    select g.location_id, g.day, count(*) over () as n into v_missing
    from app_private.royalty_revenue_gaps(v_partner, v_month) g
    order by g.day, g.location_id limit 1;
    if found then
      return jsonb_build_object('state','missing', 'month',v_month, 'missing_days',v_missing.n,
        'location_id',v_missing.location_id, 'day',v_missing.day);
    end if;

    if coalesce(v_debt,0) <= 0 then continue; end if;
    if v_invoice.id is null or
       (v_invoice.status='preparing' and v_invoice.expires_at > now() and v_invoice.amount_minor=v_debt) then
      return jsonb_build_object('state','preparing', 'month',v_month, 'amount_minor',v_debt::text);
    end if;
    if v_invoice.status='pending' and v_invoice.expires_at > now() and v_invoice.amount_minor=v_debt then
      return jsonb_build_object('state','pay', 'month',v_month, 'amount_minor',v_invoice.amount_minor::text,
        'payment_url',v_invoice.payment_url, 'expires_at',v_invoice.expires_at);
    end if;
    return jsonb_build_object('state','review', 'month',v_month, 'amount_minor',v_debt::text);
  end loop;
  return null;
end $$;

revoke all on function public.royalty_home() from public, anon, authenticated, service_role;
grant execute on function public.royalty_home() to authenticated;
insert into app_private.client_command(fn) values ('public.royalty_home()');
