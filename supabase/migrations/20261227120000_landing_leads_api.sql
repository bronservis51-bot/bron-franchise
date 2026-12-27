-- Правило 1.7. Кандидаты, включая ручные карточки и корзину. Форма и таблица заявок не меняются.
-- Установка не выдаёт доступа. Менеджер подтверждает отпечаток ключа отдельным действием.
create table app_private.lead_api_access (
  singleton boolean primary key default true check(singleton),
  grant_id uuid not null unique,
  key_hash bytea not null check(octet_length(key_hash)=32),
  -- Проверяется при каждом вызове. Нет внешнего ключа на восстанавливаемые данные кабинета.
  assignment_id uuid not null,
  expires_at timestamptz not null,
  window_start timestamptz not null default clock_timestamp(),
  hits integer not null default 0
);
alter table app_private.lead_api_access enable row level security;
revoke all on app_private.lead_api_access from public,anon,authenticated,service_role;

create function app_private.lead_api_enabled(p_access app_private.lead_api_access)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select p_access.expires_at>clock_timestamp() and exists (
    select from public.role_assignment a
    join public.app_user u on u.id=a.user_id and u.status='active'
    join auth.users au on au.id=u.id and (au.banned_until is null or au.banned_until<now())
    join public.role_permission rp on rp.role=a.role and rp.permission='org.manage'
    where a.id=p_access.assignment_id and a.revoked_at is null and a.scope_type='company'
      and a.role='franchise_manager')
$$;

create function public.lead_api_manage(p_action text,p_code text,p_expected_id uuid)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $$
declare
  actor uuid:=app_private.require_user();
  assignment uuid;
  a app_private.lead_api_access;
begin
  perform app_private.require_perm('org.manage');
  select id into assignment from public.role_assignment where user_id=actor and revoked_at is null
    and scope_type='company' and role='franchise_manager' order by created_at desc limit 1;
  if assignment is null then perform app_private.fail('forbidden'); end if;
  if p_action is null or p_action not in ('status','enable','revoke') then perform app_private.fail('validation'); end if;
  if p_action<>'status' then perform pg_advisory_xact_lock(hashtextextended('bron.candidates.access',0)); end if;
  select * into a from app_private.lead_api_access;
  if p_action<>'status' then
    if a.grant_id is distinct from p_expected_id then perform app_private.fail('version-conflict','Обновите сведения о подключении'); end if;
    if p_action='enable' then
      if app_private.lead_api_enabled(a) then perform app_private.fail('transition-not-allowed','Сначала отзовите доступ'); end if;
      if p_code is null or p_code !~ '^bron1-[0-9a-f]{64}$' then perform app_private.fail('validation','Проверьте код подключения'); end if;
      delete from app_private.lead_api_access;
      insert into app_private.lead_api_access(grant_id,key_hash,assignment_id,expires_at)
        values(gen_random_uuid(),decode(substr(p_code,7),'hex'),assignment,clock_timestamp()+interval '90 days')
        returning * into a;
      perform app_private.audit('lead.api.enable','lead_api',a.grant_id);
    else
      if a.grant_id is null then perform app_private.fail('not-found'); end if;
      delete from app_private.lead_api_access;
      perform app_private.audit('lead.api.revoke','lead_api',a.grant_id);
      a:=null;
    end if;
  end if;
  return jsonb_build_object('id',a.grant_id,'enabled',coalesce(app_private.lead_api_enabled(a),false),'expires_at',a.expires_at);
end $$;

-- Белый список. Никаких полей партнёра, сотрудников, служебных телефонов и сырых строк таблиц.
create function app_private.lead_api_card(l public.franchise_lead) returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'created_at', l.created_at, 'updated_at', l.updated_at, 'deleted_at', l.deleted_at,
    'instagram',l.instagram,'name', l.name, 'phone', l.phone, 'city', l.city, 'contact_via', l.contact_via,
    'budget', l.budget, 'timing', l.timing, 'manage', l.manage, 'experience', l.experience,
    'place', l.place, 'comment', l.comment, 'source', l.source, 'score', l.score, 'tier', l.tier,
    'status', l.status, 'pipeline_column', l.pipeline_column, 'note', l.note,
    'last_recontact_at', r.received_at,
    'pending_recontact', coalesce(r.received_at > l.deleted_at,false),
    'last_recontact', case when r.received_at is not null then
      jsonb_build_object('name',r.name,'phone',r.phone,'city',r.city,'contact_via',r.contact_via) end)
  from (select 1) s left join lateral (
    select * from app_private.lead_recontact where lead_id=l.id order by received_at desc limit 1
  ) r on true
$$;

-- Закрытые команды доступны только через проверку ключа.
create function app_private.lead_api_list(p_view text,p_limit int,p_after timestamptz,p_after_id uuid)
returns jsonb language plpgsql stable set search_path=pg_catalog,pg_temp as $$
begin
  if p_limit is null or p_limit not between 1 and 100 or p_view is null or p_view not in ('active','trash','all')
      or (p_after is null) <> (p_after_id is null) then
    perform app_private.fail('validation');
  end if;
  return coalesce((select jsonb_agg(app_private.lead_api_card(q.card) order by q.at,q.id)
    from (select l as card,l.updated_at as at,l.id from public.franchise_lead l
      where (p_view='all' or (l.deleted_at is null)=(p_view='active'))
        and (p_after is null or (l.updated_at,l.id)>(p_after,p_after_id))
      order by l.updated_at,l.id limit p_limit) q),'[]'::jsonb);
end $$;

create function app_private.lead_api_get(p_id uuid)
returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
  select app_private.lead_api_card(l) from public.franchise_lead l
  where l.id=p_id
$$;

create function app_private.lead_api_change(p_id uuid,p_expected timestamptz,p_action text,p_patch jsonb)
returns jsonb language plpgsql volatile set search_path=pg_catalog,pg_temp as $$
declare
  l public.franchise_lead;
  col text;
  next_phone text;
  next_status text;
  next_column text;
  trash boolean;
begin
  if p_action is null or p_action not in ('edit','trash','restore') or p_expected is null
      or p_patch is null or jsonb_typeof(p_patch)<>'object' then
    perform app_private.fail('validation');
  end if;
  select * into l from public.franchise_lead where id=p_id for update;
  if not found then perform app_private.fail('not-found'); end if;
  if l.updated_at is distinct from p_expected then perform app_private.fail('version-conflict'); end if;

  if p_action='edit' then
    if l.deleted_at is not null then perform app_private.fail('transition-not-allowed'); end if;
    if p_patch='{}' or p_patch - array['name','phone','city','instagram','contact_via','status','column','note'] <> '{}'
        or exists (select from jsonb_each(p_patch) e where jsonb_typeof(e.value)<>'string'
          and not (e.key in ('note','instagram') and e.value='null'::jsonb))
        or (p_patch ? 'column' and p_patch ? 'status')
        or (p_patch ? 'status' and p_patch->>'status' not in ('new','in_work','call_back','meeting','won','lost'))
        or char_length(trim(p_patch->>'name')) not between 1 and 80
        or (trim(p_patch->>'city')<>'' and char_length(trim(p_patch->>'city')) not between 2 and 80)
        or (p_patch ? 'instagram' and coalesce(p_patch->>'instagram','')<>'' and (p_patch->>'instagram') !~ '^[A-Za-z0-9_][A-Za-z0-9_.]{0,29}$')
        or char_length(p_patch->>'note')>2000
        or p_patch->>'contact_via' not in ('telegram','whatsapp','call','instagram','other') then
      perform app_private.fail('validation');
    end if;
    next_phone := trim(p_patch->>'phone');
    if next_phone<>'' and (length(next_phone)>30 or next_phone !~ '^[+0-9 ().-]+$'
        or length(regexp_replace(next_phone,'\D','','g')) not between 10 and 15) then
      perform app_private.fail('validation');
    end if;
    next_status:=l.status;
    next_column:=l.pipeline_column;
    col:=coalesce(p_patch->>'column',p_patch->>'status');
    if col is not null then
      if col='new' and p_patch ? 'status' then col:='auto'; end if;
      perform app_private.check_lead_column(col);
      if col='auto' or col ~ '^[01]{3}$' then
        next_status:='new'; next_column:=nullif(col,'auto');
      else
        next_status:=col;
      end if;
    end if;
    if coalesce(p_patch->>'contact_via',l.contact_via)='instagram'
       and (case when p_patch ? 'instagram' then nullif(p_patch->>'instagram','') else l.instagram end) is null then
      perform app_private.fail('validation');
    end if;
    update public.franchise_lead set
      name=coalesce(trim(p_patch->>'name'),name),city=coalesce(trim(p_patch->>'city'),city),
      phone=coalesce(next_phone,phone),phone_digits=coalesce(regexp_replace(next_phone,'\D','','g'),phone_digits),
      instagram=case when p_patch ? 'instagram' then nullif(p_patch->>'instagram','') else instagram end,
      contact_via=coalesce(p_patch->>'contact_via',contact_via),
      note=case when p_patch ? 'note' then nullif(trim(p_patch->>'note'),'') else note end,
      status=next_status,pipeline_column=next_column,updated_by=null,
      updated_at=greatest(clock_timestamp(),l.updated_at+interval '1 microsecond')
      where id=l.id returning * into l;
  else
    if p_patch<>'{}' then perform app_private.fail('validation'); end if;
    trash:=p_action='trash';
    if (l.deleted_at is not null)=trash then return app_private.lead_api_card(l); end if;
    update public.franchise_lead set deleted_at=case when trash then clock_timestamp() end,
      deleted_by=null,updated_by=null,updated_at=greatest(clock_timestamp(),l.updated_at+interval '1 microsecond')
      where id=l.id returning * into l;
  end if;
  perform app_private.audit('lead.api.'||p_action,'franchise_lead',l.id,null,
    jsonb_build_object('fields',array(select jsonb_object_keys(p_patch)), 'status',l.status,'previous_updated_at',p_expected));
  return app_private.lead_api_card(l);
exception when unique_violation then perform app_private.fail('validation');
end $$;

-- Клиент генерирует случайный UUID один раз на новую ручную карточку.
-- Повтор с тем же UUID не создаёт дубликат и не меняет уже отредактированную запись.
create function app_private.lead_api_create(p_id uuid,p_patch jsonb)
returns jsonb language plpgsql volatile set search_path=pg_catalog,pg_temp as $$
declare
  l public.franchise_lead;
  label text:=trim(p_patch->>'name');
  ig text:=nullif(p_patch->>'instagram','');
  fingerprint text:=encode(extensions.digest(convert_to(p_patch::text,'utf8'),'sha256'),'hex');
begin
  if p_id is null or p_patch is null or jsonb_typeof(p_patch)<>'object'
    or p_patch-array['name','phone','city','instagram','contact_via','status','column','note']<>'{}'
    or exists (select from jsonb_each(p_patch) e where jsonb_typeof(e.value)<>'string'
        and not (e.key in ('note','instagram') and e.value='null'::jsonb))
    or (coalesce(label,'')='' and ig is null) or length(label)>80
    or ig !~ '^[A-Za-z0-9_][A-Za-z0-9_.]{0,29}$' then perform app_private.fail('validation'); end if;
  perform pg_advisory_xact_lock(hashtextextended('lead-create:'||p_id::text,0));
  select * into l from public.franchise_lead where id=p_id;
  if found then
    if not exists (select from public.audit_event where entity_type='franchise_lead' and entity_id=p_id
      and action='lead.api.create' and diff->>'fingerprint'=fingerprint) then
      perform app_private.fail('idempotency-conflict');
    end if;
    return app_private.lead_api_card(l);
  end if;
  insert into public.franchise_lead(id,name,phone,phone_digits,city,instagram,contact_via,score,tier,source)
    values(p_id,coalesce(nullif(label,''),'@'||ig),'','','',ig,
      case when ig is not null then 'instagram' when coalesce(p_patch->>'phone','')<>'' then 'call' else 'other' end,
      0,'cold','manual');
  perform app_private.audit('lead.api.create','franchise_lead',p_id,null,jsonb_build_object('fingerprint',fingerprint));
  return app_private.lead_api_change(p_id,(select updated_at from public.franchise_lead where id=p_id),'edit',p_patch);
exception when unique_violation then perform app_private.fail('validation');
end $$;

-- Единственный внешний RPC. Анонимный ключ шлюза сам по себе прав не даёт.
-- Секрет интеграции поступает только в заголовке, не в URL или теле RPC.
create function public.lead_api_v1(p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp
set lock_timeout='1s' as $$
declare
  secret text:=nullif(current_setting('request.headers',true),'')::jsonb->>'x-bron-leads-key';
  a app_private.lead_api_access;
  action text:=p_request->>'action';
  ts timestamptz:=clock_timestamp();
  lid uuid;
  result jsonb;
begin
  if secret is null or secret !~ '^[0-9a-f]{64}$' then perform app_private.fail('unauthenticated'); end if;
  select * into a from app_private.lead_api_access where singleton
    and key_hash=extensions.digest(convert_to(secret,'utf8'),'sha256') for update;
  if not found or not app_private.lead_api_enabled(a) then perform app_private.fail('unauthenticated'); end if;
  if ts>=a.window_start+interval '1 minute' then a.hits:=0; a.window_start:=ts; end if;
  if a.hits>=120 then perform app_private.fail('rate-limited'); end if;
  update app_private.lead_api_access set hits=a.hits+1,window_start=a.window_start where singleton;
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  if p_request is null or jsonb_typeof(p_request)<>'object' or octet_length(p_request::text)>16384
      or action is null then perform app_private.fail('validation'); end if;
  if action='list' then
    if p_request-array['action','view','limit','after','after_id']<>'{}' then perform app_private.fail('validation'); end if;
    return app_private.lead_api_list(coalesce(p_request->>'view','active'),coalesce((p_request->>'limit')::int,50),
      (p_request->>'after')::timestamptz,(p_request->>'after_id')::uuid);
  end if;
  lid:=(p_request->>'id')::uuid;
  if lid is null or p_request-array['action','id','expected','patch']<>'{}' then perform app_private.fail('validation'); end if;
  if action='get' then
    result:=app_private.lead_api_get(lid);
    if result is null then perform app_private.fail('not-found'); end if;
    return result;
  elsif action='create' then
    return app_private.lead_api_create(lid,p_request->'patch');
  elsif action in ('edit','trash','restore') then
    return app_private.lead_api_change(lid,(p_request->>'expected')::timestamptz,action,coalesce(p_request->'patch','{}'));
  end if;
  perform app_private.fail('validation');
exception when data_exception then perform app_private.fail('validation');
end $$;

revoke execute on function app_private.lead_api_card(public.franchise_lead),
  app_private.lead_api_list(text,int,timestamptz,uuid), app_private.lead_api_get(uuid),
  app_private.lead_api_change(uuid,timestamptz,text,jsonb), app_private.lead_api_create(uuid,jsonb),
  app_private.lead_api_enabled(app_private.lead_api_access), public.lead_api_manage(text,text,uuid),
  public.lead_api_v1(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.lead_api_manage(text,text,uuid) to authenticated;
grant execute on function public.lead_api_v1(jsonb) to anon,authenticated;
insert into app_private.client_command(fn) values ('public.lead_api_manage(text,text,uuid)');
insert into app_private.anon_command(fn) values ('public.lead_api_v1(jsonb)');
