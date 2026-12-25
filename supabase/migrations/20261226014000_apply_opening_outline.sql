-- 2.6.5. Manual copy into a single live request or first-opening cycle.
-- Completion records, purchase state and dates stay in their original tables.
create function public.opening_outline_apply(p_partner uuid,p_request uuid,p_cycle integer,
  p_revision text,p_shared_revision text)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  project_key text;
  source app_private.opening_outline;
  target app_private.opening_outline;
  target_key text;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  if p_partner is null or num_nonnulls(p_request,p_cycle)<>1 then
    perform app_private.fail('validation','Выберите одну открывающуюся точку');
  end if;
  perform 1 from public.partner where id=p_partner for update;
  project_key := app_private.opening_product_project(p_partner,p_request,p_cycle);
  target_key := p_partner::text||'/'||project_key;

  -- Same lock order as opening_outline_save, including the first shared revision.
  lock table app_private.opening_outline in share row exclusive mode;
  select * into source from app_private.opening_outline where scope='shared';
  select * into target from app_private.opening_outline where scope=target_key;
  if p_shared_revision is distinct from coalesce(source.revision::text,'0')
    or p_revision is distinct from coalesce(target.revision::text,'0') then
    perform app_private.fail('version-conflict','План изменился. Откройте сравнение заново.');
  end if;
  -- Null steps are the original built-in template, including before its first edit.
  if target.steps is not distinct from source.steps then return; end if;
  if source.steps is not null then perform app_private.check_outline(source.steps); end if;
  insert into app_private.opening_outline(scope,steps) values(target_key,source.steps)
    on conflict(scope) do update set steps=excluded.steps,revision=excluded.revision;
  perform app_private.audit('opening.outline.apply','opening_outline',coalesce(p_request,p_partner),p_partner,
    jsonb_build_object('project',project_key,'previous',p_revision,'shared',p_shared_revision));
end $$;

revoke all on function public.opening_outline_apply(uuid,uuid,integer,text,text) from public,anon,authenticated,service_role;
grant execute on function public.opening_outline_apply(uuid,uuid,integer,text,text) to authenticated;
insert into app_private.client_command(fn) values ('public.opening_outline_apply(uuid,uuid,integer,text,text)');
