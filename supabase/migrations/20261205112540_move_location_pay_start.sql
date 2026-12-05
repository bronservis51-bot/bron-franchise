create or replace function app_private.staff_price_pending_point_shifts(p_partner uuid,p_location uuid,p_from date,p_until date,p_policy jsonb)
returns integer
language sql volatile set search_path=pg_catalog,public,app_private,pg_temp as $$
  with priced as (
    update public.work_shift w set pay_policy=p_policy
    where w.partner_id=p_partner and w.location_id=p_location and w.status='closed'
      and w.day>=p_from and (p_until is null or w.day<p_until)
      and w.earned_minor is null and w.pay_policy->>'point_pay_error'='missing_scheme'
    returning 1
  )
  select count(*)::integer from priced
$$;

create function public.location_pay_policy_move_start(p_location uuid,p_from date,p_effective_from date,p_expected_revision int)
returns void language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location; source app_private.location_pay_policy_version; current_revision int; today date;
  before_rows jsonb; snapshot jsonb; attached_shifts int;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  perform app_private.require_perm('team.manage',l.partner_id);
  perform app_private.require_partner_operational(l.partner_id);
  if l.status<>'active' or p_from is null or p_effective_from is null
    or not isfinite(p_from) or not isfinite(p_effective_from) or p_effective_from>=p_from then
    perform app_private.fail('validation','Укажите новую дату начала раньше действующей');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||l.id,0));
  select coalesce(max(revision),0) into current_revision from app_private.location_pay_policy_version where location_id=l.id;
  if p_expected_revision is distinct from current_revision then
    perform app_private.fail('version-conflict','Условия точки уже изменились. Обновите список точек');
  end if;

  -- The point's local date can advance while this request waits for the lock.
  today:=(clock_timestamp() at time zone l.timezone)::date;
  select v.* into source from app_private.location_pay_policy_version v
    where v.location_id=l.id and v.effective_from<=today
    order by v.effective_from desc limit 1;
  if source.effective_from is distinct from p_from or jsonb_typeof(source.policy) is distinct from 'object' then
    perform app_private.fail('version-conflict','Действующая схема изменилась. Обновите список точек');
  end if;
  if l.currency is distinct from (select currency from public.partner where id=l.partner_id)
    or (source.policy ? 'automatic' and not app_private.automatic_pay_is_configured(source.policy,l.id,l.currency,1)) then
    perform app_private.fail('validation','Схема оплаты настроена для другой точки или валюты');
  end if;

  select jsonb_agg(to_jsonb(v) order by v.effective_from) into before_rows
    from app_private.location_pay_policy_version v where v.location_id=l.id and v.effective_from between p_effective_from and p_from;
  delete from app_private.location_pay_policy_version
    where location_id=l.id and effective_from>=p_effective_from and effective_from<p_from;
  update app_private.location_pay_policy_version set effective_from=p_effective_from,revision=current_revision+1
    where location_id=l.id and effective_from=p_from;

  snapshot:=source.policy || jsonb_build_object('point_pay',jsonb_build_object('location_id',l.id,
    'effective_from',p_effective_from,'scheme_id',source.scheme_id,'scheme_version',source.scheme_version));
  attached_shifts:=app_private.staff_price_pending_point_shifts(l.partner_id,l.id,p_effective_from,p_from,snapshot);

  perform app_private.audit('staff.location_pay_policy_move_start','location',l.id,l.partner_id,
    jsonb_build_object('from',p_from,'effective_from',p_effective_from,'revision',current_revision+1,
      'before',before_rows,'attached_shifts',attached_shifts));
end $$;

revoke all on function public.location_pay_policy_move_start(uuid,date,date,int) from public,anon,authenticated,service_role;
grant execute on function public.location_pay_policy_move_start(uuid,date,date,int) to authenticated;
insert into app_private.client_command(fn) values ('public.location_pay_policy_move_start(uuid,date,date,int)');
