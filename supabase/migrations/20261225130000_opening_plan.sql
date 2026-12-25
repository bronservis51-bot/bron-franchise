-- Business pages belong to the manager-only profile, separate from a lead's personal contacts.
alter table public.partner_profile add column social_links text;

create or replace function public.partner_profile_save(p_partner uuid, p_data jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  t text[] := array['owner_name', 'phone2', 'telegram', 'whatsapp', 'contact_notes', 'legal_form', 'legal_name', 'inn', 'ogrn',
                    'legal_address', 'bank_details', 'contract_number', 'territory', 'notes', 'social_links'];
  d text[] := array['contract_date', 'contract_until', 'started_on'];
  k text; v text; sets text[] := '{}';
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  if not exists (select 1 from public.partner where id = p_partner) then perform app_private.fail('not-found', 'Франчайзи не найден'); end if;
  insert into public.partner_profile(partner_id, updated_by) values (p_partner, auth.uid()) on conflict (partner_id) do nothing;
  for k in select jsonb_object_keys(coalesce(p_data, '{}'::jsonb)) loop
    v := nullif(trim(p_data ->> k), '');
    if k = 'social_links' and v is not null and exists (
      select 1 from unnest(string_to_array(v,E'\n')) link
      where link !~* '^https://([a-z0-9-]+[.])+[a-z]{2,63}/[^[:space:][:cntrl:]\\]+$'
    ) then perform app_private.fail('validation','Укажите по одной ссылке https:// на строку',k); end if;
    if k = any(t) then
      if length(v) > 2000 then perform app_private.fail('validation', 'Слишком длинное значение', k); end if;
      sets := sets || format('%I = %L', k, v);
    elsif k = any(d) then
      begin perform v::date; exception when others then perform app_private.fail('validation', 'Неверная дата', k); end;
      sets := sets || format('%I = %L::date', k, v);
    elsif k = 'franchise_fee_minor' then
      if v is not null and (v !~ '^\d+$') then perform app_private.fail('validation', 'Неверная сумма', k); end if;
      sets := sets || format('franchise_fee_minor = %L::bigint', v);
    else
      perform app_private.fail('validation', 'Неизвестное поле карточки', k);
    end if;
  end loop;
  if (p_data ->> 'contract_date') is not null and (p_data ->> 'contract_until') is not null
     and nullif(p_data ->> 'contract_until', '')::date < nullif(p_data ->> 'contract_date', '')::date then
    perform app_private.fail('validation', 'Срок договора раньше даты заключения', 'contract_until');
  end if;
  if array_length(sets, 1) > 0 then
    execute format('update public.partner_profile set %s, updated_by = %L, updated_at = now() where partner_id = %L',
      array_to_string(sets, ', '), auth.uid(), p_partner);
  end if;
  perform app_private.audit('partner.profile', 'partner', p_partner, p_partner, p_data - 'social_links');
end $$;

-- Preserve the first/additional distinction even when a different project opens first.
alter table app_private.opening_request add column additional boolean not null default true;
update app_private.opening_request r set additional=false
where not exists(select 1 from public.location l where l.partner_id=r.partner_id)
  and not exists(select 1 from public.partner p where p.id=r.partner_id and p.preparation_stage is not null)
  and not exists(select 1 from app_private.opening_request o where o.partner_id=r.partner_id and (o.created_at,o.id)<(r.created_at,r.id));

create table app_private.opening_plan (
  partner_id uuid not null references public.partner,
  project text not null,
  proposed date,
  agreed date,
  deadlines jsonb not null default '{}',
  site_brief text,
  fee_paid boolean not null default false,
  revision integer not null default 0,
  primary key(partner_id,project)
);
alter table app_private.opening_plan enable row level security;
revoke all on app_private.opening_plan from public, anon, authenticated, service_role;

create or replace function public.opening_submit(p_partner uuid,p_city text,p_place text,p_note text,p_operation uuid) returns uuid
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
  insert into app_private.opening_request(id,partner_id,created_by,city,place,note,additional)
    values(p_operation,p_partner,actor,p_city,p_place,p_note,
      exists(select 1 from public.location where partner_id=p_partner)
      or exists(select 1 from public.partner where id=p_partner and preparation_stage is not null)
      or exists(select 1 from app_private.opening_request where partner_id=p_partner));
  perform app_private.audit('opening.submit','opening_request',p_operation,p_partner);
  return p_operation;
end $$;

create or replace function public.opening_list(p_partner uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.partner_launch_actor(p_partner);
  return jsonb_build_object('working',app_private.partner_launch_has_working_point(p_partner),
    'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'city',r.city,'place',r.place,
      'note',r.note,'additional',r.additional,'plan',to_jsonb(d)-'partner_id'-'project','stage',r.stage,'completed_task_ids',r.completed,'revision',r.revision) order by r.created_at,r.id)
    from app_private.opening_request r join public.partner p on p.id=r.partner_id
    left join app_private.opening_plan d on d.partner_id=p.id and d.project=r.id::text
    where r.partner_id=p_partner and r.location_id is null and p.status='active'),'[]'::jsonb));
end $$;

create or replace function app_private.partner_launch_view(p_partner uuid, p_stage text) returns jsonb
language sql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
  select case when p_stage is not null then jsonb_build_object(
    'stage', p_stage,
    'completed_task_ids', coalesce((
      select jsonb_agg(t.task order by t.task) from app_private.partner_launch_task t
      where t.partner_id = p.id and t.cycle = p.launch_cycle
    ), '[]'::jsonb)
  ) || coalesce((select jsonb_build_object('plan',to_jsonb(d)-'partner_id'-'project')
    from app_private.opening_plan d where d.partner_id=p.id and d.project='cycle-'||p.launch_cycle),'{}'::jsonb)
  || case when p.launch_cycle > 0 then jsonb_build_object('cycle', p.launch_cycle) else '{}'::jsonb end end
  from public.partner p where p.id = p_partner
$$;

alter table app_private.partner_launch_task drop constraint partner_launch_task_task_check;
alter table app_private.partner_launch_task add constraint partner_launch_task_task_check check (task in (
  'location_requirements','location_options','location_review','island_brief','island_design',
  'purchase_list','launch_learning','island_installed','kit_received','team_ready'
));

create or replace function public.opening_task(p_partner uuid,p_request uuid,p_revision integer,p_task text,p_completed boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare r app_private.opening_request;
begin
  perform app_private.partner_launch_actor(p_partner);
  r := app_private.lock_opening(p_partner,p_request,p_revision);
  if p_completed is null or (p_task in ('location_requirements','location_options','location_review','island_brief','island_design','purchase_list','launch_learning','island_installed','kit_received','team_ready')) is not true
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
  valid_task := p_task in ('location_requirements','location_options','location_review','island_brief','island_design','purchase_list','launch_learning','island_installed','kit_received','team_ready');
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
create function public.opening_plan_change(p_partner uuid,p_request uuid,p_cycle integer,p_revision integer,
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
  elsif not exists(select 1 from app_private.active_assignments() a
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
  elsif p_action in ('propose','location','island','purchase','team') then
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

create function public.manager_opening_actions() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  return coalesce((select jsonb_agg(to_jsonb(a) order by a.proposed nulls first,a.partner_id,a.id) from (
    select r.partner_id,r.id,coalesce(nullif(r.place,''),r.city) as label,d.proposed,r.stage is null as fresh
    from app_private.opening_request r join public.partner p on p.id=r.partner_id
    left join app_private.opening_plan d on d.partner_id=p.id and d.project=r.id::text
    where p.status='active' and r.location_id is null and (r.stage is null or d.proposed is not null)
    union all
    select p.id,null::uuid,'Подготовка точки',d.proposed,false
    from app_private.opening_plan d join public.partner p on p.id=d.partner_id and d.project='cycle-'||p.launch_cycle
    where d.proposed is not null and p.status='active' and not p.launch_archived and p.preparation_stage is not null
      and not app_private.partner_launch_has_working_point(p.id)
  ) a),'[]'::jsonb);
end $$;

revoke all on function public.opening_plan_change(uuid,uuid,integer,integer,text,text),
  public.manager_opening_actions() from public, anon, authenticated, service_role;
grant execute on function public.opening_plan_change(uuid,uuid,integer,integer,text,text),
  public.manager_opening_actions() to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_plan_change(uuid,uuid,integer,integer,text,text)'),('public.manager_opening_actions()');
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.opening_plan to %I',trusted);
  end loop;
end $acl$;
