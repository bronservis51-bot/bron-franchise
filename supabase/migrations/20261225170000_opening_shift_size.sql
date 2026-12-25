-- Keep free-form legacy quantities fixed until the manager explicitly configures a unit.
alter table app_private.opening_product
  add column unit text,
  add column fixed boolean not null default true,
  add constraint opening_product_unit check (
    (unit is null and fixed) or
    (unit is not null and unit in ('piece','set','pack') and quantity ~ '^[1-9][0-9]*$')
  );

-- Text preserves the exact integer across web clients, JSON, backup and restore.
-- The staffing revision is independent of the dates and the individual checkboxes.
alter table app_private.opening_plan
  add column shift_size text not null default '1' check (shift_size ~ '^[1-9][0-9]*$'),
  add column shift_revision integer not null default 0;

create function public.opening_shift_set(p_partner uuid,p_request uuid,p_cycle integer,
  p_revision integer,p_size text)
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
  if p_size is null or p_size !~ '^[1-9][0-9]*$' then
    perform app_private.fail('validation','Укажите целое число сотрудников от 1');
  end if;
  insert into app_private.opening_plan(partner_id,project) values(p_partner,project_key) on conflict do nothing;
  update app_private.opening_plan set shift_size=p_size,shift_revision=shift_revision+1
    where partner_id=p_partner and project=project_key and shift_revision=p_revision;
  if not found then perform app_private.fail('version-conflict','Число сотрудников изменилось. Проверьте расчёт.'); end if;
  perform app_private.audit('opening.shift_size','partner',p_partner,p_partner,
    jsonb_build_object('project',project_key,'revision',p_revision+1));
end $$;

create function public.opening_product_configure(p_id uuid,p_revision integer,p_name text,
  p_quantity text,p_unit text,p_fixed boolean,p_links text[],p_archived boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  if p_fixed is null or p_unit is null or p_unit not in ('piece','set','pack')
      or p_quantity is null or p_quantity !~ '^[1-9][0-9]*$' then
    perform app_private.fail('validation','Укажите целое количество от 1 и единицу измерения');
  end if;
  -- The existing command validates the name, public URLs, archive action and revision.
  perform public.opening_product_save(p_id,p_revision,p_name,p_quantity,p_links,p_archived);
  update app_private.opening_product set unit=p_unit,fixed=p_fixed where id=p_id;
end $$;

revoke all on function public.opening_shift_set(uuid,uuid,integer,integer,text),
  public.opening_product_configure(uuid,integer,text,text,text,boolean,text[],boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.opening_shift_set(uuid,uuid,integer,integer,text),
  public.opening_product_configure(uuid,integer,text,text,text,boolean,text[],boolean)
  to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_shift_set(uuid,uuid,integer,integer,text)'),
  ('public.opening_product_configure(uuid,integer,text,text,text,boolean,text[],boolean)');
