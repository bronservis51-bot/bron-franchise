-- Owner-approved one-off exception to 2.4. No RPC, no change to normal offboarding.
-- Match the four observed audit times at UI resolution, without publishing names,
-- account identifiers or logins. The two accounts were created in the same second.
create function app_private.staff_retire_unused_legacy_pair() returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $retire$
declare
  batch_key constant numeric := 366901453044902129;
  ids uuid[];
  partner uuid;
  affected integer;
begin
  with events as (
    select c.entity_id as uid, c.partner_id as pid, d.actor_id as closer,
           floor(extract(epoch from c.at)) as created, floor(extract(epoch from d.at)) as closed
    from public.audit_event c
    join public.audit_event d on d.entity_id=c.entity_id and d.partner_id=c.partner_id
    where c.action='staff.create' and c.entity_type='staff_member'
      and (d.action='staff.remove' or (d.action='team.active' and d.diff->'active'='false'::jsonb))
      and c.at >= timestamptz '2026-12-01 00:00+03' and d.at < timestamptz '2027-01-01 00:00+03'
      and d.at >= timestamptz '2026-12-31 00:00+03' and c.at < d.at
      and c.diff->>'login_type' is distinct from 'phone'
  ), pairs as (
    select a.uid as first_id, b.uid as second_id, a.pid
    from events a join events b on b.pid=a.pid and b.closer=a.closer and b.created=a.created
      and a.uid<>b.uid and b.closed-a.closed between 1 and 120
    -- Rolling checksum in order: first closure, first creation, second closure, second creation.
    where mod(((a.closed*4294967311::numeric+a.created)*4294967311+b.closed)*4294967311+b.created,
              2305843009213693951) = batch_key
  )
  select array[first_id,second_id],pid into ids,partner from
    (select pairs.*,count(*) over () as matches from pairs) candidates where matches=1;
  if ids is null then return; end if;

  -- Both or neither. Lock before rechecking eligibility. No name-based deletes.
  perform 1 from auth.users where id=any(ids) order by id for update;
  perform 1 from public.app_user where id=any(ids) order by id for update;
  perform 1 from public.staff_member where user_id=any(ids) order by user_id for update;
  perform 1 from public.role_assignment where user_id=any(ids) order by id for update;

  if not exists (
    select 1 from public.staff_member s
    join public.app_user u on u.id=s.user_id
    join auth.users a on a.id=u.id
    join public.location l on l.id=s.location_ids[1] and l.partner_id=s.partner_id
    where s.user_id=any(ids) and s.partner_id=partner and not s.active
      and cardinality(s.location_ids)=1 and u.status='suspended' and u.phone is null
      and s.phone ~ '^[a-z][a-z0-9._-]{1,39}$' and a.email=s.phone||'@access.bron.local'
      and nullif(a.phone,'') is null and a.banned_until>now()
      and exists (select from public.role_assignment r where r.user_id=s.user_id and r.role='franchisee_staff')
    group by l.id having count(*)=2
  ) or exists (select from public.role_assignment where user_id=any(ids) and
       (revoked_at is null or scope_id is distinct from partner or role not in ('franchisee_staff','franchisee_manager')))
    or exists (select from auth.identities where user_id=any(ids) and provider<>'email')
    or exists (select from auth.sessions where user_id=any(ids))
    or exists (select from auth.mfa_factors where user_id=any(ids))
    or exists (select from public.audit_event where actor_id=any(ids))
    or exists (select from public.audit_event where entity_id=any(ids)
        and (action in ('user.login','staff.restore') or (action='team.active' and diff->'active'='true'::jsonb)))
    or exists (select from public.work_shift where employee_id=any(ids))
    or exists (select from public.daily_revenue where employee_id=any(ids) or entered_by=any(ids))
    or exists (select from app_private.shift_team where cashier=any(ids) or members && ids or former && ids)
    or exists (select from app_private.employee_daily_exit where employee_id=any(ids))
    or exists (select from app_private.employee_pay_version where employee_id=any(ids))
    or exists (select from app_private.staff_location_pay_version where employee_id=any(ids))
    or exists (select from app_private.shift_correction_notification where employee_id=any(ids) or recipient_id=any(ids))
    or exists (select from app_private.month_finance_notice_seen where user_id=any(ids))
    or exists (select from app_private.manager_recovery_account where user_id=any(ids))
  then return; end if;

  delete from public.role_assignment where user_id=any(ids) and revoked_at is not null;
  delete from public.staff_member where user_id=any(ids) and not active;
  get diagnostics affected=row_count;
  if affected<>2 then raise exception 'Unexpected staff count'; end if;
  delete from public.app_user where id=any(ids) and status='suspended';
  get diagnostics affected=row_count;
  if affected<>2 then raise exception 'Unexpected profile count'; end if;
  delete from auth.users where id=any(ids);
  get diagnostics affected=row_count;
  if affected<>2 then raise exception 'Unexpected account count'; end if;
  -- Keep the original audit trail. Log the operation without personal details.
  insert into public.audit_event(action,entity_type,entity_id,partner_id)
    select 'staff.retire_unused','staff_member',id,partner from unnest(ids) as t(id);
exception when foreign_key_violation then
  -- Another reference protects both accounts. PL/pgSQL rolls the whole block back.
  return;
end
$retire$;

revoke all on function app_private.staff_retire_unused_legacy_pair() from public, anon, authenticated, service_role;
do $$ begin perform app_private.staff_retire_unused_legacy_pair(); end $$;
drop function app_private.staff_retire_unused_legacy_pair();
