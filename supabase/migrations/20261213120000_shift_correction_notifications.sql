-- An employee can correct a closed shift only while assigned to its point.
-- The outer command still replays a previous receipt before calling this function.
create or replace function app_private.employee_shift_close(p_shift uuid, p_cash bigint, p_card bigint, p_comment text, p_expected_revision bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public,app_private,pg_temp as $$
declare v_user uuid:=app_private.require_user(); w public.work_shift; previous public.work_shift; l public.location; v_month date;
begin
 perform app_private.my_staff();
 select * into w from public.work_shift where id=p_shift and employee_id=v_user;
 if not found then perform app_private.fail('not-found','Смена не найдена');end if;
 perform app_private.revenue_day_lock(w.location_id,w.day);
 select * into w from public.work_shift where id=p_shift and employee_id=v_user for update;
 if not found then perform app_private.fail('not-found','Смена не найдена');end if;
 if w.status='closed' and not (w.location_id = any((app_private.my_staff()).location_ids)) then
  perform app_private.fail('forbidden','Эта точка вам больше не назначена. За исправлением обратитесь к руководителю');
 end if;
 if p_expected_revision is not null and w.revision <> p_expected_revision then
  perform app_private.fail('version-conflict','Смена уже изменена. Откройте её заново и сверьте суммы');
 end if;
 -- Preserve a real open shift even when the point's opening date was subsequently changed.
 if not isfinite(w.day) or w.day > app_private.local_today(w.location_id) then
  perform app_private.fail('validation','Нельзя сдать смену за будущий день','day');
 end if;
 if w.status='closed' and (w.closed_at is null or clock_timestamp()>=w.closed_at+interval '5 minutes') then
  perform app_private.fail('period-locked','Пять минут после сдачи выручки истекли. Исправление доступно руководителю');
 end if;
 if w.status='closed' and p_expected_revision is null then
  perform app_private.fail('version-conflict','Смена уже закрыта. Обновите приложение и сверьте суммы перед исправлением');
 end if;
 if p_cash is null or p_card is null then perform app_private.fail('validation','Укажите обе суммы; если продаж не было — 0');end if;
 if p_cash<0 or p_card<0 then perform app_private.fail('validation','Сумма не может быть отрицательной','cash');end if;
 if p_cash::numeric+p_card::numeric>100000000000 then perform app_private.fail('validation','Слишком большая сумма','cash');end if;
 previous:=w;
 select * into l from public.location where id=w.location_id;
 w:=app_private.shift_store(l,v_user,w.day,p_cash,p_card,p_comment);
 if previous.status='closed' then
  perform app_private.audit('shift.correct','work_shift',w.id,l.partner_id,jsonb_build_object(
   'before',jsonb_build_object('cash',previous.cash_minor,'card',previous.card_minor,'earned',previous.earned_minor,'comment',previous.comment,'revision',previous.revision),
   'after',jsonb_build_object('cash',w.cash_minor,'card',w.card_minor,'earned',w.earned_minor,'comment',w.comment,'revision',w.revision),
   'first_closed_at',w.closed_at));
 else
  perform app_private.audit('shift.close','work_shift',w.id,l.partner_id,jsonb_build_object('cash',w.cash_minor,'card',w.card_minor,'earned',w.earned_minor));
 end if;
 v_month:=date_trunc('month',w.day)::date;
 return jsonb_build_object('shift',to_jsonb(w),'currency',l.currency,
  'month_earned_minor',(select coalesce(sum(earned_minor),0) from public.work_shift where employee_id=v_user and status='closed' and day>=v_month and day<v_month+interval '1 month'),
  'month_shifts',(select count(*) filter (where counts_as_exit) from public.work_shift where employee_id=v_user and status='closed' and day>=v_month and day<v_month+interval '1 month'));
end $$;

create table app_private.shift_correction_notification (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.app_user(id) on delete cascade,
  audit_event_id bigint not null references public.audit_event(id) on delete cascade,
  employee_id uuid not null references public.app_user(id) on delete cascade,
  location_id uuid not null references public.location(id),
  shift_day date not null,
  currency text not null,
  before_cash_minor bigint not null,
  before_card_minor bigint not null,
  after_cash_minor bigint not null,
  after_card_minor bigint not null,
  read_at timestamptz,
  unique (recipient_id, audit_event_id)
);
alter table app_private.shift_correction_notification enable row level security;
revoke all on app_private.shift_correction_notification from public, anon, authenticated, service_role;

-- Both delivery and reading use the recipient's current partner role and scope.
create function app_private.shift_correction_recipients(
  p_partner uuid, p_location uuid, p_actor uuid, p_recipient uuid default null
) returns setof uuid
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select distinct a.user_id
  from public.role_assignment a
  join public.app_user u on u.id = a.user_id and u.status = 'active'
  where a.scope_type = 'partner' and a.scope_id = p_partner and a.revoked_at is null
    and a.user_id <> p_actor
    and (p_recipient is null or a.user_id = p_recipient)
    and (a.role = 'franchisee' or (
      a.role = 'franchisee_manager' and exists (
        select 1 from public.staff_member s
        where s.user_id = a.user_id and s.partner_id = p_partner and s.active
          and p_location = any(s.location_ids)
      )
    ))
$$;

create function app_private.notify_shift_correction() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  self_correction boolean := new.action = 'shift.correct';
  cash_key text := case when self_correction then 'cash' else 'cash_minor' end;
  card_key text := case when self_correction then 'card' else 'card_minor' end;
  before_cash bigint := (new.diff->'before'->>cash_key)::bigint;
  before_card bigint := (new.diff->'before'->>card_key)::bigint;
  after_cash bigint := (new.diff->'after'->>cash_key)::bigint;
  after_card bigint := (new.diff->'after'->>card_key)::bigint;
begin
  if new.actor_id is null or new.actor_id is distinct from auth.uid()
    or before_cash is null or before_card is null or after_cash is null or after_card is null
    or (before_cash, before_card) is not distinct from (after_cash, after_card) then
    return new;
  end if;

  insert into app_private.shift_correction_notification(recipient_id, audit_event_id, employee_id, location_id, shift_day, currency,
    before_cash_minor, before_card_minor, after_cash_minor, after_card_minor)
  select recipient.user_id, new.id, w.employee_id, w.location_id, w.day, l.currency,
    before_cash, before_card, after_cash, after_card
  from public.work_shift w
  join public.location l on l.id = w.location_id and l.partner_id = w.partner_id
  cross join lateral app_private.shift_correction_recipients(w.partner_id, w.location_id, new.actor_id) recipient(user_id)
  where w.id = new.entity_id and w.partner_id = new.partner_id and w.status = 'closed'
    and case when self_correction then w.employee_id = new.actor_id and app_private.has_perm('shift.work', w.partner_id)
      and exists (select 1 from public.staff_member s where s.user_id = w.employee_id and s.partner_id = w.partner_id and s.active)
      else exists (
        select 1 from app_private.active_assignments() a
        join public.staff_member s on s.user_id = a.user_id and s.partner_id = a.scope_id and s.active
        where a.role = 'franchisee_manager' and a.scope_type = 'partner' and a.scope_id = w.partner_id
          and w.location_id = any(s.location_ids)
      )
    end
  on conflict (recipient_id, audit_event_id) do nothing;
  return new;
end $$;

-- The existing shift RPC writes this event in the correction transaction and
-- skips it when replaying a stored receipt.
create trigger notify_shift_correction after insert on public.audit_event
  for each row when (new.entity_type = 'work_shift' and new.action in ('shift.correct', 'shift.supervisor_correct'))
  execute function app_private.notify_shift_correction();

create function public.notifications_list() returns jsonb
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
  return result;
end $$;

create function public.notifications_read(p_ids uuid[]) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user();
begin
  update app_private.shift_correction_notification n set read_at = now()
  from public.audit_event e
  where n.audit_event_id = e.id and n.id = any(p_ids) and n.recipient_id = actor and n.read_at is null
    and exists (
      select 1 from app_private.shift_correction_recipients(e.partner_id, n.location_id, e.actor_id, actor)
    );
end $$;

revoke all on function app_private.shift_correction_recipients(uuid,uuid,uuid,uuid), app_private.notify_shift_correction(),
  public.notifications_list(), public.notifications_read(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.notifications_list(), public.notifications_read(uuid[]) to authenticated;
insert into app_private.client_command(fn) values ('public.notifications_list()'), ('public.notifications_read(uuid[])');
