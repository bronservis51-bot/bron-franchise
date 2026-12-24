-- A request is not a location. No sales, plans, shifts or billing until the
-- network manager registers the actual opening. Keep legacy launch cycles intact.
create table app_private.opening_request (
  id uuid primary key,
  partner_id uuid not null references public.partner,
  created_by uuid not null references public.app_user,
  created_at timestamptz not null default now(),
  city text not null,
  place text not null,
  note text not null,
  stage text check (stage in ('contract_signed','location_search','opening_preparation')),
  completed text[] not null default '{}',
  revision integer not null default 0,
  location_id uuid unique references public.location
);
create index opening_partner on app_private.opening_request(partner_id) where location_id is null;
create table app_private.opening_seen (
  request_id uuid references app_private.opening_request,
  user_id uuid references public.app_user,
  primary key(request_id,user_id)
);
alter table app_private.opening_request enable row level security;
alter table app_private.opening_seen enable row level security;
revoke all on app_private.opening_request, app_private.opening_seen from public, anon, authenticated, service_role;

create function public.opening_list(p_partner uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.partner_launch_actor(p_partner);
  return jsonb_build_object('working',app_private.partner_launch_has_working_point(p_partner),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'city',r.city,'place',r.place,
      'note',r.note,'stage',r.stage,'completed_task_ids',r.completed,'revision',r.revision) order by r.created_at,r.id)
    from app_private.opening_request r join public.partner p on p.id=r.partner_id
    where r.partner_id=p_partner and r.location_id is null and p.status='active'),'[]'::jsonb));
end $$;

create function public.opening_submit(p_partner uuid,p_city text,p_place text,p_note text,p_operation uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user(); existing app_private.opening_request;
begin
  if not exists (select 1 from app_private.active_assignments() a where a.role='franchisee'
    and a.scope_type='partner' and a.scope_id=p_partner) then
    perform app_private.fail('forbidden','Нет доступа к открытию точки');
  end if;
  perform 1 from public.partner where id=p_partner and status='active' for update;
  if not found then perform app_private.fail('forbidden','Подготовка недоступна'); end if;
  p_city := btrim(coalesce(p_city,''), E' \t\r\n');
  p_place := trim(coalesce(p_place,''));
  p_note := trim(coalesce(p_note,''));
  if p_operation is null or length(p_city) not between 1 and 80 or length(p_place)>120 or length(p_note)>500 then
    perform app_private.fail('validation','Проверьте город, место и комментарий');
  end if;
  select * into existing from app_private.opening_request where id=p_operation;
  if found then
    if (existing.partner_id,existing.created_by,existing.city,existing.place,existing.note)
      is distinct from (p_partner,actor,p_city,p_place,p_note) then
      perform app_private.fail('version-conflict','Заявка была изменена');
    end if;
    return p_operation;
  end if;
  insert into app_private.opening_request(id,partner_id,created_by,city,place,note)
    values(p_operation,p_partner,actor,p_city,p_place,p_note);
  perform app_private.audit('opening.submit','opening_request',p_operation,p_partner);
  return p_operation;
end $$;

create function app_private.lock_opening(p_partner uuid,p_request uuid,p_revision integer)
returns app_private.opening_request
language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
declare r app_private.opening_request;
begin
  perform 1 from public.partner where id=p_partner and status='active' for update;
  if not found then perform app_private.fail('forbidden','Подготовка недоступна'); end if;
  select * into r from app_private.opening_request where id=p_request and partner_id=p_partner for update;
  if not found then perform app_private.fail('not-found','Заявка не найдена'); end if;
  if r.revision is distinct from p_revision or r.location_id is not null then
    perform app_private.fail('version-conflict','Подготовка изменилась. Сверьте данные и повторите действие');
  end if;
  return r;
end $$;

create function public.opening_stage(p_partner uuid,p_request uuid,p_revision integer,p_stage text) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform app_private.lock_opening(p_partner,p_request,p_revision);
  if p_stage is null or p_stage not in ('contract_signed','location_search','opening_preparation') then
    perform app_private.fail('validation','Выберите этап подготовки');
  end if;
  update app_private.opening_request set stage=p_stage,revision=revision+1 where id=p_request;
  perform app_private.audit('opening.stage','opening_request',p_request,p_partner,jsonb_build_object('stage',p_stage));
end $$;

create function public.opening_task(p_partner uuid,p_request uuid,p_revision integer,p_task text,p_completed boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare r app_private.opening_request;
begin
  perform app_private.partner_launch_actor(p_partner);
  r := app_private.lock_opening(p_partner,p_request,p_revision);
  if r.stage is null or p_completed is null or p_task is null or not (
    p_task='launch_learning'
    or (r.stage in ('contract_signed','location_search') and p_task in ('location_requirements','location_options','location_review'))
    or (r.stage='opening_preparation' and p_task in ('island_brief','island_design','purchase_list'))
  ) then perform app_private.fail('validation','Задача недоступна на этом этапе'); end if;
  update app_private.opening_request set revision=revision+1,
    completed=array_remove(completed,p_task) || case when p_completed then array[p_task] else '{}'::text[] end
    where id=p_request;
  perform app_private.audit('opening.task','opening_request',p_request,p_partner,jsonb_build_object('task',p_task,'completed',p_completed));
end $$;

-- Creation and retirement are atomic even if two managers use the same request.
create function public.opening_register(p_partner uuid,p_request uuid,p_revision integer,
  p_name text,p_city text,p_address text,p_opened_on date) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare point uuid;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  perform app_private.lock_opening(p_partner,p_request,p_revision);
  point := public.location_save_checked(null,p_partner,p_name,p_city,p_address,'active',p_opened_on,null);
  if p_opened_on is null or p_opened_on > app_private.local_today(point) then
    perform app_private.fail('validation','Укажите фактическую дату открытия, не позднее сегодняшнего дня','opened_on');
  end if;
  update app_private.opening_request set location_id=point,revision=revision+1 where id=p_request;
  perform app_private.audit('opening.register','opening_request',p_request,p_partner,jsonb_build_object('location',point));
  return point;
end $$;

create function public.opening_read(p_request uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user();
begin
  perform app_private.require_perm('org.manage');
  insert into app_private.opening_seen(request_id,user_id)
    select id,actor from app_private.opening_request where id=p_request on conflict do nothing;
end $$;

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
  if app_private.has_perm('org.manage') then
    result := result || coalesce((
      select jsonb_build_object('opening_notices',jsonb_agg(jsonb_build_object(
        'id',r.id,'partner_id',p.id,'partner_name',p.name,'city',r.city,'place',r.place,
        'unread',s.user_id is null) order by r.created_at desc))
      from app_private.opening_request r join public.partner p on p.id=r.partner_id
      left join app_private.opening_seen s on s.request_id=r.id and s.user_id=actor
      where r.location_id is null and r.stage is null and p.status='active' having count(*)>0
    ),'{}'::jsonb);
  end if;
  return result || app_private.month_finance_notice_feed(actor);
end $$;

revoke all on function app_private.lock_opening(uuid,uuid,integer),
  public.opening_list(uuid),
  public.opening_submit(uuid,text,text,text,uuid),
  public.opening_stage(uuid,uuid,integer,text),
  public.opening_task(uuid,uuid,integer,text,boolean),
  public.opening_register(uuid,uuid,integer,text,text,text,date),
  public.opening_read(uuid) from public,anon,authenticated,service_role;
grant execute on function public.opening_list(uuid),
  public.opening_submit(uuid,text,text,text,uuid),
  public.opening_stage(uuid,uuid,integer,text),
  public.opening_task(uuid,uuid,integer,text,boolean),
  public.opening_register(uuid,uuid,integer,text,text,text,date),
  public.opening_read(uuid) to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_list(uuid)'),
  ('public.opening_submit(uuid,text,text,text,uuid)'),
  ('public.opening_stage(uuid,uuid,integer,text)'),
  ('public.opening_task(uuid,uuid,integer,text,boolean)'),
  ('public.opening_register(uuid,uuid,integer,text,text,text,date)'),
  ('public.opening_read(uuid)');
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.opening_request,app_private.opening_seen to %I',trusted);
  end loop;
end $acl$;
