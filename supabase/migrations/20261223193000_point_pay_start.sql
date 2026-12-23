create or replace function app_private.staff_custom_pay_validate(p_policy jsonb) returns void
language plpgsql immutable set search_path=pg_catalog,app_private,pg_temp as $$
declare config jsonb:=p_policy->'automatic'; staffing jsonb; band jsonb;
begin
  if p_policy is null then return; end if;
  if jsonb_typeof(p_policy) is distinct from 'object' or jsonb_typeof(p_policy->'name') is distinct from 'string'
    or length(p_policy->>'name') > 100 or p_policy->>'name' !~ '[^[:space:]]' then
    perform app_private.fail('validation','Проверьте название схемы оплаты');
  end if;
  if p_policy ? 'mode' then
    perform app_private.validate_fixed_scheme(p_policy);
    return;
  end if;
  if p_policy - array['name','floor_minor','tiers','automatic'] <> '{}'::jsonb then
    perform app_private.fail('validation','Проверьте поля схемы оплаты');
  end if;
  perform app_private.motivation_validate(p_policy);
  if exists(select 1 from jsonb_array_elements(p_policy->'tiers') x where x-array['from_minor','rate_bp','bonus_minor'] <> '{}'::jsonb) then
    perform app_private.fail('validation','Проверьте поля ступеней');
  end if;
  if config is null then return; end if;
  if jsonb_typeof(config) is distinct from 'object' or config-array['location_id','currency','staffing','source'] <> '{}'::jsonb
     or coalesce(config->>'currency','') not in ('RUB','TRY','KZT')
     or coalesce(config->>'source','') not in ('','history','starter')
     or coalesce(config->>'location_id','') !~ '^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$' then
    perform app_private.fail('validation','Проверьте точку и валюту автоматической схемы');
  end if;
  staffing:=config->'staffing';
  if jsonb_typeof(staffing) is distinct from 'object' or staffing-array['2','3'] <> '{}'::jsonb then
    perform app_private.fail('validation','Проверьте настройки расчёта на двух и трёх сотрудников');
  end if;
  for band in select value from jsonb_each(staffing) loop
    perform app_private.motivation_validate(jsonb_build_object('floor_minor',p_policy->'floor_minor','tiers',band));
    if exists(select 1 from jsonb_array_elements(band) x where x-array['from_minor','rate_bp','bonus_minor'] <> '{}'::jsonb) then
      perform app_private.fail('validation','Проверьте поля ступеней');
    end if;
  end loop;
end $$;

-- Monetary bands are multiples of one guaranteed shift. Rates are basis points.
-- Keep each ladder intact, including its bonuses. The starting rows for 1, 2 and
-- 3 staff retain the network defaults. The 50k band follows rule 3.4.1.
create function app_private.point_pay_quote(l public.location, cutoff date, local_floor bigint default null) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  guarantee bigint;
  observed numeric[];
  days int;
  has_sales boolean;
  source text;
  ladders jsonb;
begin
  -- A local guarantee anchors all monetary thresholds without mixing currencies.
  guarantee:=case when l.currency='RUB' then 100000
    when l.currency in ('TRY','KZT') then coalesce(local_floor,(
      select case when policy->'automatic'->>'currency'=l.currency then (policy->>'floor_minor')::bigint end
      from app_private.location_pay_policy_version where location_id=l.id and effective_from<=cutoff
      order by effective_from desc limit 1),
      case l.currency when 'TRY' then 240000 when 'KZT' then 1000000 end) end;
  if guarantee is null or guarantee not between 1 and 1176470588 then
    return jsonb_build_object('currency',l.currency,'sample_days',0,'policy',null);
  end if;
  -- Today's draft is excluded from a preview. The version for tomorrow uses
  -- today's report and is re-evaluated if it is corrected before midnight.
  select count(*),max(d.total)>0,percentile_disc(array[0.17,0.36,0.62,0.75,0.87,0.95])
    within group (order by d.total/guarantee)
    into days,has_sales,observed
  from (
    select sum(r.total_minor) total
    from public.daily_revenue r
    where r.location_id=l.id and r.currency=l.currency
      and r.day<cutoff
      and app_private.revenue_day_open(l.id,r.day)
      and not (l.closed_days @> r.day)
      and not exists(select 1 from app_private.revenue_day_off off_day where off_day.location_id=l.id and off_day.day=r.day)
    group by r.day order by r.day desc limit 15
  ) d;
  source:=case when days>=15 and has_sales then 'history' else 'starter' end;

  -- Compare the original network quantiles with actual lower bounds, excluding
  -- zero. Three-person ladders share only their first three nonzero boundaries.
  with profiles(n,priority,bounds,rates,bonuses) as (values
    (1,1,array[0,6,8,11,14,17,21],array[1400,1500,1700,1800,1800,1900,2000],array[0,0,0,0,200,200,300]),
    (1,2,array[0,4,6,9,11,14,17],array[1800,1900,2100,2200,2300,2300,2400],array[0,0,0,0,200,200,300]),
    (1,3,array[0,5,6,8,10,13,18],array[1700,1800,1900,2000,2200,2300,2500],array[0,0,0,0,200,200,300]),
    (1,4,array[0,5,7,10,12,15,18],array[1500,1600,1700,1800,1900,2000,2100],array[0,0,0,0,200,200,300]),
    (1,5,array[0,7,9,12,15,18,22],array[1400,1500,1700,1800,1800,1900,2000],array[0,0,0,0,200,200,300]),
    (1,6,array[0,8,10,13,16,19,23],array[1600,1700,1800,1900,1900,2000,2100],array[0,0,0,0,200,200,300]),
    (1,7,array[0,8,11,14,17,20,25],array[1400,1500,1700,1800,1800,1900,2000],array[0,0,0,0,200,200,300]),
    (1,8,array[0,8,11,14,18,21,26],array[1200,1300,1400,1500,1600,1700,1800],array[0,0,0,0,200,200,300]),
    (1,9,array[0,10,12,16,20,24,28],array[1300,1400,1500,1700,1700,1800,1800],array[0,0,0,0,200,200,300]),
    (2,1,array[0,35,45,55,65,75,85],array[600,700,800,900,1000,1000,1100],array[0,0,0,0,200,300,400]),
    (2,2,array[0,14,19,24,29,35,40],array[700,800,900,1000,1000,1100,1200],array[0,0,0,0,200,300,400]),
    (2,3,array[0,15,18,22,26,29,33],array[900,1000,1100,1200,1200,1300,1400],array[0,0,0,0,200,300,400]),
    (2,4,array[0,17,20,24,30,36,43],array[700,800,800,1000,1100,1100,1200],array[0,0,0,0,200,300,500]),
    (2,5,array[0,19,23,28,35,43,51],array[600,700,800,900,1000,1000,1100],array[0,0,0,0,200,300,500]),
    (2,6,array[0,20,24,28,32,36,40],array[700,800,900,1000,1100,1100,1200],array[0,0,0,0,200,300,300]),
    (3,1,array[0,50,60,68,75,82,90],array[500,550,650,650,700,700,750],array[0,0,0,200,300,500,600]),
    (3,2,array[0,35,45,50],array[500,600,700,800],array[0,0,0,0])
  ), closest as (
    select distinct on (n) * from profiles
    order by n,case when source='history' then
      (select sum(abs(observed[i]-bounds[i+1])) from generate_series(1,case n when 3 then 3 else 6 end) i)
      end,priority
  ), bands as (
    select n,jsonb_agg(jsonb_build_object('from_minor',bounds[i]*guarantee,
      'rate_bp',rates[i],'bonus_minor',round(bonuses[i]*guarantee/1000.0)::bigint) order by i) tiers
    from closest cross join lateral generate_subscripts(bounds,1) i group by n
  )
  select jsonb_object_agg(n,tiers) into ladders from bands;
  return jsonb_build_object('currency',l.currency,'reference_month_minor',guarantee*150,'sample_days',days,'policy',jsonb_build_object(
    'name','Автоматический расчёт','floor_minor',guarantee,'tiers',ladders->'1',
    'automatic',jsonb_build_object('location_id',l.id,'currency',l.currency,'staffing',ladders-'1','source',source)));
end $$;

revoke all on function app_private.point_pay_quote(public.location,date,bigint) from public,anon,authenticated,service_role;
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.point_pay_quote(public.location,date,bigint) to %I',trusted);
  end loop;
end $acl$;

create function public.automatic_pay_local_preview(p_location uuid,p_floor_minor bigint) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  if not app_private.has_perm('team.manage',l.partner_id)
    and not (app_private.has_perm('staff.pay_edit',l.partner_id) and app_private.staff_location_scope(l.id)) then
    perform app_private.fail('forbidden','Нет права менять условия оплаты точки');
  end if;
  if p_floor_minor is not null and (l.currency not in ('KZT','TRY') or p_floor_minor not between 1 and 1176470588) then
    perform app_private.fail('validation','Проверьте гарантию за смену');
  end if;
  return app_private.point_pay_quote(l,app_private.local_today(l.id),p_floor_minor);
end $$;
revoke all on function public.automatic_pay_local_preview(uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.automatic_pay_local_preview(uuid,bigint) to authenticated;
insert into app_private.client_command(fn) values ('public.automatic_pay_local_preview(uuid,bigint)');

create or replace function public.automatic_pay_preview(p_location uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
  select public.automatic_pay_local_preview(p_location,null)
$$;

create or replace function public.location_save(p_id uuid, p_partner uuid, p_name text, p_city text, p_address text,
  p_status text default 'active', p_opened_on date default null) returns uuid
language plpgsql security definer set search_path = public, app_private, pg_temp as $$
declare v_id uuid := coalesce(p_id, gen_random_uuid()); p public.partner; c public.country; opening boolean; l public.location;
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  select * into p from public.partner where id = p_partner;
  if not found then perform app_private.fail('not-found', 'Франчайзи не найден'); end if;
  if coalesce(trim(p_name), '') = '' or coalesce(trim(p_city), '') = '' then
    perform app_private.fail('validation', 'Укажите название точки и город', 'name');
  end if;
  if p_status not in ('active', 'closed') then perform app_private.fail('validation', 'Неверный статус', 'status'); end if;
  select * into c from public.country where code = p.country;
  opening:=p_status='active' and p_opened_on is not null and p.currency in ('RUB','TRY','KZT')
    and not exists(select 1 from public.location where id=v_id and opened_on is not null);
  insert into public.location(id, code, name, partner_id, city, address, timezone, currency, status, opened_on)
  values (v_id, 'L-' || upper(left(replace(v_id::text, '-', ''), 6)), trim(p_name), p_partner, trim(p_city), nullif(trim(p_address), ''),
          c.default_timezone, p.currency, p_status, p_opened_on)
  on conflict (id) do update set name = excluded.name, city = excluded.city, address = excluded.address,
    status = excluded.status, opened_on = excluded.opened_on, updated_at = now()
  where public.location.partner_id = p_partner;
  if found and opening and not exists(select 1 from app_private.location_pay_policy_version where location_id=v_id) then
    select * into l from public.location where id=v_id;
    perform app_private.location_pay_policy_store(v_id,app_private.point_pay_quote(l,p_opened_on)->'policy',
      null,null,p_opened_on,0);
  end if;
  perform app_private.audit(case when p_id is null then 'location.create' else 'location.update' end, 'location', v_id, p_partner,
    jsonb_build_object('name', p_name, 'status', p_status));
  return v_id;
end $$;

-- Revision marker lets us refresh tomorrow's automatic version after a correction
-- while shielding any replacement entered by a person, even on the same date.
alter table app_private.location_pay_policy_version add column generated_revision integer;

create function app_private.advance_point_pay() returns trigger
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location; today date; starts date; current_plan app_private.location_pay_policy_version;
  upcoming app_private.location_pay_policy_version; proposal jsonb; next_revision integer;
begin
  select * into l from public.location where id=new.location_id;
  if l.currency not in ('RUB','KZT','TRY') or l.status<>'active' then return new; end if;
  today:=app_private.local_today(l.id);
  if tg_table_name='work_shift' then
    -- Catch an existing starter with enough reports before the first shift of the day.
    if new.day<>today or exists(select 1 from public.work_shift w where w.location_id=l.id and w.day=today)
      then return new; end if;
    starts:=today;
  else
    if new.day>today then return new; end if;
    starts:=today+1;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||l.id,0));
  select * into current_plan from app_private.location_pay_policy_version
    where location_id=l.id and effective_from<starts order by effective_from desc limit 1;
  if current_plan.policy->'automatic'->>'source' is distinct from 'starter'
    then return new; end if;
  select * into upcoming from app_private.location_pay_policy_version
    where location_id=l.id and effective_from>=starts order by effective_from limit 1;
  if found and (upcoming.effective_from<>starts or starts<=today or
    upcoming.generated_revision is distinct from upcoming.revision) then return new; end if;
  proposal:=app_private.point_pay_quote(l,starts,(current_plan.policy->>'floor_minor')::bigint);
  if proposal->'policy'->'automatic'->>'source' is distinct from 'history' then
    -- A correction may remove the only positive amount from the sample.
    -- Never delete a version or roll back the optimistic revision counter.
    if upcoming.location_id is null then return new; end if;
    proposal:=jsonb_set(proposal,'{policy}',current_plan.policy);
  end if;
  if proposal->'policy'=upcoming.policy then return new; end if;
  perform app_private.staff_custom_pay_validate(proposal->'policy');
  select max(revision)+1 into next_revision from app_private.location_pay_policy_version where location_id=l.id;
  insert into app_private.location_pay_policy_version(location_id,effective_from,revision,generated_revision,policy)
    values(l.id,starts,next_revision,next_revision,proposal->'policy')
    on conflict(location_id,effective_from) do update set policy=excluded.policy,
      generated_revision=excluded.generated_revision,revision=excluded.revision;
  perform app_private.audit('staff.automatic_point_pay','location',l.id,l.partner_id,jsonb_build_object(
    'effective_from',starts,'revision',next_revision,'sample_days',proposal->'sample_days'));
  return new;
end $$;
revoke all on function app_private.advance_point_pay() from public,anon,authenticated,service_role;
create trigger z_pay_after_report after insert or update of cash_minor,card_minor,unallocated_minor on public.daily_revenue
  for each row execute function app_private.advance_point_pay();
create trigger pay_before_first_shift before insert on public.work_shift
  for each row execute function app_private.advance_point_pay();

-- Complete the two unassigned local-currency openings in the December inventory.
-- Skip any intervening assignment or shift. Never attach terms to past work.
do $openings$
declare point public.location; starts date; terms jsonb;
begin
  for point in select l.* from public.location l join public.partner p on p.id=l.partner_id
    where l.currency in ('TRY','KZT') and l.currency=p.currency and not l.is_demo and not p.is_demo
      and p.status='active' and l.status='active' and l.opened_on<=date '2026-12-23'
      and l.created_at<timestamptz '2026-12-23 23:00:00+03'
      and not exists(select 1 from app_private.location_pay_policy_version v where v.location_id=l.id)
    order by l.id for update of l
  loop
    starts:=(timestamptz '2026-12-23 23:00:00+03' at time zone point.timezone)::date;
    perform pg_advisory_xact_lock(hashtextextended('location-pay:'||point.id,0));
    if exists(select 1 from app_private.location_pay_policy_version v where v.location_id=point.id)
      or exists(select 1 from public.work_shift w where w.location_id=point.id and w.day>=starts)
      then continue; end if;
    terms:=app_private.point_pay_quote(point,starts)->'policy';
    if terms->'automatic'->>'source' is distinct from 'history' then continue; end if;
    perform app_private.staff_custom_pay_validate(terms);
    insert into app_private.location_pay_policy_version(location_id,effective_from,revision,policy)
      values(point.id,starts,1,terms);
    perform app_private.audit('staff.automatic_point_pay','location',point.id,point.partner_id,
      jsonb_build_object('effective_from',starts,'revision',1,'sample_days',15));
  end loop;
end $openings$;
