-- 2.6.5. Stable IDs keep completed tasks and deadlines independent of the order and titles.
create table app_private.opening_outline (
  scope text primary key,
  revision uuid not null default gen_random_uuid(),
  steps jsonb
);
alter table app_private.opening_outline enable row level security;
revoke all on app_private.opening_outline from public,anon,authenticated,service_role;

-- No row for an existing launch means the original version (v1), never the latest default.
create function app_private.snapshot_opening_outline() returns trigger
language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
declare scope_key text;
begin
  if tg_table_name='partner' then
    if new.preparation_stage is null or new.launch_archived then return new; end if;
    if tg_op='UPDATE' and old.launch_cycle=new.launch_cycle and old.preparation_stage is not null then return new; end if;
    scope_key := new.id::text||'/cycle-'||new.launch_cycle;
  else
    scope_key := new.partner_id::text||'/'||new.id::text;
  end if;
  insert into app_private.opening_outline(scope,steps)
    values(scope_key,(select steps from app_private.opening_outline where scope='shared'))
    on conflict(scope) do nothing;
  return new;
end $$;
revoke all on function app_private.snapshot_opening_outline() from public,anon,authenticated,service_role;
insert into app_private.opening_outline(scope,steps)
  select partner_id::text||'/'||id::text,null::jsonb from app_private.opening_request where location_id is null
  union all select id::text||'/cycle-'||launch_cycle,null::jsonb from public.partner
    where preparation_stage is not null and not launch_archived;
create trigger snapshot_request_outline after insert on app_private.opening_request
  for each row execute function app_private.snapshot_opening_outline();
create trigger snapshot_cycle_outline after insert or update on public.partner
  for each row execute function app_private.snapshot_opening_outline();

create function app_private.outline_for(p_partner uuid,p_project text)
returns jsonb language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select jsonb_build_object('steps',o.steps,'revision',coalesce(o.revision::text,'0'))
  from (select 1) base left join app_private.opening_outline o
    on o.scope=case when p_project is null then 'shared' else p_partner::text||'/'||p_project end
$$;

create function public.opening_outline(p_partner uuid,p_request uuid,p_cycle integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare project_key text;
begin
  perform app_private.require_user();
  if p_partner is null then
    perform app_private.require_perm('org.manage');
  elsif p_request is null and p_cycle is null then
    -- Read-only path before the manager assigns the first stage.
    perform app_private.partner_launch_actor(p_partner);
  else
    project_key := app_private.opening_product_project(p_partner,p_request,p_cycle);
  end if;
  return app_private.outline_for(p_partner,project_key);
end $$;

create function app_private.check_outline(p_steps jsonb) returns void
language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
declare s jsonb; task jsonb; content jsonb; url jsonb;
  ids text[] := '{}'; tasks text[] := '{}';
  uid constant text := '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$';
begin
  if jsonb_typeof(p_steps) is distinct from 'array' or length(p_steps::text)>500000 then
    perform app_private.fail('validation','Проверьте размер плана');
  end if;
  if (p_steps->0->>'id') is distinct from 'start' or (p_steps->-1->>'id') is distinct from 'finish' then
    perform app_private.fail('validation','Сохраните первый и последний этапы');
  end if;
  for s in select value from jsonb_array_elements(p_steps) loop
    if (jsonb_typeof(s->'id')='string' and (s->>'id' in ('start','location','island','purchase','team','finish')
        or s->>'id' ~ uid) and jsonb_typeof(s->'tasks')='array' and jsonb_typeof(s->'links')='array'
        and (not (s ? 'hidden') or jsonb_typeof(s->'hidden')='boolean')) is not true
        or s->>'id'=any(ids) or (s->>'id' in ('start','finish') and s->>'hidden'='true') then
      perform app_private.fail('validation','Проверьте этапы плана');
    end if;
    ids := array_append(ids,s->>'id');
    foreach content in array case when s->>'id'='start' then array[s,s->'additional',s->'repeat'] else array[s] end loop
      if (jsonb_typeof(content->'title')='string' and length(btrim(content->>'title')) between 1 and 150
        and jsonb_typeof(content->'text')='string' and length(content->>'text')<=4000
        and jsonb_typeof(content->'slug')='string' and length(content->>'slug')<=200) is not true then
        perform app_private.fail('validation','Проверьте название, описание и раздел знаний');
      end if;
    end loop;
    for url in select value from jsonb_array_elements(s->'links') loop
      if jsonb_typeof(url)<>'string' or length(url#>>'{}')>2048 or
         url#>>'{}' !~* '^https://([a-z0-9-]+[.])+[a-z]{2,63}(/[^[:space:][:cntrl:]\\]*)?$'
         or url#>>'{}' ~* '^https://([a-z0-9-]+[.])*moysklad[.]ru(/|$)'
         or exists(select 1 from public.partner where order_url=url#>>'{}') then
        perform app_private.fail('validation','Укажите публичные HTTPS-ссылки на материалы');
      end if;
    end loop;
    for task in select value from jsonb_array_elements(s->'tasks') loop
      if (jsonb_typeof(task->'id')='string' and (task->>'id' in ('location_requirements','location_options',
          'location_review','island_brief','island_design','launch_learning','island_installed','team_ready') or task->>'id' ~ uid)
          and jsonb_typeof(task->'title')='string' and length(btrim(task->>'title')) between 1 and 500
          and (not (task ? 'hidden') or jsonb_typeof(task->'hidden')='boolean')) is not true or task->>'id'=any(tasks) then
        perform app_private.fail('validation','Проверьте названия и уникальность задач');
      end if;
      tasks := array_append(tasks,task->>'id');
    end loop;
  end loop;
end $$;

create function public.opening_outline_save(p_partner uuid,p_request uuid,p_cycle integer,p_revision text,p_steps jsonb)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare project_key text; scope_key text := 'shared';
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  if p_partner is null then
    if p_request is not null or p_cycle is not null or p_steps is null then
      perform app_private.fail('validation','Проверьте общий план');
    end if;
  else
    perform 1 from public.partner where id=p_partner for update;
    project_key := app_private.opening_product_project(p_partner,p_request,p_cycle);
    scope_key := p_partner::text||'/'||project_key;
  end if;
  perform app_private.check_outline(p_steps);
  -- Two editors may both be saving the first revision.
  lock table app_private.opening_outline in share row exclusive mode;
  if p_revision is distinct from (app_private.outline_for(p_partner,project_key)->>'revision') then
    perform app_private.fail('version-conflict','План изменился. Откройте редактор заново.');
  end if;
  insert into app_private.opening_outline(scope,steps) values(scope_key,p_steps)
    on conflict(scope) do update set steps=excluded.steps,revision=excluded.revision;
  perform app_private.audit('opening.outline','opening_outline',p_partner,p_partner,
    jsonb_build_object('project',project_key,'count',jsonb_array_length(p_steps)));
end $$;

create function app_private.outline_has(p_partner uuid,p_project text,p_id text,p_task boolean)
returns boolean language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare steps jsonb := app_private.outline_for(p_partner,p_project)->'steps';
begin
  if steps='null'::jsonb then
    if p_task then
      return p_id in ('location_requirements','location_options','location_review','island_brief','island_design',
        'purchase_list','launch_learning','island_installed','kit_received','team_ready');
    end if;
    return p_id in ('location','island','purchase','team');
  end if;
  return exists(select 1 from jsonb_array_elements(steps) s where s->>'hidden' is distinct from 'true'
    and case when p_task then exists(select 1 from jsonb_array_elements(s->'tasks') t
        where t->>'id'=p_id and t->>'hidden' is distinct from 'true')
      else s->>'id'=p_id and p_id not in ('start','finish') end);
end $$;

alter table app_private.partner_launch_task drop constraint partner_launch_task_task_check;
alter table app_private.partner_launch_task add constraint partner_launch_task_task_check check (
  task in ('location_requirements','location_options','location_review','island_brief','island_design',
    'purchase_list','launch_learning','island_installed','kit_received','team_ready')
  or task ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
);

create or replace function public.opening_task(p_partner uuid,p_request uuid,p_revision integer,p_task text,p_completed boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare r app_private.opening_request;
begin
  perform app_private.partner_launch_actor(p_partner);
  r := app_private.lock_opening(p_partner,p_request,p_revision);
  if p_completed is null or app_private.outline_has(p_partner,p_request::text,p_task,true) is not true
  then perform app_private.fail('validation','Неизвестная задача'); end if;
  update app_private.opening_request set revision=revision+1,
    completed=array_remove(completed,p_task) || case when p_completed then array[p_task] else '{}'::text[] end
    where id=p_request;
  perform app_private.audit('opening.task','opening_request',p_request,p_partner,jsonb_build_object('task',p_task,'completed',p_completed));
end $$;

create or replace function public.partner_launch_task_set_checked(p_partner uuid, p_task text, p_completed boolean, p_cycle integer) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  actor uuid := app_private.partner_launch_actor(p_partner);
  p public.partner;
  valid_task boolean;
begin
  select * into p from public.partner where id = p_partner for update;
  if not found then perform app_private.fail('not-found', 'Проект франчайзи не найден'); end if;
  if p.status <> 'active' or p.launch_archived or p.preparation_stage is null
    or app_private.partner_launch_has_working_point(p_partner) then
    perform app_private.fail('validation', 'Подготовка к открытию недоступна для этого франчайзи');
  end if;
  if p_cycle is distinct from p.launch_cycle then
    perform app_private.fail('version-conflict', 'Чек-лист открытия обновился. Сверьте задачи и повторите действие');
  end if;
  valid_task := app_private.outline_has(p_partner,'cycle-'||p_cycle,p_task,true);
  if valid_task is not true or p_completed is null then
    perform app_private.fail('validation', 'Задача недоступна на текущем этапе подготовки', 'task');
  end if;

  if p_completed then
    insert into app_private.partner_launch_task(partner_id, cycle, task, completed_by) values (p_partner, p.launch_cycle, p_task, actor)
    on conflict (partner_id, cycle, task) do nothing;
  else
    delete from app_private.partner_launch_task where partner_id = p_partner and cycle = p.launch_cycle and task = p_task;
  end if;
  if found then
    perform app_private.audit('partner.launch_task', 'partner', p_partner, p_partner,
      jsonb_build_object('task', p_task, 'completed', p_completed, 'stage', p.preparation_stage, 'cycle', p.launch_cycle));
  end if;
  return app_private.partner_launch_view(p_partner, p.preparation_stage);
end $$;

-- A plan never creates a location or posts a payment. Only the manager records confirmation.
create or replace function public.opening_plan_change(p_partner uuid,p_request uuid,p_cycle integer,p_revision integer,
  p_action text,p_value text) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  actor uuid := app_private.partner_launch_actor(p_partner);
  p public.partner;
  r app_private.opening_request;
  d app_private.opening_plan;
  project_key text;
  day date;
begin
  select * into p from public.partner where id=p_partner and status='active' for update;
  if not found then perform app_private.fail('not-found','Подготовка недоступна'); end if;
  if p_request is not null then
    select * into r from app_private.opening_request where id=p_request and partner_id=p_partner and location_id is null;
    if not found then perform app_private.fail('not-found','Заявка недоступна'); end if;
    project_key := p_request::text;
  else
    if p_cycle is distinct from p.launch_cycle or p.launch_archived or p.preparation_stage is null
       or app_private.partner_launch_has_working_point(p_partner) then
      perform app_private.fail('version-conflict','Подготовка изменилась');
    end if;
    project_key := 'cycle-'||p.launch_cycle;
  end if;
  if p_action in ('agree','fee','brief') then
    perform app_private.require_perm('org.manage');
  elsif (p_action='propose' or not app_private.has_perm('org.manage')) and not exists(select 1 from app_private.active_assignments() a
      where a.role='franchisee' and a.scope_type='partner' and a.scope_id=p_partner) then
    perform app_private.fail('forbidden','Дату предлагает франчайзи');
  end if;
  insert into app_private.opening_plan(partner_id,project) values(p_partner,project_key) on conflict do nothing;
  select * into d from app_private.opening_plan where partner_id=p_partner and project=project_key for update;
  if d.revision is distinct from p_revision then perform app_private.fail('version-conflict','План изменился. Сверьте даты.'); end if;
  if p_action='agree' then
    if d.proposed is null or p_value is distinct from to_char(d.proposed,'YYYY-MM-DD') then
      perform app_private.fail('version-conflict','Проверьте предложенную дату');
    end if;
    d.agreed := d.proposed;
    d.proposed := null;
  elsif p_action='brief' then
    if length(p_value)>600 then perform app_private.fail('validation','Сократите требования к месту'); end if;
    d.site_brief := nullif(btrim(p_value),'');
  elsif p_action='fee' then
    if r.additional is not true or p_value is null or p_value not in ('true','false') then
      perform app_private.fail('validation','Проверьте заявку');
    end if;
    d.fee_paid := p_value::boolean;
  elsif p_action='propose' or app_private.outline_has(p_partner,project_key,p_action,false) then
    if coalesce(p_value,'')<>'' then
      if p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then perform app_private.fail('validation','Проверьте дату'); end if;
      begin day := p_value::date;
      exception when datetime_field_overflow or invalid_datetime_format then perform app_private.fail('validation','Проверьте дату'); end;
    end if;
    if p_action='propose' then
      d.proposed := nullif(day,d.agreed);
    elsif day is null then
      d.deadlines := d.deadlines - p_action;
    else
      d.deadlines := d.deadlines || jsonb_build_object(p_action,day);
    end if;
  else
    perform app_private.fail('validation','Неизвестное действие');
  end if;
  update app_private.opening_plan set agreed=d.agreed,proposed=d.proposed,deadlines=d.deadlines,
    fee_paid=d.fee_paid,site_brief=d.site_brief,revision=revision+1 where partner_id=p_partner and project=project_key;
  perform app_private.audit('opening.plan','partner',p_partner,p_partner,
    jsonb_build_object('project',project_key,'action',p_action,'value',case when p_action <> 'brief' then p_value end));
end $$;

revoke all on function app_private.outline_for(uuid,text),app_private.check_outline(jsonb),
  app_private.outline_has(uuid,text,text,boolean),public.opening_outline(uuid,uuid,integer),
  public.opening_outline_save(uuid,uuid,integer,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.opening_outline(uuid,uuid,integer),
  public.opening_outline_save(uuid,uuid,integer,text,jsonb) to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_outline(uuid,uuid,integer)'),('public.opening_outline_save(uuid,uuid,integer,text,jsonb)');
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select,insert on app_private.opening_outline to %I',trusted);
    execute format('grant execute on function app_private.outline_for(uuid,text),
      app_private.outline_has(uuid,text,text,boolean) to %I',trusted);
  end loop;
end $acl$;
