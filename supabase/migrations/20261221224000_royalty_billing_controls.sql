-- 5.5. Existing enrollments retain the same first month, payment button and term.
alter table app_private.royalty_invoice_pilot
  add column issue_mode text not null default 'automatic' check(issue_mode in ('automatic','manual','paused')),
  add column show_payment boolean not null default true,
  add column valid_days integer not null default 30 check(valid_days between 1 and 30),
  add column revision integer not null default 0,
  add column approval uuid,
  add column approved_month date,
  add column approved_minor text;
alter table app_private.royalty_invoice
  add column valid_until timestamptz,
  add column approval uuid;

-- Hold the term and manual authorization across ambiguous POST retries.
create function app_private.royalty_reserve_terms() returns trigger
language plpgsql set search_path=pg_catalog,app_private,pg_temp as $$
declare s app_private.royalty_invoice_pilot;
begin
  if new.status<>'preparing' or (tg_op='UPDATE' and old.status='preparing') then return new; end if;
  select * into s from app_private.royalty_invoice_pilot where partner_id=new.partner_id;
  if not found or (tg_op='INSERT' and new.valid_until is not null) then return new; end if;
  if s.revision>0 and (current_setting('bron.billing_revision',true) is distinct from s.revision::text
      or not s.show_payment or s.issue_mode='paused' or new.month<s.starts_month
      or (s.issue_mode='manual' and (s.approval is null or s.approved_month is distinct from new.month
        or s.approved_minor is distinct from new.amount_minor::text
        or (tg_op='UPDATE' and s.approval=old.approval)))) then
    raise exception 'billing-settings-changed';
  end if;
  new.approval:=s.approval;
  new.valid_until:=new.expires_at-interval '20 minutes'+s.valid_days*interval '24 hours';
  return new;
end $$;
revoke all on function app_private.royalty_reserve_terms() from public,anon,authenticated,service_role;
create trigger royalty_reserve_terms before insert or update of status on app_private.royalty_invoice
  for each row execute function app_private.royalty_reserve_terms();

-- Same first unfinished period as the checkout cycle.
create function app_private.royalty_billing_state(p_id uuid,p_start date) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  with dates as (
    select count(*) as sites, (least(app_private.current_month(),min(date_trunc('month',app_private.local_today(l.id))::date))
      -interval '1 month')::date as last_month from public.location l where l.partner_id=p_id
  ), due as (
    select m.day::date as month,l.debt_minor,i.status,i.approval,g.missing
    from dates d cross join lateral generate_series(p_start,d.last_month,interval '1 month') m(day)
    left join app_private.royalty_ledger(p_id) l on l.month=m.day::date and not l.is_open
    left join app_private.royalty_invoice i on i.partner_id=p_id and i.month=m.day::date
    cross join lateral (select exists(select from app_private.royalty_revenue_gaps(p_id,m.day::date)) as missing) g
    where d.sites>0 and (i.status is distinct from 'paid' or l.debt_minor>0) and (l.debt_minor>0 or g.missing)
    order by m.day limit 1
  ), contact as (
    select btrim(contact_email) as email from public.partner where id=p_id
  ), ready as (
    select coalesce(length(email)<=254 and length(split_part(email,'@',1)) between 1 and 64
      and email ~ '^[^@[:space:],;<>():\[\]"\\]+@[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$'
      and email !~* '(^\.|\.\.|\.@|\.local$)',false) as ok from contact
  )
  select jsonb_build_object('email_ready',r.ok,'sites',d.sites,'month',coalesce(i.month,w.month),
    'amount',coalesce(i.amount_minor,w.debt_minor)::text,'until',i.valid_until,
    'state',case when i.status='pending' then 'pending'
      when i.status='preparing' then case when i.expires_at>now() then 'preparing' else 'review' end
      when d.sites=0 then 'no_sites' when p_start>d.last_month then 'not_started'
      when w.missing then 'missing' when w.month is null then 'no_balance'
      when w.status='paid' or w.debt_minor<100 then 'review'
      when not r.ok then 'email' else 'ready' end,
    'queued',coalesce(s.approval is not null and s.approved_month=w.month and s.approved_minor=w.debt_minor::text
      and s.approval is distinct from w.approval and i.id is null,false))
  from dates d cross join ready r left join due w on true
  left join app_private.royalty_invoice_pilot s on s.partner_id=p_id
  left join lateral (select * from app_private.royalty_invoice where partner_id=p_id and status in ('preparing','pending')
    order by month limit 1) i on true
$$;
revoke all on function app_private.royalty_billing_state(uuid,date) from public,anon,authenticated,service_role;

create function public.royalty_billing() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('royalty.manage');
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'name',p.name,'revision',coalesce(s.revision,0),'enrolled',s.partner_id is not null,
    'settings',jsonb_build_object('mode',coalesce(s.issue_mode,'paused'),'start',coalesce(s.starts_month,app_private.current_month()),
      'visible',coalesce(s.show_payment,true),'days',coalesce(s.valid_days,30)),
    'bill',app_private.royalty_billing_state(p.id,coalesce(s.starts_month,app_private.current_month())),
    'history',coalesce(h.items,'[]'::jsonb)
  ) order by p.name,p.id),'[]'::jsonb)
    from public.partner p left join app_private.royalty_invoice_pilot s on s.partner_id=p.id
    left join lateral (
      select jsonb_agg(jsonb_build_object('at',a.at,'actor',u.full_name,'before',a.diff->'before',
        'after',a.diff->'after','issue',a.action='royalty.issue') order by a.id desc) items
      from (select * from public.audit_event where entity_type='royalty_billing' and entity_id=p.id order by id desc limit 10) a
      left join public.app_user u on u.id=a.actor_id
    ) h on true where p.status='active' and p.currency='RUB' and not p.is_demo);
end $$;

-- A preview never writes. Confirming rechecks the exact recipients, revisions and balances.
create function public.royalty_billing_change(p_changes jsonb,p_operation uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  uid uuid:=app_private.require_user(); receipt app_private.operation_receipt;
  item jsonb; pid uuid; s app_private.royalty_invoice_pilot; p public.partner;
  settings jsonb; prior jsonb; bill jsonb; answer jsonb:='[]'; issue boolean;
  mode text; first_month date; days integer; visible boolean;
begin
  perform app_private.require_perm('royalty.manage');
  if p_changes is null or jsonb_typeof(p_changes)<>'array' or jsonb_array_length(p_changes)=0
    or (select count(distinct value->>'id') from jsonb_array_elements(p_changes))<>jsonb_array_length(p_changes) then
    perform app_private.fail('validation','Выберите франчайзи без повторов.');
  end if;
  if p_operation is not null then
    perform pg_advisory_xact_lock(hashtextextended(uid::text||p_operation::text,0));
    select * into receipt from app_private.operation_receipt where user_id=uid and operation_id=p_operation;
    if found then
      if receipt.command<>'royalty_billing_change' or receipt.payload<>p_changes then
        perform app_private.fail('idempotency-conflict','Повтор с другими настройками.');
      end if;
      return receipt.result;
    end if;
  end if;
  for item in select value from jsonb_array_elements(p_changes) order by (value->>'id')::uuid loop
    pid:=(item->>'id')::uuid;
    if p_operation is not null then perform pg_advisory_xact_lock(hashtextextended('billing:'||pid::text,0)); end if;
    select * into p from public.partner where id=pid and status='active' and currency='RUB' and not is_demo;
    if not found then perform app_private.fail('forbidden','Доступны действующие рублёвые франчайзи.'); end if;
    select * into s from app_private.royalty_invoice_pilot where partner_id=pid;
    if (item->>'revision')::int is distinct from coalesce(s.revision,0) then
      perform app_private.fail('version-conflict','Настройки изменились. Откройте их ещё раз.');
    end if;
    prior:=jsonb_build_object('mode',coalesce(s.issue_mode,'paused'),'start',coalesce(s.starts_month,app_private.current_month()),
      'visible',coalesce(s.show_payment,true),'days',coalesce(s.valid_days,30));
    settings:=item->'settings';
    mode:=settings->>'mode'; first_month:=(settings->>'start')::date;
    days:=(settings->>'days')::int; visible:=(settings->>'visible')::boolean;
    issue:=coalesce((item->>'issue')::boolean,false);
    if mode is null or mode not in ('automatic','paused','manual') or first_month is null or not isfinite(first_month)
      or extract(day from first_month)<>1 or first_month<date '2000-01-01' or days is null or days not between 1 and 30
      or visible is null or settings<>jsonb_build_object('mode',mode,'start',first_month,'visible',visible,'days',days)
      or (issue and (mode<>'manual' or not visible)) then
      perform app_private.fail('validation','Проверьте режим, начало расчёта и срок от 1 до 30 суток.');
    end if;
    bill:=app_private.royalty_billing_state(pid,first_month);
    if p_operation is not null and (item->'bill' is distinct from bill or item->>'name' is distinct from p.name) then
      perform app_private.fail('version-conflict','Данные изменились. Проверьте получателей и суммы ещё раз.');
    end if;
    if (s.partner_id is null and ((bill->>'sites')::int=0 or mode='paused'))
      or (bill->>'state' in ('pending','preparing','review') and first_month is distinct from s.starts_month)
      or (issue and (bill->>'state'<>'ready' or (bill->>'queued')::boolean)) then
      perform app_private.fail('transition-not-allowed','Проверьте наличие точек, период и состояние счёта.');
    end if;
    answer:=answer||jsonb_build_array(jsonb_build_object('id',pid,'name',p.name,'revision',coalesce(s.revision,0),
      'settings',settings,'bill',bill,'issue',issue));
    if p_operation is null or (not issue and prior=settings) then continue; end if;
    insert into app_private.royalty_invoice_pilot(partner_id,starts_month,issue_mode,valid_days,show_payment,revision,
      approval,approved_month,approved_minor)
      values(pid,first_month,mode,days,visible,coalesce(s.revision,0)+1,
        case when issue then gen_random_uuid() end,case when issue then (bill->>'month')::date end,
        case when issue then bill->>'amount' end)
      on conflict(partner_id) do update set starts_month=excluded.starts_month,issue_mode=excluded.issue_mode,
        valid_days=excluded.valid_days,show_payment=excluded.show_payment,revision=excluded.revision,
        approval=excluded.approval,approved_month=excluded.approved_month,approved_minor=excluded.approved_minor;
    perform app_private.audit(case when issue then 'royalty.issue' else 'royalty.settings' end,
      'royalty_billing',pid,pid,jsonb_build_object('before',prior,'after',settings,'month',bill->'month','amount',bill->'amount'));
  end loop;
  if p_operation is not null then
    insert into app_private.operation_receipt(user_id,operation_id,command,payload,result)
      values(uid,p_operation,'royalty_billing_change',p_changes,answer);
  end if;
  return answer;
end $$;
revoke all on function public.royalty_billing(),public.royalty_billing_change(jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.royalty_billing(),public.royalty_billing_change(jsonb,uuid) to authenticated;
insert into app_private.client_command(fn) values ('public.royalty_billing()'),('public.royalty_billing_change(jsonb,uuid)');

create or replace function public.royalty_home() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  v_partners uuid[];
  v_partner uuid;
  v_start date;
  v_visible boolean;
  v_mode text;
  v_queued date;
  v_last date;
  v_period record;
  v_month date;
  v_missing record;
  v_invoice app_private.royalty_invoice;
  v_debt bigint;
begin
  perform app_private.require_user();
  select array_agg(distinct scope_id) into v_partners
    from app_private.active_assignments() where role = 'franchisee' and scope_id is not null;
  if v_partners is null then perform app_private.fail('forbidden', 'Роялти видит франчайзи'); end if;
  if cardinality(v_partners) <> 1 then return null; end if;
  v_partner := v_partners[1];
  perform app_private.require_perm('revenue.read', v_partner);

  select s.starts_month,s.issue_mode,s.approved_month,s.show_payment into v_start,v_mode,v_queued,v_visible
  from app_private.royalty_invoice_pilot s join public.partner p on p.id=s.partner_id
  where s.partner_id=v_partner and p.status='active' and p.currency='RUB' and not p.is_demo;
  if not found then return null; end if;

  select (least(app_private.current_month(), min(date_trunc('month', app_private.local_today(l.id))::date))
    - interval '1 month')::date into v_last from public.location l where l.partner_id=v_partner;

  -- Keep the first unfinished period visible if completion takes more than a month.
  for v_period in
    select period.day::date as month, g.debt_minor, i as invoice
    from generate_series(v_start, v_last, interval '1 month') period(day)
    left join app_private.royalty_ledger(v_partner) g on g.month=period.day::date
    left join app_private.royalty_invoice i on i.partner_id=v_partner and i.month=period.day::date
    where i.status is distinct from 'paid' or g.debt_minor > 0
    order by period.day
  loop
    v_month := v_period.month;
    v_debt := v_period.debt_minor;
    v_invoice := v_period.invoice;
    select g.location_id, g.day, count(*) over () as n into v_missing
    from app_private.royalty_revenue_gaps(v_partner, v_month) g
    order by g.day, g.location_id limit 1;
    if found then
      return jsonb_build_object('state','missing', 'month',v_month, 'missing_days',v_missing.n,
        'location_id',v_missing.location_id, 'day',v_missing.day);
    end if;

    if coalesce(v_debt,0) <= 0 then continue; end if;
    if not v_visible then return null; end if;
    if v_invoice.status is distinct from 'pending' and v_invoice.status is distinct from 'preparing'
       and (v_mode='paused' or (v_mode='manual' and v_queued is distinct from v_month)) then return null; end if;
    if v_invoice.id is null or
       (v_invoice.status='preparing' and v_invoice.expires_at > now() and v_invoice.amount_minor=v_debt) then
      return jsonb_build_object('state','preparing', 'month',v_month, 'amount_minor',v_debt::text);
    end if;
    if v_invoice.status='pending' and v_invoice.expires_at > now() and v_invoice.amount_minor=v_debt then
      return jsonb_build_object('state','pay', 'month',v_month, 'amount_minor',v_invoice.amount_minor::text,
        'payment_url',v_invoice.payment_url, 'expires_at',v_invoice.expires_at);
    end if;
    return jsonb_build_object('state','review', 'month',v_month, 'amount_minor',v_debt::text);
  end loop;
  return null;
end $$;
