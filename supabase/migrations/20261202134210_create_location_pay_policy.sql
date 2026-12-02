create function public.location_pay_policy_create(p_location uuid,p_policy jsonb,p_effective_from date,p_expected_revision int)
returns void language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location; effective date; current_revision int; scheme uuid;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  perform app_private.require_perm('team.manage',l.partner_id);
  perform app_private.require_partner_operational(l.partner_id);
  effective:=coalesce(p_effective_from,app_private.local_today(l.id));
  if l.status<>'active' or not isfinite(effective) then
    perform app_private.fail('validation','Проверьте точку, схему оплаты и дату начала');
  end if;

  -- The assignment lock makes the revision check precede any catalogue write.
  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||l.id,0));
  select coalesce(max(revision),0) into current_revision from app_private.location_pay_policy_version where location_id=l.id;
  if p_expected_revision is distinct from current_revision then
    perform app_private.fail('version-conflict','Условия точки уже изменились. Обновите список точек');
  end if;

  scheme:=public.pay_scheme_save(l.partner_id,null,0,p_policy,true);
  perform public.location_pay_policy_set(l.id,scheme,1,effective,p_expected_revision);
end $$;

revoke all on function public.location_pay_policy_create(uuid,jsonb,date,int) from public,anon,authenticated,service_role;
grant execute on function public.location_pay_policy_create(uuid,jsonb,date,int) to authenticated;
insert into app_private.client_command(fn) values ('public.location_pay_policy_create(uuid,jsonb,date,int)');
