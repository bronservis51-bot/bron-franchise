create table app_private.purchase_expense_scope (
  counterparty_id uuid primary key references app_private.supply_counterparty(counterparty_id),
  partner_id uuid not null references public.partner(id),
  location_id uuid references public.location(id),
  starts_on date not null check (isfinite(starts_on)),
  enabled boolean not null default false
);

create table app_private.purchase_expense_snapshot (
  counterparty_id uuid primary key references app_private.purchase_expense_scope(counterparty_id),
  partner_id uuid not null references public.partner(id),
  starts_on date not null,
  currency text not null default 'RUB' references public.currency(code),
  fetched_at timestamptz not null check (isfinite(fetched_at)),
  documents jsonb not null check (jsonb_typeof(documents) = 'array')
);

-- A correction is applied to the source document instead of replacing it.
create table app_private.purchase_expense_adjustment (
  counterparty_id uuid not null references app_private.purchase_expense_scope(counterparty_id),
  partner_id uuid not null references public.partner(id),
  document_id uuid not null,
  currency text not null default 'RUB' references public.currency(code),
  amount_minor bigint not null check (amount_minor <> 0),
  reason text not null check (btrim(reason) <> ''),
  updated_at timestamptz not null default now(),
  primary key (counterparty_id, partner_id, document_id, currency)
);

alter table app_private.purchase_expense_scope enable row level security;
alter table app_private.purchase_expense_snapshot enable row level security;
alter table app_private.purchase_expense_adjustment enable row level security;
revoke all on app_private.purchase_expense_scope, app_private.purchase_expense_snapshot,
  app_private.purchase_expense_adjustment from public, anon, authenticated, service_role;

-- An observation must cover every configured counterparty, including empty
-- results. A document moved to another month or counterparty cannot survive
-- alongside the replacement from a partially refreshed batch.
create function app_private.purchase_expense_store(p_batch jsonb, p_fetched_at timestamptz)
returns boolean language plpgsql
set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_day date := (p_fetched_at at time zone 'Europe/Moscow')::date;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' or p_fetched_at is null
      or not isfinite(p_fetched_at) or p_fetched_at > now() + interval '5 minutes' then
    perform app_private.fail('validation', 'Неверная выгрузка закупок');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bron.purchase_expense_store', 0));
  if exists (select 1 from app_private.purchase_expense_snapshot where fetched_at >= p_fetched_at) then
    return false;
  end if;

  if jsonb_array_length(p_batch) <> (select count(*) from app_private.purchase_expense_scope)
     or exists (
       select 1
       from jsonb_to_recordset(p_batch) b(counterparty_id uuid, partner_id uuid, starts_on date, currency text, documents jsonb)
       left join app_private.purchase_expense_scope s on s.counterparty_id = b.counterparty_id
       left join app_private.supply_counterparty c on c.counterparty_id = s.counterparty_id
       left join public.partner p on p.id = s.partner_id
       where s.partner_id is distinct from b.partner_id or c.partner_id is distinct from s.partner_id
          or s.starts_on is distinct from b.starts_on or p.currency is distinct from coalesce(b.currency, 'RUB')
          or p.currency not in ('RUB', 'TRY', 'KZT') or p.is_demo
          or (s.location_id is not null and not exists (
            select 1 from public.location l where l.id = s.location_id and l.partner_id = s.partner_id))
          or jsonb_typeof(b.documents) is distinct from 'array'
     ) or (select count(distinct x->>'counterparty_id') from jsonb_array_elements(p_batch) x) <> jsonb_array_length(p_batch) then
    perform app_private.fail('version-conflict', 'Привязки закупок изменились или выгрузка неполная');
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_batch) b(starts_on date, currency text, documents jsonb)
    cross join lateral jsonb_to_recordset(b.documents) d(
      id uuid, kind text, document_number text, document_day date, amount_minor bigint,
      cbr_rate_day date, cbr_nominal integer, cbr_value numeric)
    where d.id is null or d.kind is null or d.kind not in ('demand','salesreturn')
      or nullif(btrim(d.document_number), '') is null or length(d.document_number) > 160
      or d.document_day is null or not isfinite(d.document_day)
      or d.document_day < b.starts_on or d.document_day > v_day
      or d.amount_minor is null or d.amount_minor < 0
      or (coalesce(b.currency, 'RUB') <> 'RUB' and (
        d.cbr_rate_day is null or not isfinite(d.cbr_rate_day) or d.cbr_rate_day > d.document_day
        or d.cbr_nominal is null or d.cbr_nominal <= 0
        or d.cbr_value is null or d.cbr_value <= 0 or d.cbr_value >= 'Infinity'::numeric))
  ) or exists (
    select 1 from jsonb_to_recordset(p_batch) b(documents jsonb)
    cross join lateral jsonb_to_recordset(b.documents) d(id uuid)
    group by d.id having count(*) > 1
  ) then
    perform app_private.fail('validation', 'Некорректные или повторяющиеся документы закупок');
  end if;

  insert into app_private.purchase_expense_snapshot(counterparty_id, partner_id, starts_on, currency, fetched_at, documents)
  select b.counterparty_id, b.partner_id, b.starts_on, coalesce(b.currency, 'RUB'), p_fetched_at, b.documents
  from jsonb_to_recordset(p_batch) b(counterparty_id uuid, partner_id uuid, starts_on date, currency text, documents jsonb)
  on conflict (counterparty_id) do update set partner_id = excluded.partner_id, starts_on = excluded.starts_on,
    currency = excluded.currency, fetched_at = excluded.fetched_at, documents = excluded.documents;
  return true;
end $$;

create function app_private.purchase_expense_entries(
  p_partner uuid, p_from date, p_through date, p_preview boolean default false
) returns table (
  id uuid, partner_id uuid, location_id uuid, month date, document_day date, document_number text,
  kind text, source_minor bigint, amount_minor bigint, adjusted boolean, fetched_at timestamptz
)
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select md5('moysklad:' || d.kind || ':' || d.id)::uuid, s.partner_id, s.location_id,
    date_trunc('month', d.document_day)::date, d.document_day, d.document_number, d.kind,
    source.amount, source.amount + coalesce(a.amount_minor, 0), a.document_id is not null, snap.fetched_at
  from app_private.purchase_expense_scope s
  join app_private.supply_counterparty c using (counterparty_id)
  join public.partner p on p.id = s.partner_id and not p.is_demo
  join public.currency currency on currency.code = p.currency
  join app_private.purchase_expense_snapshot snap on snap.counterparty_id = s.counterparty_id
    and snap.partner_id = s.partner_id and snap.starts_on = s.starts_on and snap.currency = p.currency
  cross join lateral jsonb_to_recordset(snap.documents) d(
    id uuid, kind text, document_number text, document_day date, amount_minor bigint,
    cbr_nominal integer, cbr_value numeric)
  cross join lateral (select case when snap.currency = 'RUB' then d.amount_minor
    else round(d.amount_minor::numeric * d.cbr_nominal * (10::numeric ^ currency.minor_unit) / (100 * d.cbr_value))::bigint
    end as converted_minor) conversion
  cross join lateral (select case when d.kind = 'salesreturn' then -conversion.converted_minor else conversion.converted_minor end as amount) source
  left join app_private.purchase_expense_adjustment a on a.counterparty_id = s.counterparty_id
    and a.partner_id = s.partner_id and a.document_id = d.id and a.currency = snap.currency
  where (p_partner is null or s.partner_id = p_partner) and c.partner_id = s.partner_id
    and (s.enabled or p_preview) and d.document_day between p_from and p_through
    and (s.location_id is null or exists (
      select 1 from public.location l where l.id = s.location_id and l.partner_id = s.partner_id))
$$;

create function app_private.purchase_expense_status(p_partner uuid, p_location uuid, p_month date)
returns jsonb language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select case when count(*) > 0 then jsonb_build_object(
    'fetched_at', case when count(snap.counterparty_id) = count(*) then min(snap.fetched_at) end)
  end
  from app_private.purchase_expense_scope s
  join app_private.supply_counterparty c on c.counterparty_id = s.counterparty_id and c.partner_id = s.partner_id
  join public.partner p on p.id = s.partner_id and not p.is_demo
  left join app_private.purchase_expense_snapshot snap on snap.counterparty_id = s.counterparty_id
    and snap.partner_id = s.partner_id and snap.starts_on = s.starts_on and snap.currency = p.currency
  where s.partner_id = p_partner and s.enabled and s.starts_on < p_month + interval '1 month'
    and (p_location is null or s.location_id = p_location)
$$;

-- Keep the manual-only row helper used by expense mutations and recurring
-- expenses. Reports add purchases as read-only rows with a stable document ID.
create function app_private.expense_finance_rows(p_partner uuid, p_from date, p_through date)
returns setof public.expense language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select e.* from app_private.expense_effective_rows(p_partner, p_from, p_through) e
  union all
  select (jsonb_populate_record(null::public.expense, jsonb_build_object(
    'id', d.id, 'partner_id', d.partner_id, 'location_id', d.location_id, 'month', d.month,
    'category', 'Плёнки и материалы', 'amount_minor', d.amount_minor, 'recurring', false,
    'created_at', d.fetched_at, 'updated_at', d.fetched_at
  ))).*
  from app_private.purchase_expense_entries(p_partner, p_from,
    (date_trunc('month', p_through) + interval '1 month - 1 day')::date) d
$$;

create or replace function app_private.expense_rows(p_partner uuid, p_locations uuid[], p_month date, p_include_common boolean)
returns setof public.expense language sql stable security definer
set search_path = pg_catalog, public, app_private, pg_temp as $$
  select e.* from app_private.expense_finance_rows(p_partner, p_month, p_month) e
  where e.location_id = any(p_locations) or (p_include_common and e.location_id is null)
$$;

revoke all on function app_private.purchase_expense_store(jsonb,timestamptz),
  app_private.purchase_expense_entries(uuid,date,date,boolean),
  app_private.purchase_expense_status(uuid,uuid,date),
  app_private.expense_finance_rows(uuid,date,date) from public, anon, authenticated, service_role;
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.purchase_expense_store(jsonb,timestamptz),
      app_private.purchase_expense_entries(uuid,date,date,boolean), app_private.purchase_expense_status(uuid,uuid,date),
      app_private.expense_finance_rows(uuid,date,date) to %I', trusted);
    execute format('grant select on app_private.supply_counterparty, app_private.purchase_expense_scope,
      app_private.purchase_expense_snapshot, app_private.purchase_expense_adjustment to %I', trusted);
  end loop;
end $acl$;
