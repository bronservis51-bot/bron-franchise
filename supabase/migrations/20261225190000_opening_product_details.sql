-- Keep previously saved entries intact. opening_products returns the complete product row.
alter table app_private.opening_product
  add column description text not null default '';

create function public.opening_product_edit(p_id uuid,p_revision integer,p_name text,
  p_quantity text,p_unit text,p_fixed boolean,p_links text[],p_archived boolean,p_description text)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  p_description := btrim(coalesce(p_description,''), E' \t\r\n');
  if (not p_archived and p_description='') or length(p_description)>500 then
    perform app_private.fail('validation','Добавьте краткое описание до 500 символов');
  end if;
  -- Save everything under the same row lock and product revision, including older free-form quantities.
  if p_unit is null and p_revision>0 and exists (
    select 1 from app_private.opening_product where id=p_id and unit is null
  ) then
    perform public.opening_product_save(p_id,p_revision,p_name,p_quantity,p_links,p_archived);
  else
    perform public.opening_product_configure(p_id,p_revision,p_name,p_quantity,p_unit,p_fixed,p_links,p_archived);
  end if;
  update app_private.opening_product set description=p_description where id=p_id;
end $$;

revoke all on function public.opening_product_edit(uuid,integer,text,text,text,boolean,text[],boolean,text)
  from public,anon,authenticated,service_role;
grant execute on function public.opening_product_edit(uuid,integer,text,text,text,boolean,text[],boolean,text)
  to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_product_edit(uuid,integer,text,text,text,boolean,text[],boolean,text)');
