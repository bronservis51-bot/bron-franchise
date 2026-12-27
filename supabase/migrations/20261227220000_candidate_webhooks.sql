-- 1.7. Transactional outbox. Only ids and timestamps. No HTTP, no client credentials.
set local lock_timeout = '2s';
create table app_private.candidate_hook (
  grant_id uuid primary key references app_private.lead_api_access(grant_id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  destination text not null,
  worker_hash bytea not null check(octet_length(worker_hash)=32),
  created_at timestamptz not null default clock_timestamp()
);
create table app_private.candidate_delivery (
  id uuid primary key default gen_random_uuid(),
  hook_id uuid not null references app_private.candidate_hook(id) on delete cascade,
  lead_id uuid not null,
  kind text not null,
  transaction_id bigint not null default txid_current(),
  occurred_at timestamptz not null default clock_timestamp(),
  available_at timestamptz not null default clock_timestamp(),
  attempt integer not null default 0,
  lease uuid
);
create index candidate_delivery_tx on app_private.candidate_delivery(transaction_id,lead_id) where kind='lead.created';
create index candidate_delivery_pending on app_private.candidate_delivery(hook_id,available_at);
alter table app_private.candidate_hook enable row level security;
alter table app_private.candidate_delivery enable row level security;
revoke all on app_private.candidate_hook, app_private.candidate_delivery from public, anon, authenticated, service_role;

create function app_private.candidate_notify() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  target uuid;
  event text;
begin
  -- Never wait on a subscription being replaced or revoked.
  select h.id into target from app_private.candidate_hook h
    join app_private.lead_api_access a using(grant_id)
    where a.expires_at>clock_timestamp() for key share of h skip locked;
  if target is null then return new; end if;
  if tg_table_name='lead_recontact' then
    insert into app_private.candidate_delivery(hook_id,lead_id,kind) values(target,new.lead_id,'lead.recontacted');
    return new;
  end if;
  event:=case when tg_op='INSERT' then 'lead.created'
    when new.deleted_at is distinct from old.deleted_at then
      case when new.deleted_at is null then 'lead.restored' else 'lead.trashed' end
    else 'lead.updated' end;
  -- Initial insert and patch of a new manual card are a single creation.
  if tg_op='UPDATE' and exists(
    select from app_private.candidate_delivery where hook_id=target and lead_id=new.id
      and kind='lead.created' and transaction_id=txid_current()) then return new; end if;
  insert into app_private.candidate_delivery(hook_id,lead_id,kind) values(target,new.id,event);
  return new;
exception when others then
  -- Availability of lead submission takes precedence over notifications.
  raise warning 'candidate notification skipped (%)',sqlstate;
  return new;
end $$;
revoke execute on function app_private.candidate_notify() from public,anon,authenticated,service_role;
create trigger candidate_notify after insert or update on public.franchise_lead
  for each row execute function app_private.candidate_notify();
create trigger candidate_recontact_notify after insert on app_private.lead_recontact
  for each row execute function app_private.candidate_notify();

-- Bearer key checked by the existing RPC, including manager authority, expiry and rate.
create function public.lead_hook_v1(p_action text,p_url text,p_hash text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp set lock_timeout='1s' as $$
declare
  g uuid;
  h app_private.candidate_hook;
begin
  perform public.lead_api_v1('{"action":"list","limit":1}'::jsonb);
  select grant_id into strict g from app_private.lead_api_access;
  if p_action='set' then
    if p_url is null or length(p_url)>1024 or p_url !~ '^https://[a-zA-Z0-9.-]+/[^?#[:space:]]*$'
        or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' then perform app_private.fail('validation'); end if;
    delete from app_private.candidate_hook where grant_id=g;
    insert into app_private.candidate_hook(grant_id,destination,worker_hash)
      values(g,p_url,decode(p_hash,'hex'));
    perform app_private.audit('lead.hook.set','lead_api',g);
  elsif p_action='delete' then
    delete from app_private.candidate_hook where grant_id=g;
    perform app_private.audit('lead.hook.delete','lead_api',g);
  elsif p_action is distinct from 'status' then perform app_private.fail('validation');
  end if;
  select * into h from app_private.candidate_hook where grant_id=g;
  if not found then return jsonb_build_object('enabled',false); end if;
  return jsonb_build_object('enabled',true,'id',h.id,'url',h.destination,'created_at',h.created_at,
    'pending',(select count(*) from app_private.candidate_delivery where hook_id=h.id and attempt<10),
    'failed',(select count(*) from app_private.candidate_delivery where hook_id=h.id and attempt>=10));
end $$;

-- Worker credential can only lease notifications and acknowledge a specific attempt.
create function public.lead_delivery_v1(p_lease uuid,p_success boolean)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp set lock_timeout='1s' as $$
declare
  k text:=nullif(current_setting('request.headers',true),'')::jsonb->>'x-bron-delivery';
  h app_private.candidate_hook;
  d app_private.candidate_delivery;
begin
  if k is null or k !~ '^[0-9a-f]{64}$' then perform app_private.fail('unauthenticated'); end if;
  select hook.* into h from app_private.candidate_hook hook
    join app_private.lead_api_access a using(grant_id)
    where worker_hash=extensions.digest(convert_to(k,'utf8'),'sha256') and app_private.lead_api_enabled(a)
    for key share of hook skip locked;
  if not found then return null; end if;
  if p_lease is not null then
    if p_success is true then
      delete from app_private.candidate_delivery where hook_id=h.id and lease=p_lease;
    else
      update app_private.candidate_delivery set lease=null,
        available_at=clock_timestamp()+make_interval(secs=>least(3600,5*(1<<attempt)))
        where hook_id=h.id and lease=p_lease;
    end if;
    return null;
  end if;
  delete from app_private.candidate_delivery where hook_id=h.id and occurred_at<now()-interval '7 days';
  select * into d from app_private.candidate_delivery where hook_id=h.id and available_at<=clock_timestamp()
    and attempt<10 order by available_at,id for update skip locked limit 1;
  if not found then return null; end if;
  update app_private.candidate_delivery set attempt=attempt+1,lease=gen_random_uuid(),
    available_at=clock_timestamp()+interval '30 seconds' where id=d.id returning * into d;
  return jsonb_build_object('hook_id',h.id,'url',h.destination,'lease',d.lease,'event',
    jsonb_build_object('id',d.id,'type',d.kind,'lead_id',d.lead_id,'occurred_at',d.occurred_at));
end $$;
revoke execute on function public.lead_hook_v1(text,text,text),public.lead_delivery_v1(uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.lead_hook_v1(text,text,text),public.lead_delivery_v1(uuid,boolean) to anon;
insert into app_private.anon_command(fn) values ('public.lead_hook_v1(text,text,text)'),('public.lead_delivery_v1(uuid,boolean)');
