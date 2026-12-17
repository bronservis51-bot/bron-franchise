-- Reading a finance notice is independent for each recipient and reporting month.
create table app_private.month_finance_notice_seen (
  user_id uuid not null references public.app_user(id) on delete cascade,
  partner_id uuid not null references public.partner(id) on delete cascade,
  month date not null check (isfinite(month) and extract(day from month) = 1),
  primary key (user_id, partner_id, month)
);
alter table app_private.month_finance_notice_seen enable row level security;
revoke all on app_private.month_finance_notice_seen from public, anon, authenticated, service_role;

create function app_private.month_finance_notice_partners()
returns table (partner_id uuid, partner_name text, month date)
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select p.id, p.name, (app_private.current_month() - interval '1 month')::date
  from public.partner p
  where not p.is_demo and p.status = 'active'
    and ((app_private.has_perm('org.manage') and app_private.has_perm('revenue.read'))
      or (app_private.has_perm('revenue.read', p.id) and exists (
        select 1 from app_private.active_assignments() a
        where a.role = 'franchisee' and a.scope_type = 'partner' and a.scope_id = p.id
      )))
    and exists (select 1 from public.location l where l.partner_id = p.id
      and coalesce(least(l.opened_on, l.first_opened_on), l.created_at::date) < app_private.current_month());
$$;

create function app_private.month_finance_notice_summary(p_partner uuid, p_month date) returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with period as (
    select (p_month + interval '1 month')::date as until
  ), points as (
    select coalesce(array_agg(id), '{}'::uuid[]) as ids,
      coalesce(sum(jsonb_array_length(gaps.days)), 0) as missing_days
    from public.location l
    cross join lateral (select app_private.location_month(l, p_month)->'missing_days' as days offset 0) gaps
    where l.partner_id = p_partner
  ), snapshot as (
    select app_private.purchase_expense_status(p_partner, null, p_month) as status
  )
  select jsonb_build_object(
    'currency', p.currency,
    'missing_days', points.missing_days,
    'purchase_state', case when snapshot.status is null then 'unlinked'
      when (snapshot.status->>'fetched_at')::timestamptz >= (period.until::timestamp at time zone 'Europe/Moscow') then 'ready'
      else 'pending' end,
    'purchase_minor', case when snapshot.status->>'fetched_at' is not null then coalesce((
      select sum(d.amount_minor) from app_private.purchase_expense_entries(p_partner, p_month, period.until - 1) d
    ), 0)::text end,
    'revenue_minor', finance.data->>'revenue_minor',
    'net_minor', finance.data->>'net_minor'
  )
  from public.partner p cross join points cross join snapshot cross join period
  cross join lateral (select app_private.fin_month(p_partner, points.ids, p_month, true) as data offset 0) finance
  where p.id = p_partner;
$$;

create function app_private.month_finance_notice_feed(p_actor uuid) returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select case when count(*) = 0 then '{}'::jsonb else jsonb_build_object(
    'month_finance_notices', jsonb_agg(app_private.month_finance_notice_summary(p.partner_id, p.month) || jsonb_build_object(
      'partner_id', p.partner_id, 'partner_name', p.partner_name, 'month', p.month, 'unread', seen.user_id is null)
      order by p.partner_name, p.partner_id),
    'month_finance_unread_count', count(*) filter (where seen.user_id is null)
  ) end
  from app_private.month_finance_notice_partners() p
  left join app_private.month_finance_notice_seen seen on seen.user_id = p_actor
    and seen.partner_id = p.partner_id and seen.month = p.month;
$$;

create function public.month_finance_notice_read(p_partner uuid, p_month date)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user();
begin
  if not exists (select 1 from app_private.month_finance_notice_partners() p
    where p.partner_id = p_partner and p.month = p_month) then
    perform app_private.fail('forbidden', 'Уведомление недоступно');
  end if;
  insert into app_private.month_finance_notice_seen (user_id, partner_id, month)
  values (actor, p_partner, p_month) on conflict do nothing;
end $$;

revoke all on function app_private.month_finance_notice_partners(), app_private.month_finance_notice_summary(uuid,date),
  app_private.month_finance_notice_feed(uuid), public.month_finance_notice_read(uuid,date)
  from public, anon, authenticated, service_role;
grant execute on function public.month_finance_notice_read(uuid,date) to authenticated;

create or replace function public.notifications_list() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user(); result jsonb;
begin
  with visible as (
    select n.*, e.at as created_at, e.actor_id
    from app_private.shift_correction_notification n
    join public.audit_event e on e.id = n.audit_event_id
    where n.recipient_id = actor and exists (
      select 1 from app_private.shift_correction_recipients(e.partner_id, n.location_id, e.actor_id, actor)
    )
  ), recent as (
    select * from visible order by (read_at is null) desc, created_at desc, audit_event_id desc limit 100
  )
  select jsonb_build_object(
    'unread_count', (select count(*) from visible where read_at is null),
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'created_at', r.created_at, 'employee_name', u.full_name, 'location_name', l.name,
      'actor_name', correcting_user.full_name,
      'shift_day', r.shift_day, 'currency', r.currency,
      'before_minor', r.before_cash_minor + r.before_card_minor, 'after_minor', r.after_cash_minor + r.after_card_minor,
      'before_cash_minor', r.before_cash_minor, 'before_card_minor', r.before_card_minor,
      'after_cash_minor', r.after_cash_minor, 'after_card_minor', r.after_card_minor, 'read_at', r.read_at
    ) order by (r.read_at is null) desc, r.created_at desc, r.audit_event_id desc), '[]'::jsonb)
  ) into result
  from recent r
  join public.app_user u on u.id = r.employee_id
  join public.location l on l.id = r.location_id
  left join public.app_user correcting_user on correcting_user.id = r.actor_id and r.actor_id <> r.employee_id;
  return result || app_private.month_finance_notice_feed(actor);
end $$;

insert into app_private.client_command(fn) values ('public.month_finance_notice_read(uuid,date)');
