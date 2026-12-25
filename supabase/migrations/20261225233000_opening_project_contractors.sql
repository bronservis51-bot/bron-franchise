-- 2.6.1, 6.6.3. Переносим существующие карточки, их id и отметки не меняются.
with ranked as (
  select id,row_number() over(partition by category_id order by sort_order,lower(name),id) as pos
  from app_private.opening_product
  where supply_mode<>'contractor' and category_id in (
    select category_id from app_private.opening_product where supply_mode='contractor'
  )
)
update app_private.opening_product p set sort_order=r.pos
  from ranked r where p.id=r.id and p.sort_order<>r.pos;

update app_private.opening_product set category_id=null,revision=revision+1
  where supply_mode='contractor' and category_id is not null;
alter table app_private.opening_product add constraint opening_project_no_category
  check (supply_mode<>'contractor' or category_id is null);

update app_private.opening_category set name='Витрина',revision=revision+1
  where name='Витрина и реклама' and revision=1
    and not exists(select 1 from app_private.opening_category where lower(name)=lower('Витрина'));

-- Один снимок с теми же правами, областью проекта и отбором по архиву.
create or replace function public.opening_catalog(p_partner uuid,p_request uuid,p_cycle integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare products jsonb; contractors jsonb;
begin
  perform app_private.require_user();
  select coalesce(jsonb_agg(i) filter (where i->>'supply_mode'<>'contractor'),'[]'::jsonb),
         coalesce(jsonb_agg(i order by i->>'name',i->>'id') filter (where i->>'supply_mode'='contractor'),'[]'::jsonb)
    into products,contractors
    from jsonb_array_elements(public.opening_products(p_partner,p_request,p_cycle)) as rows(i);
  return jsonb_build_object('items',products,'contractors',contractors,'categories',coalesce((
    select jsonb_agg(to_jsonb(c) order by c.sort_order,c.id) from app_private.opening_category c
    where p_partner is null or exists(select 1 from app_private.opening_product i
      where i.category_id=c.id and not i.archived)
  ),'[]'::jsonb));
end $$;

-- В «Без категории» порядок сверяется только с видимыми товарами закупки.
create or replace function public.opening_catalog_move(p_kind text,p_category uuid,p_before uuid[],p_id uuid,p_step integer)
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
      where category_id is not distinct from p_category and not archived and supply_mode<>'contractor';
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

revoke all on function public.opening_catalog(uuid,uuid,integer),
  public.opening_catalog_move(text,uuid,uuid[],uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.opening_catalog(uuid,uuid,integer),
  public.opening_catalog_move(text,uuid,uuid[],uuid,integer) to authenticated;
