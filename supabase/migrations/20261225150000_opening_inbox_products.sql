-- The applications screen and the partner card refer to the same request.
create function public.manager_opening_requests() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',r.id,'partner_id',p.id,'partner_name',p.name,'city',r.city,'place',r.place,
    'created_at',r.created_at,'stage',r.stage,'location_id',r.location_id,
    'proposed',d.proposed,'agreed',d.agreed
  ) order by (r.location_id is null) desc,(r.stage is null) desc,r.created_at desc,r.id)
    from app_private.opening_request r join public.partner p on p.id=r.partner_id
    left join app_private.opening_plan d on d.partner_id=p.id and d.project=r.id::text
    where p.status='active'),'[]'::jsonb);
end $$;

-- Only public product pages belong here. Personal order links stay in order_link().
create table app_private.opening_product (
  id uuid primary key,
  name text not null,
  quantity text not null,
  links text[] not null,
  archived boolean not null default false,
  revision integer not null default 1
);
create table app_private.opening_product_state (
  partner_id uuid not null references public.partner,
  project text not null,
  product_id uuid not null references app_private.opening_product,
  state text not null check (state in ('needed','ordered','ready')),
  revision integer not null default 1,
  primary key(partner_id,project,product_id)
);
alter table app_private.opening_product enable row level security;
alter table app_private.opening_product_state enable row level security;
revoke all on app_private.opening_product,app_private.opening_product_state from public,anon,authenticated,service_role;

create function app_private.opening_product_project(p_partner uuid,p_request uuid,p_cycle integer)
returns text language plpgsql stable set search_path = pg_catalog, public, app_private, pg_temp as $$
declare p public.partner;
begin
  perform app_private.partner_launch_actor(p_partner);
  select * into p from public.partner where id=p_partner and status='active';
  if not found then perform app_private.fail('not-found','Подготовка недоступна'); end if;
  if p_request is not null then
    if not exists(select 1 from app_private.opening_request where id=p_request
        and partner_id=p_partner and location_id is null) then
      perform app_private.fail('not-found','Заявка недоступна');
    end if;
    return p_request::text;
  end if;
  if p_cycle is distinct from p.launch_cycle or p.launch_archived or p.preparation_stage is null
      or app_private.partner_launch_has_working_point(p_partner) then
    perform app_private.fail('version-conflict','Подготовка изменилась');
  end if;
  return 'cycle-'||p_cycle;
end $$;

create function public.opening_products(p_partner uuid,p_request uuid,p_cycle integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare project_key text;
begin
  perform app_private.require_user();
  if p_partner is null then
    perform app_private.require_perm('org.manage');
  else
    project_key := app_private.opening_product_project(p_partner,p_request,p_cycle);
  end if;
  return coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object(
    'state',coalesce(s.state,'needed'),'state_revision',coalesce(s.revision,0)
  ) order by i.archived,lower(i.name),i.id)
    from app_private.opening_product i left join app_private.opening_product_state s
      on s.partner_id=p_partner and s.project=project_key and s.product_id=i.id
    where p_partner is null or not i.archived),'[]'::jsonb);
end $$;

create function public.opening_product_save(p_id uuid,p_revision integer,p_name text,p_quantity text,p_links text[],p_archived boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  p_name := trim(coalesce(p_name,''));
  p_quantity := trim(coalesce(p_quantity,''));
  if p_id is null or p_archived is null or length(p_name) not between 1 and 150 or length(p_quantity)>60
     or coalesce(cardinality(p_links),0) not between 1 and 10 or array_ndims(p_links)<>1 or exists (
       select 1 from unnest(p_links) url where url is null or length(url)>2048
         or url !~* '^https://([a-z0-9-]+[.])+[a-z]{2,63}/[^[:space:][:cntrl:]\\]+$'
         or exists (select 1 from public.partner where order_url=url)
         or url ~* '^https://([a-z0-9-]+[.])*moysklad[.]ru/'
     ) then
    perform app_private.fail('validation','Проверьте название, количество и публичные ссылки на товары');
  end if;
  if p_revision=0 then
    insert into app_private.opening_product(id,name,quantity,links,archived)
      values(p_id,p_name,p_quantity,p_links,p_archived) on conflict do nothing;
  else
    update app_private.opening_product set name=p_name,quantity=p_quantity,links=p_links,
      archived=p_archived,revision=revision+1 where id=p_id and revision=p_revision;
  end if;
  if not found then perform app_private.fail('version-conflict','Список изменился. Откройте товар заново.'); end if;
  perform app_private.audit('opening.product','opening_product',p_id,null,
    jsonb_build_object('revision',p_revision+1,'archived',p_archived));
end $$;

create function public.opening_product_mark(p_partner uuid,p_request uuid,p_cycle integer,
  p_product uuid,p_revision integer,p_state text)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare project_key text;
begin
  perform app_private.require_user();
  if not exists (select 1 from app_private.active_assignments() a
      where a.role='franchisee' and a.scope_type='partner' and a.scope_id=p_partner) then
    perform app_private.fail('forbidden','Нет доступа к закупке');
  end if;
  perform 1 from public.partner where id=p_partner for update;
  project_key := app_private.opening_product_project(p_partner,p_request,p_cycle);
  perform 1 from app_private.opening_product where id=p_product and not archived for share;
  if not found then perform app_private.fail('not-found','Товар недоступен'); end if;
  if p_state is null or p_state not in ('needed','ordered','ready') then
    perform app_private.fail('validation','Проверьте статус товара');
  end if;
  if p_revision=0 then
    insert into app_private.opening_product_state(partner_id,project,product_id,state)
      values(p_partner,project_key,p_product,p_state) on conflict do nothing;
  else
    update app_private.opening_product_state set state=p_state,revision=revision+1
      where partner_id=p_partner and project=project_key and product_id=p_product and revision=p_revision;
  end if;
  if not found then perform app_private.fail('version-conflict','Отметки изменились. Сверьте список.'); end if;
  perform app_private.audit('opening.product_state','opening_product',p_product,p_partner,
    jsonb_build_object('project',project_key,'state',p_state));
end $$;

revoke all on function app_private.opening_product_project(uuid,uuid,integer),
  public.manager_opening_requests(),public.opening_products(uuid,uuid,integer),
  public.opening_product_save(uuid,integer,text,text,text[],boolean),
  public.opening_product_mark(uuid,uuid,integer,uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.manager_opening_requests(),public.opening_products(uuid,uuid,integer),
  public.opening_product_save(uuid,integer,text,text,text[],boolean),
  public.opening_product_mark(uuid,uuid,integer,uuid,integer,text) to authenticated;
insert into app_private.client_command(fn) values
  ('public.manager_opening_requests()'),('public.opening_products(uuid,uuid,integer)'),
  ('public.opening_product_save(uuid,integer,text,text,text[],boolean)'),
  ('public.opening_product_mark(uuid,uuid,integer,uuid,integer,text)');
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.opening_product,app_private.opening_product_state to %I',trusted);
  end loop;
end $acl$;
