create table app_private.opening_category (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sort_order integer not null,
  revision integer not null default 1
);
create unique index opening_category_name on app_private.opening_category(lower(name));
alter table app_private.opening_category enable row level security;
revoke all on app_private.opening_category from public,anon,authenticated,service_role;
insert into app_private.opening_category(name,sort_order) values
  ('Инструменты',1),('Расходники',2),('Оборудование',3);

alter table app_private.opening_product
  add column category_id uuid references app_private.opening_category,
  add column sort_order integer not null default 0;
with ranked as (
  select id,row_number() over(order by archived,lower(name),id) as pos from app_private.opening_product
)
update app_private.opening_product i set sort_order=r.pos from ranked r where i.id=r.id;

-- Return the category order and the scoped product marks from a single snapshot.
create function public.opening_catalog(p_partner uuid,p_request uuid,p_cycle integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare items jsonb;
begin
  perform app_private.require_user();
  items := public.opening_products(p_partner,p_request,p_cycle);
  return jsonb_build_object('items',items,'categories',coalesce((
    select jsonb_agg(to_jsonb(c) order by c.sort_order,c.id) from app_private.opening_category c
    where p_partner is null or exists(select 1 from app_private.opening_product i
      where i.category_id=c.id and not i.archived)
  ),'[]'::jsonb));
end $$;

create function public.opening_category_save(p_id uuid,p_revision integer,p_name text,p_remove boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  lock table app_private.opening_category in share row exclusive mode;
  p_name := btrim(coalesce(p_name,''), E' \t\r\n');
  if p_id is null or p_remove is null or length(p_name) not between 1 and 80
    or lower(p_name) = lower('Без категории') then
    perform app_private.fail('validation','Проверьте название категории');
  end if;
  if not p_remove and exists(select 1 from app_private.opening_category where lower(name)=lower(p_name) and id<>p_id) then
    perform app_private.fail('validation','Категория с таким названием уже есть');
  end if;
  if p_revision=0 and not p_remove then
    insert into app_private.opening_category(id,name,sort_order)
      select p_id,p_name,coalesce(max(sort_order),0)+1 from app_private.opening_category on conflict do nothing;
  elsif p_remove then
    lock table app_private.opening_product in share row exclusive mode;
    -- Keep all products, their identities and marks, including archived items.
    with moved as (
      select id,row_number() over(order by sort_order,id) +
        (select coalesce(max(sort_order),0) from app_private.opening_product where category_id is null) as pos
      from app_private.opening_product where category_id=p_id
    )
    update app_private.opening_product i set category_id=null,sort_order=m.pos,revision=i.revision+1
      from moved m where i.id=m.id;
    delete from app_private.opening_category where id=p_id and revision=p_revision;
  else
    update app_private.opening_category set name=p_name,revision=revision+1 where id=p_id and revision=p_revision;
  end if;
  if not found then perform app_private.fail('version-conflict','Категория изменилась. Откройте её заново.'); end if;
  perform app_private.audit('opening.category','opening_category',p_id,null,
    jsonb_build_object('revision',p_revision,'remove',p_remove));
end $$;

create function public.opening_catalog_save(p_id uuid,p_revision integer,p_name text,p_quantity text,
  p_unit text,p_fixed boolean,p_links text[],p_archived boolean,p_description text,p_category uuid)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare previous app_private.opening_product;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  lock table app_private.opening_category in share mode;
  lock table app_private.opening_product in share row exclusive mode;
  if p_category is not null and not exists(select 1 from app_private.opening_category where id=p_category) then
    perform app_private.fail('version-conflict','Категория недоступна. Выберите другую.');
  end if;
  select * into previous from app_private.opening_product where id=p_id;
  perform public.opening_product_edit(p_id,p_revision,p_name,p_quantity,p_unit,p_fixed,p_links,p_archived,p_description);
  if previous.id is null or previous.category_id is distinct from p_category or (previous.archived and not p_archived) then
    update app_private.opening_product set category_id=p_category,sort_order=(
      select coalesce(max(sort_order),0)+1 from app_private.opening_product
      where category_id is not distinct from p_category and id<>p_id
    ) where id=p_id;
  end if;
end $$;

-- Reject stale moves and arbitrary IDs. Only two neighbours in one visible list can trade places.
create function public.opening_catalog_move(p_kind text,p_category uuid,p_before uuid[],p_id uuid,p_step integer)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare ids uuid[]; idx integer; neighbour uuid;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  if p_kind='category' and p_category is null then
    lock table app_private.opening_category in share row exclusive mode;
    select array_agg(id order by sort_order,id) into ids from app_private.opening_category;
  elsif p_kind='product' then
    lock table app_private.opening_product in share row exclusive mode;
    select array_agg(id order by sort_order,lower(name),id) into ids from app_private.opening_product
      where category_id is not distinct from p_category and not archived;
  else
    perform app_private.fail('validation','Проверьте список');
  end if;
  if ids is null or ids is distinct from p_before then
    perform app_private.fail('version-conflict','Порядок изменился. Проверьте обновлённый список.');
  end if;
  idx := array_position(ids,p_id);
  if idx is null or p_step is null or p_step not in (-1,1) or ids[idx+p_step] is null then
    perform app_private.fail('validation','Выберите соседнюю позицию');
  end if;
  neighbour := ids[idx+p_step];
  ids[idx] := neighbour;
  ids[idx+p_step] := p_id;
  if p_kind='category' then
    update app_private.opening_category c set sort_order=s.pos
      from unnest(ids) with ordinality s(id,pos) where c.id=s.id and c.sort_order<>s.pos;
  else
    update app_private.opening_product i set sort_order=s.pos
      from unnest(ids) with ordinality s(id,pos) where i.id=s.id and i.sort_order<>s.pos;
  end if;
  perform app_private.audit('opening.reorder','opening_'||p_kind,p_id,null,
    jsonb_build_object('step',p_step,'neighbour',neighbour));
end $$;

revoke all on function public.opening_catalog(uuid,uuid,integer),public.opening_category_save(uuid,integer,text,boolean),
  public.opening_catalog_save(uuid,integer,text,text,text,boolean,text[],boolean,text,uuid),
  public.opening_catalog_move(text,uuid,uuid[],uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.opening_catalog(uuid,uuid,integer),public.opening_category_save(uuid,integer,text,boolean),
  public.opening_catalog_save(uuid,integer,text,text,text,boolean,text[],boolean,text,uuid),
  public.opening_catalog_move(text,uuid,uuid[],uuid,integer) to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_catalog(uuid,uuid,integer)'),('public.opening_category_save(uuid,integer,text,boolean)'),
  ('public.opening_catalog_save(uuid,integer,text,text,text,boolean,text[],boolean,text,uuid)'),
  ('public.opening_catalog_move(text,uuid,uuid[],uuid,integer)');
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.opening_category to %I',trusted);
  end loop;
end $acl$;
