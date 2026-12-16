create table app_private.purchase_counterparty_catalog (
  id uuid primary key,
  name text not null check (length(btrim(name)) between 1 and 500),
  archived boolean not null,
  fetched_at timestamptz not null check (isfinite(fetched_at))
);

alter table app_private.purchase_counterparty_catalog enable row level security;
revoke all on app_private.purchase_counterparty_catalog from public, anon, authenticated, service_role;

create function app_private.purchase_counterparty_store(p_rows jsonb, p_fetched_at timestamptz)
returns void language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or p_fetched_at is null or not isfinite(p_fetched_at)
     or p_fetched_at > now() + interval '5 minutes'
     or jsonb_array_length(p_rows) > 10000 then
    perform app_private.fail('validation', 'Неверный справочник контрагентов МойСклад');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('bron.purchase_counterparty_catalog', 0));
  if exists (select 1 from app_private.purchase_counterparty_catalog where fetched_at >= p_fetched_at) then return; end if;
  insert into app_private.purchase_counterparty_catalog(id, name, archived, fetched_at)
  select c.id, btrim(c.name), c.archived, p_fetched_at
  from jsonb_to_recordset(p_rows) c(id uuid, name text, archived boolean)
  on conflict (id) do update set name = excluded.name, archived = excluded.archived, fetched_at = excluded.fetched_at;
  delete from app_private.purchase_counterparty_catalog where fetched_at < p_fetched_at;
end $$;

create function app_private.purchase_counterparty_id(p_reference text)
returns uuid language plpgsql immutable strict set search_path = pg_catalog, pg_temp as $$
declare v_ref text := lower(btrim(p_reference)); v_id text;
begin
  v_id := substring(v_ref from '^(?:https://online[.]moysklad[.]ru/app/#company/edit[?]id=|https://api[.]moysklad[.]ru/api/remap/1[.]2/entity/counterparty/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$');
  return v_id::uuid;
end $$;

create function app_private.purchase_manual_candidates(p_partner uuid, p_from date, p_through date)
returns setof public.expense language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select e.* from app_private.expense_effective_rows(p_partner, p_from, p_through) e
  where concat_ws(' ', e.category, e.note) ~* '(материал|пл[её]нк|закупк|поставк|отгруз|накладн|мой[[:space:]]*склад)'
$$;

create function app_private.purchase_link_partner(p_partner uuid)
returns public.partner language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_partner public.partner;
begin
  select * into v_partner from public.partner where id = p_partner and not is_demo;
  if not found then perform app_private.fail('not-found', 'Франчайзи не найден'); end if;
  return v_partner;
end $$;

create function public.manager_purchase_links(p_partner uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform app_private.purchase_link_partner(p_partner);
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', s.counterparty_id, 'name', coalesce(c.name, 'Контрагент МойСклад'),
    'location_id', s.location_id, 'location_name', l.name, 'starts_on', s.starts_on,
    'active', s.sync_enabled, 'fetched_at', snap.fetched_at
  ) order by s.sync_enabled desc, c.name, s.counterparty_id)
  from app_private.purchase_expense_scope s
  left join app_private.purchase_counterparty_catalog c on c.id = s.counterparty_id
  left join app_private.purchase_expense_snapshot snap on snap.counterparty_id = s.counterparty_id
  left join public.location l on l.id = s.location_id
  where s.partner_id = p_partner and s.enabled), '[]'::jsonb);
end $$;

create function public.manager_purchase_link_preview(p_partner uuid, p_reference text, p_starts_on date)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_id uuid := app_private.purchase_counterparty_id(p_reference); v_partner public.partner; v_name text;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  v_partner := app_private.purchase_link_partner(p_partner);
  if v_partner.status <> 'active' or v_partner.currency not in ('RUB','TRY','KZT') then
    perform app_private.fail('validation', 'Для этой карточки пока нельзя подключить закупки');
  end if;
  if v_id is null then perform app_private.fail('validation', 'Вставьте ссылку на карточку контрагента МойСклад'); end if;
  if p_starts_on is null or not isfinite(p_starts_on) or extract(day from p_starts_on) <> 1
     or p_starts_on > app_private.current_month() then
    perform app_private.fail('validation', 'Выберите месяц начала импорта');
  end if;
  select name into v_name from app_private.purchase_counterparty_catalog where id = v_id and not archived;
  if not found then perform app_private.fail('not-found', 'Карточка контрагента отсутствует в последней загрузке МойСклад'); end if;
  if exists (select 1 from app_private.supply_counterparty where counterparty_id = v_id and partner_id <> p_partner) then
    perform app_private.fail('validation', 'Контрагент уже привязан к другому франчайзи');
  end if;
  return jsonb_build_object('id', v_id, 'name', v_name, 'manual_count', (
    select count(*) from app_private.purchase_manual_candidates(p_partner, p_starts_on, app_private.current_month())
  ));
end $$;

create function public.manager_purchase_link_save(p_partner uuid, p_reference text, p_starts_on date,
  p_location uuid, p_manual_checked boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_preview jsonb; v_id uuid;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform pg_advisory_xact_lock(hashtextextended('bron.purchase_expense_store', 0));
  v_preview := public.manager_purchase_link_preview(p_partner, p_reference, p_starts_on);
  v_id := (v_preview->>'id')::uuid;
  if exists (select 1 from app_private.purchase_expense_scope where counterparty_id = v_id and enabled) then
    if exists (select 1 from app_private.purchase_expense_scope where counterparty_id = v_id and partner_id = p_partner
      and sync_enabled and starts_on = p_starts_on and location_id is not distinct from p_location) then return; end if;
    perform app_private.fail('validation', 'Контрагент уже добавлен. Управляйте импортом в списке привязок');
  end if;
  if (v_preview->>'manual_count')::int > 0 and p_manual_checked is not true then
    perform app_private.fail('validation', 'Подтвердите сверку закупок, внесённых вручную');
  end if;
  if p_location is not null and not exists (
    select 1 from public.location l join public.partner p on p.id = l.partner_id and p.currency = l.currency
    where l.id = p_location and l.partner_id = p_partner and not l.is_demo
  ) then perform app_private.fail('validation', 'Выберите точку этого франчайзи'); end if;
  insert into app_private.supply_counterparty(counterparty_id, partner_id, note)
  values(v_id, p_partner, 'Подтверждено менеджером в карточке франчайзи') on conflict (counterparty_id) do nothing;
  perform 1 from app_private.supply_counterparty where counterparty_id = v_id and partner_id = p_partner for update;
  if not found then perform app_private.fail('validation', 'Контрагент уже привязан к другому франчайзи'); end if;
  insert into app_private.purchase_expense_scope(counterparty_id, partner_id, location_id, starts_on, enabled)
  values(v_id, p_partner, p_location, p_starts_on, true);
  perform app_private.audit('supply.purchase_link', 'partner', p_partner, p_partner,
    jsonb_build_object('counterparty_id', v_id, 'starts_on', p_starts_on, 'location_id', p_location));
end $$;

create function public.manager_purchase_link_enable(p_partner uuid, p_counterparty uuid, p_active boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare v_scope app_private.purchase_expense_scope;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform pg_advisory_xact_lock(hashtextextended('bron.purchase_expense_store', 0));
  select * into v_scope from app_private.purchase_expense_scope
    where partner_id = p_partner and counterparty_id = p_counterparty and enabled for update;
  if not found then perform app_private.fail('not-found', 'Привязка закупок не найдена'); end if;
  if p_active is null then perform app_private.fail('validation', 'Выберите состояние импорта'); end if;
  if v_scope.sync_enabled = p_active then return; end if;
  if p_active and not exists (
    select 1 from app_private.purchase_counterparty_catalog where id = p_counterparty and not archived
  ) then perform app_private.fail('not-found', 'Контрагент отсутствует в последней загрузке МойСклад'); end if;
  update app_private.purchase_expense_scope set sync_enabled = p_active where counterparty_id = p_counterparty;
  perform app_private.audit('supply.purchase_link_sync', 'partner', p_partner, p_partner,
    jsonb_build_object('counterparty_id', p_counterparty, 'active', p_active));
end $$;

create function app_private.purchase_link_keep_owner()
returns trigger language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  if new.partner_id is distinct from old.partner_id and exists (
    select 1 from app_private.purchase_expense_scope where counterparty_id = old.counterparty_id
  ) then perform app_private.fail('validation', 'Контрагент используется в учёте закупок франчайзи'); end if;
  return new;
end $$;

create trigger purchase_link_keep_owner before update of partner_id on app_private.supply_counterparty
for each row execute function app_private.purchase_link_keep_owner();

revoke all on function app_private.purchase_counterparty_store(jsonb,timestamptz), app_private.purchase_counterparty_id(text),
  app_private.purchase_manual_candidates(uuid,date,date), app_private.purchase_link_partner(uuid),
  app_private.purchase_link_keep_owner() from public, anon, authenticated, service_role;
revoke all on function public.manager_purchase_links(uuid), public.manager_purchase_link_preview(uuid,text,date),
  public.manager_purchase_link_save(uuid,text,date,uuid,boolean), public.manager_purchase_link_enable(uuid,uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.manager_purchase_links(uuid), public.manager_purchase_link_preview(uuid,text,date),
  public.manager_purchase_link_save(uuid,text,date,uuid,boolean), public.manager_purchase_link_enable(uuid,uuid,boolean) to authenticated;

do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.purchase_counterparty_store(jsonb,timestamptz),
      app_private.purchase_manual_candidates(uuid,date,date) to %I', trusted);
    execute format('grant select,insert,update,delete on app_private.purchase_counterparty_catalog to %I', trusted);
  end loop;
end $acl$;

insert into app_private.client_command(fn) values ('public.manager_purchase_links(uuid)'),
  ('public.manager_purchase_link_preview(uuid,text,date)'), ('public.manager_purchase_link_save(uuid,text,date,uuid,boolean)'),
  ('public.manager_purchase_link_enable(uuid,uuid,boolean)');
