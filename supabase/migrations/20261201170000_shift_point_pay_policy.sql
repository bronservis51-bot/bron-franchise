-- Point terms and employee opt-in are independent dated timelines. A disabled
-- version is retained so it cannot make an earlier version effective again.
create table app_private.location_pay_policy_version (
  location_id uuid not null references public.location(id) on delete cascade,
  effective_from date not null check (isfinite(effective_from)),
  revision int not null check (revision>0),
  scheme_id uuid,
  scheme_version int,
  policy jsonb,
  primary key (location_id,effective_from)
);

create table app_private.staff_location_pay_version (
  employee_id uuid not null references public.staff_member(user_id) on delete cascade,
  effective_from date not null check (isfinite(effective_from)),
  revision int not null check (revision>0),
  enabled boolean not null,
  primary key (employee_id,effective_from)
);

alter table app_private.location_pay_policy_version enable row level security;
alter table app_private.staff_location_pay_version enable row level security;
revoke all on app_private.location_pay_policy_version, app_private.staff_location_pay_version from public,anon,authenticated,service_role;

create function public.location_pay_policy_list(p_partner uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('team.manage',p_partner);
  return coalesce((
    select jsonb_agg(jsonb_build_object('location_id',l.id,'location_name',l.name,'currency',l.currency,'today',clock.today,
      'revision',coalesce(versions.revision,0),'effective_from',current_terms.effective_from,'policy',current_terms.policy,
      'scheme_id',current_terms.scheme_id,'scheme_version',current_terms.scheme_version,
      'scheduled',coalesce(versions.scheduled,'[]'::jsonb)) order by l.name,l.id)
    from public.location l
    cross join lateral (select app_private.local_today(l.id) today) clock
    left join lateral (
      select effective_from,policy,scheme_id,scheme_version from app_private.location_pay_policy_version v
      where v.location_id=l.id and v.effective_from<=clock.today order by v.effective_from desc limit 1
    ) current_terms on true
    cross join lateral (
      select max(revision) revision, jsonb_agg(jsonb_build_object('effective_from',effective_from,'policy',policy,
        'scheme_id',scheme_id,'scheme_version',scheme_version) order by effective_from) filter (where effective_from>clock.today) scheduled
      from app_private.location_pay_policy_version where location_id=l.id
    ) versions
    where l.partner_id=p_partner and l.status='active'
  ),'[]'::jsonb);
end $$;

create function public.location_pay_policy_set(p_location uuid,p_scheme uuid,p_scheme_version int,
  p_effective_from date,p_expected_revision int) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location; effective date; current_revision int; snapshot jsonb;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  perform app_private.require_perm('team.manage',l.partner_id);
  perform app_private.require_partner_operational(l.partner_id);
  effective:=coalesce(p_effective_from,app_private.local_today(l.id));
  if l.status<>'active' or not isfinite(effective) or (p_scheme is null)<>(p_scheme_version is null) then
    perform app_private.fail('validation','Проверьте точку, схему оплаты и дату начала');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('location-pay:'||l.id,0));
  select coalesce(max(revision),0) into current_revision from app_private.location_pay_policy_version where location_id=l.id;
  if p_expected_revision is distinct from current_revision then
    perform app_private.fail('version-conflict','Условия точки уже изменились. Обновите список точек');
  end if;
  if p_scheme is not null then
    snapshot:=app_private.pay_scheme_snapshot(l.partner_id,p_scheme,p_scheme_version);
    if l.currency is distinct from (select currency from public.partner where id=l.partner_id)
      or (snapshot ? 'automatic' and not app_private.automatic_pay_is_configured(snapshot,l.id,l.currency,1)) then
      perform app_private.fail('validation','Схема оплаты настроена для другой точки или валюты');
    end if;
  end if;

  insert into app_private.location_pay_policy_version(location_id,effective_from,revision,scheme_id,scheme_version,policy)
    values(l.id,effective,current_revision+1,p_scheme,p_scheme_version,snapshot)
    on conflict (location_id,effective_from) do update set revision=excluded.revision,scheme_id=excluded.scheme_id,
      scheme_version=excluded.scheme_version,policy=excluded.policy;
  perform app_private.audit('staff.location_pay_policy','location',l.id,l.partner_id,
    jsonb_build_object('effective_from',effective,'scheme_id',p_scheme,'scheme_version',p_scheme_version,'revision',current_revision+1));
end $$;

create function public.staff_location_pay_set(p_partner uuid,p_user uuid,p_enabled boolean,
  p_effective_from date,p_expected_revision int) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare s public.staff_member; effective date; current_revision int;
begin
  perform app_private.require_user();
  if not (app_private.has_perm('staff.manage',p_partner) or app_private.has_perm('staff.pay_edit',p_partner)) then
    perform app_private.fail('forbidden','Нет права менять оплату сотрудников');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('team:'||p_user,0));
  select * into s from public.staff_member where user_id=p_user and partner_id=p_partner for update;
  if not found or not app_private.can_edit_staff_pay(s) then
    perform app_private.fail('forbidden','Нет доступа к оплате этого сотрудника');
  end if;
  perform app_private.require_partner_operational(p_partner);
  effective:=coalesce(p_effective_from,app_private.local_today(s.location_ids[1]));
  if p_enabled is null or effective is null or not isfinite(effective) then
    perform app_private.fail('validation','Проверьте способ оплаты и дату начала');
  end if;
  select coalesce(max(revision),0) into current_revision from app_private.staff_location_pay_version where employee_id=p_user;
  if p_expected_revision is distinct from current_revision then
    perform app_private.fail('version-conflict','Условия сотрудника уже изменились. Откройте карточку заново');
  end if;
  insert into app_private.staff_location_pay_version(employee_id,effective_from,revision,enabled)
    values(p_user,effective,current_revision+1,p_enabled)
    on conflict (employee_id,effective_from) do update set revision=excluded.revision,enabled=excluded.enabled;
  perform app_private.audit('staff.location_pay_mode','staff_member',p_user,p_partner,
    jsonb_build_object('effective_from',effective,'enabled',p_enabled,'revision',current_revision+1));
end $$;

create function app_private.staff_pay_policy_at_point(p_user uuid,p_location uuid,p_day date) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare point_terms app_private.location_pay_policy_version; employee_terms jsonb; fallback jsonb; point_mode boolean;
begin
  select v.enabled into point_mode from app_private.staff_location_pay_version v
    where v.employee_id=p_user and v.effective_from<=p_day order by v.effective_from desc limit 1;
  if point_mode then
    select v.* into point_terms from app_private.location_pay_policy_version v
    join public.location l on l.id=v.location_id
    join public.staff_member s on s.user_id=p_user and s.partner_id=l.partner_id
    where v.location_id=p_location and v.effective_from<=p_day order by v.effective_from desc limit 1;

    if point_terms.policy is not null then
      select terms into employee_terms from app_private.employee_pay_version
      where employee_id=p_user and effective_from<=p_day order by effective_from desc limit 1;
      if employee_terms->>'kind'='trainee' and p_day between (employee_terms->>'start')::date and (employee_terms->>'end')::date then
        point_terms.policy:=jsonb_set(point_terms.policy,
          case when point_terms.policy->>'mode'='legacy' then '{fee_minor}'::text[] else '{floor_minor}'::text[] end,
          employee_terms->'floor');
      end if;
      return point_terms.policy || jsonb_build_object('point_pay',jsonb_build_object('location_id',p_location,
        'effective_from',point_terms.effective_from,'scheme_id',point_terms.scheme_id,'scheme_version',point_terms.scheme_version));
    end if;
  end if;
  fallback:=app_private.staff_pay_policy(p_user,p_day);
  if point_mode and fallback ? 'automatic' and not coalesce(app_private.automatic_pay_is_configured(
    fallback,p_location,(select currency from public.location where id=p_location),1),false) then
    return fallback || '{"point_pay_error":"automatic_fallback_mismatch"}'::jsonb;
  end if;
  return fallback;
end $$;

revoke all on function app_private.staff_pay_policy_at_point(uuid,uuid,date), public.location_pay_policy_list(uuid),
  public.location_pay_policy_set(uuid,uuid,int,date,int), public.staff_location_pay_set(uuid,uuid,boolean,date,int)
  from public,anon,authenticated,service_role;
grant execute on function public.location_pay_policy_list(uuid), public.location_pay_policy_set(uuid,uuid,int,date,int),
  public.staff_location_pay_set(uuid,uuid,boolean,date,int) to authenticated;
insert into app_private.client_command(fn) values ('public.location_pay_policy_list(uuid)'),
  ('public.location_pay_policy_set(uuid,uuid,int,date,int)'), ('public.staff_location_pay_set(uuid,uuid,boolean,date,int)');

do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.staff_pay_policy_at_point(uuid,uuid,date) to %I',trusted);
    execute format('grant select,insert,update on app_private.location_pay_policy_version, app_private.staff_location_pay_version to %I',trusted);
    execute format('create policy %I on app_private.location_pay_policy_version to %I using (true) with check (true)',
      'trusted_writer_'||trusted,trusted);
    execute format('create policy %I on app_private.staff_location_pay_version to %I using (true) with check (true)',
      'trusted_writer_'||trusted,trusted);
  end loop;
end $acl$;


create or replace function app_private.shift_motivation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare claimed_point uuid; basis bigint; policy jsonb; declared bigint; staff_count integer; solo_shift uuid;
begin
  if tg_op='INSERT' then
    -- shift_store tries INSERT first. On conflict, the UPDATE trigger uses the
    -- saved terms and handles the actual state transition.
    if exists (
      select 1 from public.work_shift w where w.employee_id=new.employee_id and w.location_id=new.location_id and w.day=new.day
      for key share
    ) then
      return new;
    end if;
    new.pay_policy:=app_private.staff_pay_policy_at_point(new.employee_id,new.location_id,new.day);
    if new.pay_policy ? 'point_pay_error' then
      perform app_private.fail('validation','На точке нет действующей схемы оплаты, а личный автоматический расчёт настроен для другой точки. Руководителю нужно назначить схему точки или обновить личные условия.');
    end if;
  else
    new.pay_policy:=old.pay_policy;
    if old.status='closed' then
      new.counts_as_exit:=old.counts_as_exit;
      if (new.cash_minor,new.card_minor) is not distinct from (old.cash_minor,old.card_minor)
        and not coalesce(old.pay_policy ? 'automatic',false) then
        new.earned_minor:=old.earned_minor;
        new.rate_bp:=old.rate_bp;
        new.shift_fee_minor:=old.shift_fee_minor;
        return new;
      end if;
    end if;
  end if;
  if new.status<>'closed' then return new; end if;
  if tg_op='INSERT' or old.status<>'closed' then
    -- INSERT ... ON CONFLICT returns the winner, including when concurrent
    -- reports arrived through different point or supervisor entry points.
    insert into app_private.employee_daily_exit as e(employee_id,day,location_id) values(new.employee_id,new.day,new.location_id)
      on conflict(employee_id,day) do update set location_id=e.location_id
      returning location_id into claimed_point;
    new.counts_as_exit:=claimed_point=new.location_id;
    if not new.counts_as_exit then
      if new.pay_policy is null then
        new.pay_policy:=jsonb_build_object('mode','legacy','rate_bp',coalesce(new.rate_bp,0),'fee_minor',0);
      else new.pay_policy:=app_private.pay_without_exit(new.pay_policy); end if;
    end if;
  end if;
  basis:=new.cash_minor+new.card_minor;
  policy:=new.pay_policy;
  if policy ? 'automatic' then
    -- The only unattended confirmation is today's sole assigned cashier at
    -- this point, using a single complete shift or a reconciled day declaration.
    if (tg_op='INSERT' or old.status<>'closed') and policy->'automatic'->>'location_id'=new.location_id::text
       and new.day=app_private.local_today(new.location_id)
       and (select array_agg(s.user_id) from public.staff_member s where s.partner_id=new.partner_id
          and s.active and new.location_id=any(s.location_ids)) = array[new.employee_id]
       and not exists(select 1 from public.work_shift w where w.location_id=new.location_id
          and w.day=new.day and w.employee_id<>new.employee_id) then
      select reported_total_minor into declared from public.daily_revenue r
      where r.location_id=new.location_id and r.day=new.day and r.employee_id is null;
      if declared is not null or not found then
        select id into solo_shift from public.work_shift where location_id=new.location_id
          and day=new.day and employee_id=new.employee_id;
        insert into app_private.automatic_pay_basis(employee_id,location_id,day,total_minor,staff_count,roster_hash)
          values(new.employee_id,new.location_id,new.day,greatest(basis,declared),1,md5(coalesce(solo_shift,new.id)::text))
          on conflict(location_id,day,employee_id) do nothing;
      end if;
    end if;
    select b.total_minor,b.staff_count into basis,staff_count
      from app_private.automatic_pay_basis b
      where b.location_id=new.location_id and b.day=new.day and b.employee_id=new.employee_id;
    policy:=app_private.automatic_pay_for_staff(policy,staff_count);
    if basis is null or policy is null then
      new.earned_minor:=null;
      new.rate_bp:=null;
      new.shift_fee_minor:=null;
      return new;
    end if;
  end if;
  if new.pay_policy->>'mode'='legacy' then
    new.rate_bp:=(new.pay_policy->>'rate_bp')::integer;
    if new.pay_policy ? 'rate_tiers' then
      select (tier->>'rate_bp')::integer into new.rate_bp
      from jsonb_array_elements(new.pay_policy->'rate_tiers') tier
      where (tier->>'from_minor')::bigint<=basis
      order by (tier->>'from_minor')::bigint desc limit 1;
    end if;
    new.shift_fee_minor:=(new.pay_policy->>'fee_minor')::bigint;
    new.earned_minor:=app_private.shift_pay(new.cash_minor+new.card_minor,new.rate_bp,new.shift_fee_minor);
  elsif new.pay_policy is not null then
    new.earned_minor:=app_private.motivation_pay(basis,policy);
    select (x->>'rate_bp')::int into new.rate_bp from jsonb_array_elements(policy->'tiers') x
      where (x->>'from_minor')::bigint<=basis order by (x->>'from_minor')::bigint desc limit 1;
    new.shift_fee_minor:=(new.pay_policy->>'floor_minor')::bigint;
  end if;
  return new;
end $$;

create or replace function public.staff_home(p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = public, app_private, pg_temp as $$
declare v_user uuid := app_private.require_user(); s public.staff_member; v_month date; v_today date;
begin
  s := app_private.my_staff();
  v_today := app_private.local_today(s.location_ids[1]);
  v_month := date_trunc('month', coalesce(p_month, v_today))::date;
  return jsonb_build_object(
    'month', v_month, 'today', v_today,
    'rate_bp', s.rate_bp, 'shift_fee_minor', s.shift_fee_minor, 'use_partner_motivation',s.use_partner_motivation, 'employee_kind',s.employee_kind,'internship_from',s.internship_from,'internship_until',s.internship_until,'internship_floor_minor',s.internship_floor_minor,'learning_enabled',s.learning_enabled,'pay_policy',app_private.staff_pay_policy(s.user_id,v_today),
    'partner_name', (select name from public.partner where id = s.partner_id),
    'open_shift', (select to_jsonb(w) || jsonb_build_object('location_name', l.name, 'currency', l.currency, 'pay_policy',app_private.pay_at_point(v_user,l.id,w.day,w.pay_policy))
                   from public.work_shift w join public.location l on l.id = w.location_id where w.employee_id = v_user and w.status = 'open'),
    -- Reminders describe the assigned point; correction links contain only this employee’s shifts.
    'locations', coalesce((select jsonb_agg(jsonb_build_object('location_id', l.id, 'location_name', l.name, 'currency', l.currency,
        'today', app_private.local_today(l.id), 'opened_on', least(l.opened_on,l.first_opened_on),
        'awaiting_opening_date', app_private.point_awaits_opening_date(l, app_private.local_today(l.id)),
        'missing_count', gaps.days, 'missing_periods', gaps.periods,
        'recent_corrections', coalesce((select jsonb_agg(to_jsonb(w) order by w.closed_at desc)
          from public.work_shift w where w.employee_id=v_user and w.location_id=l.id and w.status='closed'
            and w.day < calendar.today - 1 and w.closed_at > now() - interval '5 minutes'), '[]'::jsonb),
        'days_off', coalesce((select jsonb_agg(unavailable.day order by unavailable.day) from (
          select d.day from app_private.revenue_day_off d where d.location_id = l.id
            and (d.day between calendar.today - 1 and calendar.today
              or (d.day >= v_month and d.day < v_month + interval '1 month'))
          union
          select day::date from unnest(l.closed_days * datemultirange(
              daterange(v_month,(v_month + interval '1 month')::date),
              daterange(calendar.today - 1,calendar.today + 1))) closure
            cross join lateral generate_series(lower(closure),upper(closure) - 1,interval '1 day') day
        ) unavailable), '[]'::jsonb),
        'pay_today', app_private.pay_at_point(v_user,l.id,app_private.local_today(l.id),app_private.staff_pay_policy_at_point(v_user,l.id,app_private.local_today(l.id))),
        'pay_yesterday', app_private.pay_at_point(v_user,l.id,app_private.local_today(l.id) - 1,app_private.staff_pay_policy_at_point(v_user,l.id,app_private.local_today(l.id) - 1)),
        'my_today', (select to_jsonb(w) from public.work_shift w where w.employee_id = v_user and w.location_id = l.id and w.day = app_private.local_today(l.id)),
        'my_yesterday', (select to_jsonb(w) from public.work_shift w where w.employee_id = v_user and w.location_id = l.id and w.day = app_private.local_today(l.id) - 1))
        order by l.name)
      from public.location l
      cross join lateral (select app_private.local_today(l.id) as today) calendar
      cross join lateral (
        -- For an undated legacy point use recorded activity and the current reporting month.
        select case when app_private.point_awaits_opening_date(l, calendar.today) then calendar.today
          else least(calendar.today, coalesce(least(l.opened_on,l.first_opened_on), least(date_trunc('month', calendar.today)::date,
            (select min(r.day) from public.daily_revenue r where r.location_id=l.id),
            (select min(w.day) from public.work_shift w where w.location_id=l.id)))) end as start_day
      ) bounds
      cross join lateral (
        -- Subtract reported and explicitly closed dates as ranges. Large gaps stay compact.
        select datemultirange(daterange(bounds.start_day, calendar.today, '[)'))
          - coalesce(range_agg(daterange(reported.day, reported.day + 1, '[)')), '{}'::datemultirange) as missing
        from (
          select r.day from public.daily_revenue r where r.location_id=l.id and r.day >= bounds.start_day and r.day < calendar.today
          union all
          select d.day from app_private.revenue_day_off d where d.location_id=l.id and d.day >= bounds.start_day and d.day < calendar.today
        ) reported
      ) outstanding
      cross join lateral (
        select coalesce(sum(upper(gap) - lower(gap)),0) as days,
          coalesce(jsonb_agg(jsonb_build_object('from',lower(gap),'until',upper(gap) - 1) order by lower(gap)), '[]'::jsonb) as periods
        from unnest(outstanding.missing - l.closed_days) gap
      ) gaps
      where l.partner_id=s.partner_id and l.id = any(s.location_ids) and l.status = 'active'), '[]'::jsonb),
    'month_earned_minor', (select coalesce(sum(earned_minor), 0) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'month_revenue_minor', (select coalesce(sum(total_minor), 0) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'month_shifts', (select count(*) filter (where counts_as_exit) from public.work_shift where employee_id = v_user and status = 'closed'
      and day >= v_month and day < v_month + interval '1 month'),
    'currency', (select currency from public.partner where id = s.partner_id),
    'shifts', coalesce((select jsonb_agg(to_jsonb(w) || jsonb_build_object('location_name', l.name) order by w.day desc, w.opened_at desc)
      from public.work_shift w join public.location l on l.id = w.location_id
      where w.employee_id = v_user and w.status = 'closed' and w.day >= v_month and w.day < v_month + interval '1 month'), '[]'::jsonb));
end $$;

create or replace function app_private.staff_pay_details(s public.staff_member) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  with clock as (select app_private.local_today(s.location_ids[1]) as today),
  effective as (
    select v.terms from app_private.employee_pay_version v,clock
    where v.employee_id=s.user_id and v.effective_from<=today order by v.effective_from desc limit 1
  )
  select jsonb_build_object('rate_bp',s.rate_bp,'shift_fee_minor',s.shift_fee_minor,
    'custom_pay',s.custom_pay,'use_partner_motivation',s.use_partner_motivation,
    'pay_revision',s.pay_revision,'pay_effective_from',s.pay_effective_from,'internship_from',s.internship_from,
    'internship_until',s.internship_until,'internship_floor_minor',s.internship_floor_minor,
    'pay_current_common',coalesce((e.terms->>'partner')::boolean,true) or
      coalesce(e.terms->>'kind'='trainee' and today between (e.terms->>'start')::date and (e.terms->>'end')::date,false),
    'pay_current_trainee_floor',case when e.terms->>'kind'='trainee' and today between (e.terms->>'start')::date and (e.terms->>'end')::date then e.terms->'floor' end,
    'pay_policy',app_private.staff_pay_policy(s.user_id,today),
    'pay_scheduled',coalesce((select jsonb_agg(jsonb_build_object('effective_from',v.effective_from,
      'common',(v.terms->>'partner')::boolean,
      'name',case when (v.terms->>'partner')::boolean then app_private.team_pay_on(s.partner_id,v.effective_from)->>'name' else v.terms->'custom'->>'name' end,
      'label',case when (v.terms->>'partner')::boolean then 'Общая схема' when v.terms->'custom'->>'name' is not null then v.terms->'custom'->>'name' else 'Фикс + процент' end)
      order by v.effective_from) from app_private.employee_pay_version v where v.employee_id=s.user_id and v.effective_from>today),'[]'::jsonb),
    'location_pay',jsonb_build_object('today',today,'enabled',coalesce(current_mode.enabled,false),
      'effective_from',current_mode.effective_from,'revision',coalesce(modes.revision,0),'scheduled',coalesce(modes.scheduled,'[]'::jsonb)))
  from clock
  left join effective e on true
  left join lateral (
    select enabled,effective_from from app_private.staff_location_pay_version
    where employee_id=s.user_id and effective_from<=today order by effective_from desc limit 1
  ) current_mode on true
  cross join lateral (
    select max(revision) revision,jsonb_agg(jsonb_build_object('effective_from',effective_from,'enabled',enabled)
      order by effective_from) filter (where effective_from>today) scheduled
    from app_private.staff_location_pay_version where employee_id=s.user_id
  ) modes
$$;
