create function app_private.location_pay_policy_store(p_location uuid,p_policy jsonb,p_scheme uuid,p_scheme_version int,
  p_effective_from date,p_expected_revision int) returns void
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location; effective date; next_effective date; current_revision int; snapshot jsonb; attached_shifts int;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  perform app_private.require_perm('team.manage',l.partner_id);
  perform app_private.require_partner_operational(l.partner_id);
  effective:=coalesce(p_effective_from,app_private.local_today(l.id));
  if l.status<>'active' or not isfinite(effective)
    or (p_scheme is null)<>(p_scheme_version is null) or (p_scheme is null and p_policy is null) then
    perform app_private.fail('validation','Проверьте точку, схему оплаты и дату начала');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||l.id,0));
  select coalesce(max(revision),0),min(effective_from) filter (where effective_from>effective)
    into current_revision,next_effective from app_private.location_pay_policy_version where location_id=l.id;
  if p_expected_revision is distinct from current_revision then
    perform app_private.fail('version-conflict','Условия точки уже изменились. Обновите список точек');
  end if;

  if p_scheme is null then
    perform app_private.staff_custom_pay_validate(p_policy);
    snapshot:=p_policy;
  else
    snapshot:=app_private.pay_scheme_snapshot(l.partner_id,p_scheme,p_scheme_version);
  end if;
  if l.currency is distinct from (select currency from public.partner where id=l.partner_id)
    or (snapshot ? 'automatic' and not app_private.automatic_pay_is_configured(snapshot,l.id,l.currency,1)) then
    perform app_private.fail('validation','Схема оплаты настроена для другой точки или валюты');
  end if;

  insert into app_private.location_pay_policy_version(location_id,effective_from,revision,scheme_id,scheme_version,policy)
    values(l.id,effective,current_revision+1,p_scheme,p_scheme_version,snapshot)
    on conflict (location_id,effective_from) do update set revision=excluded.revision,scheme_id=excluded.scheme_id,
      scheme_version=excluded.scheme_version,policy=excluded.policy;

  snapshot:=snapshot || jsonb_build_object('point_pay',jsonb_build_object('location_id',l.id,
    'effective_from',effective,'scheme_id',p_scheme,'scheme_version',p_scheme_version));
  attached_shifts:=app_private.staff_price_pending_point_shifts(l.partner_id,l.id,effective,next_effective,snapshot);

  perform app_private.audit('staff.location_pay_policy','location',l.id,l.partner_id,
    jsonb_build_object('effective_from',effective,'scheme_id',p_scheme,'scheme_version',p_scheme_version,
      'revision',current_revision+1,'attached_shifts',attached_shifts));
end $$;

create or replace function public.location_pay_policy_set(p_location uuid,p_scheme uuid,p_scheme_version int,
  p_effective_from date,p_expected_revision int) returns void
language sql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
  select app_private.location_pay_policy_store(p_location,null,p_scheme,p_scheme_version,p_effective_from,p_expected_revision)
$$;

create function public.location_pay_policy_update(p_location uuid,p_policy jsonb,p_effective_from date,p_expected_revision int)
returns void language sql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
  select app_private.location_pay_policy_store(p_location,p_policy,null,null,p_effective_from,p_expected_revision)
$$;

revoke all on function app_private.location_pay_policy_store(uuid,jsonb,uuid,int,date,int),
  public.location_pay_policy_update(uuid,jsonb,date,int) from public,anon,authenticated,service_role;
grant execute on function public.location_pay_policy_update(uuid,jsonb,date,int) to authenticated;
insert into app_private.client_command(fn) values ('public.location_pay_policy_update(uuid,jsonb,date,int)');

do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.location_pay_policy_store(uuid,jsonb,uuid,int,date,int) to %I',trusted);
  end loop;
end $acl$;
