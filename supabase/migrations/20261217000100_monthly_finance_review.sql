-- Each reviewer acknowledges a particular set of monthly figures.
create table app_private.month_review (
  reviewer_id uuid not null references public.app_user(id) on delete cascade,
  partner_id uuid not null references public.partner(id) on delete cascade,
  month date not null check (isfinite(month) and extract(day from month) = 1),
  seen_fingerprint text not null,
  reviewed_fingerprint text,
  reviewed_at timestamptz,
  primary key (reviewer_id, partner_id, month)
);
alter table app_private.month_review enable row level security;
revoke all on app_private.month_review from public, anon, authenticated, service_role;

create function app_private.can_review_partner_month(p_partner uuid) returns boolean
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select (app_private.has_perm('org.manage') and app_private.has_perm('revenue.read'))
    or (app_private.has_perm('revenue.read', p_partner) and exists (
      select 1 from app_private.active_assignments() a
      where a.role = 'franchisee' and a.scope_type = 'partner' and a.scope_id = p_partner
    ));
$$;

create function app_private.month_review_summary(p_partner uuid, p_month date) returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with period as (
    select (p_month + interval '1 month')::date as until
  ), points as (
    select coalesce(array_agg(id), '{}'::uuid[]) as ids,
      coalesce(sum(jsonb_array_length(gaps.days)), 0) as missing_days,
      coalesce(jsonb_object_agg(l.id, gaps.days) filter (where gaps.days <> '[]'::jsonb), '{}'::jsonb) as missing_dates
    from public.location l
    cross join lateral (select app_private.location_month(l, p_month)->'missing_days' as days offset 0) gaps
    where l.partner_id = p_partner
  ), snapshot as (
    select app_private.purchase_expense_status(p_partner, null, p_month) as status
  ), figures as (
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
    ) as data, points.missing_dates, finance.data as finance
    from public.partner p cross join points cross join snapshot cross join period
    cross join lateral (select app_private.fin_month(p_partner, points.ids, p_month, true) as data offset 0) finance
    where p.id = p_partner
  )
  select data || jsonb_build_object('fingerprint', md5(jsonb_build_array(
    data, missing_dates, finance->'cash_minor', finance->'card_minor', finance->'payroll_minor',
    finance->'royalty_minor', finance->'expenses_minor', finance->'return_minor'
  )::text))
  from figures;
$$;

create function app_private.month_review_feed(p_actor uuid) returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  with period as (
    select (app_private.current_month() - interval '1 month')::date as month
  ), candidates as (
    select p.id as partner_id, p.name, period.month
    from public.partner p cross join period
    where not p.is_demo and p.status = 'active'
      and app_private.can_review_partner_month(p.id)
      and exists (select 1 from public.location l where l.partner_id = p.id
        and coalesce(least(l.opened_on, l.first_opened_on), l.created_at::date) < app_private.current_month())
    union all
    select p.id, p.name, state.month
    from app_private.month_review state
    join public.partner p on p.id = state.partner_id cross join period
    where state.reviewer_id = p_actor and state.month < period.month and state.reviewed_fingerprint is not null
      and not p.is_demo and p.status = 'active' and app_private.can_review_partner_month(p.id)
  ), notices as (
    select candidates.*, summary.data,
      state.seen_fingerprint is distinct from (summary.data->>'fingerprint') as unread,
      coalesce(state.reviewed_fingerprint = (summary.data->>'fingerprint'), false) as confirmed,
      state.reviewed_fingerprint is not null and state.reviewed_fingerprint <> (summary.data->>'fingerprint') as changed
    from candidates
    left join app_private.month_review state on state.reviewer_id = p_actor
      and state.partner_id = candidates.partner_id and state.month = candidates.month
    cross join lateral (select app_private.month_review_summary(candidates.partner_id, candidates.month) as data offset 0) summary
  )
  select case when count(*) = 0 then '{}'::jsonb else jsonb_build_object(
    'month_reviews', jsonb_agg(data || jsonb_build_object('partner_id', partner_id, 'partner_name', name,
      'month', notices.month, 'unread', unread, 'confirmed', confirmed, 'changed', changed)
      order by changed desc, notices.month desc, name, partner_id),
    'month_review_unread_count', count(*) filter (where unread)
  ) end
  from notices cross join period where notices.month = period.month or changed;
$$;

create function public.month_review_update(p_partner uuid, p_month date, p_fingerprint text, p_confirm boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  actor uuid := app_private.require_user();
  latest date := (app_private.current_month() - interval '1 month')::date;
  actual text;
begin
  if not app_private.can_review_partner_month(p_partner) or not exists (
    select 1 from public.partner p where p.id = p_partner and not p.is_demo and p.status = 'active'
  ) then perform app_private.fail('forbidden', 'Сверка недоступна'); end if;
  if p_month is null or not isfinite(p_month) or extract(day from p_month) <> 1 or p_month > latest
    or (p_month < latest and not exists (
      select 1 from app_private.month_review r where r.reviewer_id = actor and r.partner_id = p_partner
        and r.month = p_month and r.reviewed_fingerprint is not null
    )) then perform app_private.fail('validation', 'Месяц недоступен для сверки'); end if;
  actual := app_private.month_review_summary(p_partner, p_month)->>'fingerprint';
  if p_fingerprint is distinct from actual then
    perform app_private.fail('version-conflict', 'Итоги месяца изменились. Откройте свежую сверку');
  end if;
  insert into app_private.month_review as r (reviewer_id, partner_id, month, seen_fingerprint, reviewed_fingerprint, reviewed_at)
  values (actor, p_partner, p_month, actual, case when p_confirm then actual end, case when p_confirm then now() end)
  on conflict (reviewer_id, partner_id, month) do update set seen_fingerprint = excluded.seen_fingerprint,
    reviewed_fingerprint = coalesce(excluded.reviewed_fingerprint, r.reviewed_fingerprint),
    reviewed_at = case when excluded.reviewed_fingerprint is distinct from r.reviewed_fingerprint
      then coalesce(excluded.reviewed_at, r.reviewed_at) else r.reviewed_at end;
end $$;

revoke all on function app_private.can_review_partner_month(uuid), app_private.month_review_summary(uuid,date),
  app_private.month_review_feed(uuid), public.month_review_update(uuid,date,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.month_review_update(uuid,date,text,boolean) to authenticated;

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
  return result || app_private.month_review_feed(actor);
end $$;

insert into app_private.client_command(fn) values ('public.month_review_update(uuid,date,text,boolean)');
