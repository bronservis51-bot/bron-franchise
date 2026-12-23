-- 3.1, 3.4, 4.1: only the cashier's shift posts sales. A colleague records attendance.
alter table public.work_shift add column shared_till boolean not null default false,
  add constraint shared_till_has_no_sales check (not shared_till or
    (status='closed' and cash_minor=0 and card_minor=0 and return_minor=0));

-- Correcting a closed legacy shift preserves its original close time, if known.
create or replace function app_private.shift_store(p_location public.location, p_employee uuid, p_day date, p_cash bigint, p_card bigint, p_comment text)
returns public.work_shift
language plpgsql security definer set search_path = public, app_private, pg_temp as $$
declare s public.staff_member; w public.work_shift; joining boolean := false;
begin
  perform app_private.revenue_day_lock(p_location.id,p_day);
  select * into s from public.staff_member where user_id = p_employee and partner_id = p_location.partner_id;
  if not found then perform app_private.fail('validation', 'Это не сотрудник этого франчайзи', 'employee'); end if;
  -- Serialize first posts, including old clients, retries and the return-aware RPC.
  -- Corrections of pre-existing split shifts retain their original semantics.
  select * into w from public.work_shift where employee_id=p_employee and location_id=p_location.id and day=p_day;
  if w.shared_till then
    perform app_private.fail('version-conflict','Касса внесена в другой смене. Исправьте исходную запись');
  end if;
  if w.status is distinct from 'closed' then
    joining := exists(select 1 from public.work_shift other where other.location_id=p_location.id
      and other.day=p_day and other.status='closed' and other.employee_id<>p_employee);
    if joining then
      if p_cash<>0 or p_card<>0 then
        perform app_private.fail('version-conflict','Касса уже внесена. Обновите смену и закройте её без повторного ввода выручки');
      end if;
      if p_employee=auth.uid() and p_day<>app_private.local_today(p_location.id) then
        perform app_private.fail('period-locked','Отметить выход с общей кассой можно только до конца рабочего дня');
      end if;
    end if;
  end if;
  insert into public.work_shift(shared_till,partner_id, location_id, employee_id, day, status, opened_at, closed_at, cash_minor, card_minor, comment,
    rate_bp, shift_fee_minor, earned_minor)
  values (joining, p_location.partner_id, p_location.id, p_employee, p_day, 'closed', now(), now(), p_cash, p_card, nullif(trim(p_comment), ''),
    s.rate_bp, s.shift_fee_minor, app_private.shift_pay(p_cash + p_card, s.rate_bp, s.shift_fee_minor))
  on conflict (employee_id, location_id, day) do update set status = 'closed', shared_till = excluded.shared_till,
    closed_at = case when public.work_shift.status = 'closed' then public.work_shift.closed_at
      else coalesce(public.work_shift.closed_at, now()) end,
    cash_minor = excluded.cash_minor, card_minor = excluded.card_minor, comment = excluded.comment,
    rate_bp = coalesce(public.work_shift.rate_bp, excluded.rate_bp), shift_fee_minor = coalesce(public.work_shift.shift_fee_minor, excluded.shift_fee_minor),
    earned_minor = app_private.shift_pay(excluded.cash_minor + excluded.card_minor, coalesce(public.work_shift.rate_bp, excluded.rate_bp),
      coalesce(public.work_shift.shift_fee_minor, excluded.shift_fee_minor))
  returning * into w;
  if joining then return w; end if;
  insert into public.daily_revenue(location_id, partner_id, day, currency, cash_minor, card_minor, comment, entered_by, employee_id)
  values (p_location.id, p_location.partner_id, p_day, p_location.currency, p_cash, p_card, nullif(trim(p_comment), ''), auth.uid(), p_employee)
  on conflict (location_id, day, employee_id) do update set cash_minor = excluded.cash_minor, card_minor = excluded.card_minor,
    comment = excluded.comment, entered_by = excluded.entered_by, updated_at = now(), revision = public.daily_revenue.revision + 1;
  return w;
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
    'employee_kind',s.employee_kind,'internship_from',s.internship_from,'internship_until',s.internship_until,'learning_enabled',s.learning_enabled,
    'partner_name', (select name from public.partner where id = s.partner_id),
    'open_shift', (select to_jsonb(w) || jsonb_build_object('location_name', l.name, 'currency', l.currency, 'pay_policy',app_private.pay_at_point(v_user,l.id,w.day,w.pay_policy))
                   from public.work_shift w join public.location l on l.id = w.location_id where w.employee_id = v_user and w.status = 'open'),
    -- Reminders describe the assigned point; correction links contain only this employee’s shifts.
    'locations', coalesce((select jsonb_agg(jsonb_build_object('location_id', l.id, 'location_name', l.name, 'currency', l.currency,
        'today', app_private.local_today(l.id), 'opened_on', least(l.opened_on,l.first_opened_on),
        'awaiting_opening_date', app_private.point_awaits_opening_date(l, app_private.local_today(l.id)),
        'till_reported', team.n > 0,
        'till_estimate_minor', (select app_private.motivation_pay(
          (select sum(r.total_minor)::bigint from public.daily_revenue r
           where r.location_id=l.id and r.day=calendar.today and r.currency=l.currency),
          app_private.automatic_pay_for_staff(mine.pay_policy,team.n))
          from public.work_shift mine where mine.employee_id=v_user and mine.location_id=l.id
            and mine.day=calendar.today and mine.status='closed' and mine.earned_minor is null
            and mine.pay_policy ? 'automatic'
            and app_private.automatic_pay_is_configured(mine.pay_policy,l.id,l.currency,team.n)),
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
        select count(*)::int n from public.work_shift member
        where member.location_id=l.id and member.day=calendar.today and member.status='closed'
      ) team
      cross join lateral (
        -- For an undated legacy point use recorded activity and the current reporting month.
        select case when app_private.point_awaits_opening_date(l, calendar.today) then calendar.today
          else least(calendar.today, greatest(l.revenue_required_from, coalesce(least(l.opened_on,l.first_opened_on), least(date_trunc('month', calendar.today)::date,
            (select min(r.day) from public.daily_revenue r where r.location_id=l.id),
            (select min(w.day) from public.work_shift w where w.location_id=l.id))))) end as start_day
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

create or replace function app_private.shift_motivation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare claimed_point uuid; basis bigint; policy jsonb; declared bigint; staff_count integer; solo_shift uuid;
  requested_policy jsonb; attached boolean:=false;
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
    perform pg_advisory_xact_lock(hashtextextended('location-pay:'||new.location_id,0));
    new.pay_policy:=app_private.staff_pay_policy_at_point(new.employee_id,new.location_id,new.day);
  else
    requested_policy:=new.pay_policy;
    new.pay_policy:=old.pay_policy;
    if old.pay_policy->>'point_pay_error'='missing_scheme' and new.status='closed' then
      if old.status<>'closed' then
        perform pg_advisory_xact_lock(hashtextextended('location-pay:'||new.location_id,0));
        new.pay_policy:=app_private.staff_pay_policy_at_point(new.employee_id,new.location_id,new.day);
      elsif requested_policy is distinct from old.pay_policy then
        -- A point assignment may attach the effective policy to an unpriced shift.
        policy:=app_private.staff_pay_policy_at_point(new.employee_id,new.location_id,new.day);
        if policy ? 'point_pay' and requested_policy=policy then
          new.pay_policy:=case when old.counts_as_exit then policy else app_private.pay_without_exit(policy) end;
          attached:=true;
        end if;
      end if;
    end if;
    if old.status='closed' then
      new.counts_as_exit:=old.counts_as_exit;
      if not attached and not new.shared_till and (new.cash_minor,new.card_minor) is not distinct from (old.cash_minor,old.card_minor)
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
  if new.pay_policy->>'point_pay_error'='missing_scheme' then
    new.earned_minor:=null;
    new.rate_bp:=null;
    new.shift_fee_minor:=null;
    return new;
  end if;
  basis:=new.cash_minor+new.card_minor;
  if new.shared_till and not (new.pay_policy ? 'automatic') then
    select sum(total_minor)::bigint into basis from public.daily_revenue where location_id=new.location_id and day=new.day and employee_id is not null;
    if basis is null then perform app_private.fail('version-conflict','Касса не найдена. Обновите смену'); end if;
  end if;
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
    new.earned_minor:=app_private.shift_pay(basis,new.rate_bp,new.shift_fee_minor);
  elsif new.pay_policy is not null then
    new.earned_minor:=app_private.motivation_pay(basis,policy);
    select (x->>'rate_bp')::int into new.rate_bp from jsonb_array_elements(policy->'tiers') x
      where (x->>'from_minor')::bigint<=basis order by (x->>'from_minor')::bigint desc limit 1;
    new.shift_fee_minor:=(new.pay_policy->>'floor_minor')::bigint;
  end if;
  return new;
end $$;

-- Refresh the saved manual terms of all participants when the reported sales change.
-- No shift writes a second revenue row, including during a correction.
create function app_private.shift_refresh_shared_pay() returns trigger
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  if tg_op='UPDATE' and new.total_minor is not distinct from old.total_minor then return null; end if;
  if new.employee_id is null then return null; end if;
  update public.work_shift w set earned_minor=w.earned_minor
    where w.location_id=new.location_id and w.day=new.day
      and w.shared_till and not (w.pay_policy ? 'automatic') and w.pay_policy ? 'point_pay';
  return null;
end $$;
revoke all on function app_private.shift_refresh_shared_pay() from public,anon,authenticated,service_role;
create trigger shared_pay_refresh after insert or update on public.daily_revenue
  for each row execute function app_private.shift_refresh_shared_pay();

create or replace function app_private.payroll_recalculation_rows(p_point public.location,p_from date,p_through date,p_proposed jsonb)
returns table(shift_id uuid,revision bigint,employee text,day date,before_minor bigint,after_minor bigint,
  basis_minor bigint,staff_count integer,roster_hash text,rate_bp integer,base_pay_minor bigint,
  bonus_minor bigint,pay_mode text,policy jsonb,blocked text)
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select w.id,w.revision,u.full_name,w.day,w.earned_minor,calc.earned_minor,basis.total,attendance.staff_count,
    attendance.roster_hash,calc.rate_bp,calc.base_pay_minor,calc.bonus_minor,calc.pay_mode,terms.policy,
    case when calc.earned_minor is null then 'automatic_basis' end
  from public.work_shift w
  join public.app_user u on u.id=w.employee_id
  cross join lateral (
    select coalesce(p_proposed,app_private.staff_pay_policy_at_point(w.employee_id,w.location_id,w.day)) as chosen
  ) chosen
  cross join lateral (
    select case when w.counts_as_exit then chosen.chosen else app_private.pay_without_exit(chosen.chosen) end as policy
  ) terms
  left join lateral (
    select count(*) filter(where s.status='closed')::integer as staff_count,
      bool_or(s.status='open') as has_open,
      md5(string_agg(s.id::text,',' order by s.id) filter(where s.status='closed')) as roster_hash
    from public.work_shift s where s.location_id=w.location_id and s.day=w.day
  ) attendance on terms.policy ? 'automatic'
  cross join lateral (
    select case when not (terms.policy ? 'automatic') then case when w.shared_till then
      (select sum(r.total_minor)::bigint from public.daily_revenue r where r.location_id=w.location_id and r.day=w.day and r.employee_id is not null)
      else w.total_minor end
      when not attendance.has_open and app_private.automatic_pay_is_configured(terms.policy,w.location_id,p_point.currency,attendance.staff_count)
      then (select sum(r.total_minor)::bigint from public.daily_revenue r
        where r.location_id=w.location_id and r.day=w.day and r.currency=p_point.currency) end as total
  ) basis
  left join lateral app_private.shift_pay_components(terms.policy,basis.total,attendance.staff_count) calc on true
  where w.partner_id=p_point.partner_id and w.location_id=p_point.id and w.status='closed'
    and w.day between p_from and p_through and app_private.can_manage_user(w.employee_id)
    and terms.policy ? 'point_pay'
    and ((w.pay_policy-array['point_pay','name']) is distinct from (terms.policy-array['point_pay','name'])
      or (calc.earned_minor is not null and w.earned_minor is distinct from calc.earned_minor))
$$;

create or replace function app_private.shift_pay_statement(p_shift public.work_shift) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select jsonb_build_object('currency',l.currency,'mode',calc.pay_mode,
    'effective_from',p_shift.pay_policy->'point_pay'->>'effective_from','basis_minor',basis.total,
    'rate_bp',calc.rate_bp,'base_pay_minor',calc.base_pay_minor,'bonus_minor',calc.bonus_minor,
    'corrections',coalesce((select jsonb_agg(jsonb_build_object('at',c.created_at,'reason',c.reason,
      'author',a.full_name,'before_minor',c.before_minor,'after_minor',c.after_minor,
      'prior_payment',c.prior_payment) order by c.source_revision desc)
      from app_private.shift_pay_correction c join public.app_user a on a.id=c.actor_id where c.shift_id=p_shift.id),'[]'))
  from public.location l
  left join app_private.automatic_pay_basis confirmed on (confirmed.employee_id,confirmed.location_id,confirmed.day)=
    (p_shift.employee_id,p_shift.location_id,p_shift.day) and p_shift.pay_policy ? 'automatic'
  cross join lateral (select case when p_shift.pay_policy ? 'automatic' then confirmed.total_minor
    when p_shift.shared_till then (select sum(r.total_minor)::bigint from public.daily_revenue r
      where r.location_id=p_shift.location_id and r.day=p_shift.day and r.employee_id is not null) else p_shift.total_minor end total) basis
  left join lateral app_private.shift_pay_components(p_shift.pay_policy,basis.total,confirmed.staff_count,
    p_shift.rate_bp,p_shift.shift_fee_minor) calc on true
  where l.id=p_shift.location_id
$$;

create or replace function public.staff_list(p_partner uuid,p_month date) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare v_month date := date_trunc('month',p_month)::date; may_view boolean;
begin
  perform app_private.require_user();
  if not app_private.has_perm('staff.manage',p_partner) then
    may_view := app_private.has_perm('staff.view',p_partner);
    if not (may_view or app_private.has_perm('staff.pay_edit',p_partner)) then
      perform app_private.fail('forbidden','Нет доступа к списку сотрудников');
    end if;
    return coalesce((select jsonb_agg(jsonb_build_object(
      'user_id',s.user_id,'full_name',u.full_name,'phone','','active',s.active,'can_manage',false,
      'location_ids',(select coalesce(jsonb_agg(x),'[]') from unnest(s.location_ids) x where app_private.staff_location_scope(x)),
      'location_names',(select coalesce(jsonb_agg(l.name order by l.name),'[]') from public.location l
        where l.id=any(s.location_ids) and app_private.staff_location_scope(l.id)),
      'position',case when s.manager_enabled then 'manager' when s.employee_kind='trainee' then 'trainee' else 'sales_manager' end,
      'is_manager',s.manager_enabled,'employee_kind',s.employee_kind,
      'internship_completed',s.employee_kind='trainee' and s.internship_until<app_private.local_today(s.location_ids[1]),
      'month_shifts',0,'month_revenue_minor',0,'month_earned_minor',0,'shifts','[]'::jsonb,'open_shift',null
    ) order by s.active desc,u.full_name)
      from public.staff_member s join public.app_user u on u.id=s.user_id
      where s.partner_id=p_partner and app_private.staff_member_scope(s.user_id)
        and (may_view or app_private.can_edit_staff_pay(s))), '[]'::jsonb);
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object(
    'user_id',s.user_id,'full_name',u.full_name,'phone',s.phone,'active',s.active,
    'position',case when s.manager_enabled then 'manager' when s.employee_kind='trainee' then 'trainee' else 'sales_manager' end,
    'access',app_private.staff_access_flags(s),'can_manage',app_private.can_manage_user(s.user_id),
    'is_manager',exists(select 1 from public.role_assignment a
      where a.user_id=s.user_id and a.role='franchisee_manager' and a.revoked_at is null),
    'location_ids',(select coalesce(jsonb_agg(x),'[]') from unnest(s.location_ids) x where app_private.staff_location_scope(x)),
    'location_names',(select coalesce(jsonb_agg(l.name order by l.name),'[]') from public.location l
      where l.id=any(s.location_ids) and app_private.staff_location_scope(l.id)),
    'employee_kind',s.employee_kind,'learning_enabled',s.learning_enabled,
    'internship_from',s.internship_from,'internship_until',s.internship_until,
    'internship_completed',s.employee_kind='trainee' and s.internship_until<app_private.local_today(s.location_ids[1]),
    'open_shift',(select jsonb_build_object('id',w.id,'location_name',l.name,'opened_at',w.opened_at)
      from public.work_shift w join public.location l on l.id=w.location_id
      where w.employee_id=s.user_id and app_private.staff_location_scope(w.location_id) and w.status='open'),
    'month_shifts',payroll.exits,'month_revenue_minor',payroll.revenue,'month_earned_minor',payroll.earned,
    'shifts',payroll.shifts
  ) order by s.active desc,u.full_name)
    from public.staff_member s join public.app_user u on u.id=s.user_id
    cross join lateral (
      select count(*) filter (where w.counts_as_exit) exits,coalesce(sum(w.total_minor),0) revenue,
        coalesce(sum(w.earned_minor),0) earned,
        coalesce(jsonb_agg(jsonb_build_object('id',w.id,'day',w.day,'location_name',l.name,'total_minor',w.total_minor,
          'earned_minor',w.earned_minor,'return_minor',w.return_minor,'counts_as_exit',w.counts_as_exit,
          'opened_at',w.opened_at,'closed_at',w.closed_at,'timezone',l.timezone,'submitted_without_open',w.submitted_without_open,
          'cash_minor',w.cash_minor,'card_minor',w.card_minor,'revision',w.revision,
          'pay_statement',app_private.shift_pay_statement(w),
          'pay_pending_reason',case when w.pay_policy->>'point_pay_error'='missing_scheme' then 'missing_scheme' end,
          'shared_till',w.shared_till,'can_correct',not w.shared_till and app_private.can_manage_user(s.user_id) and app_private.has_perm('revenue.enter',w.partner_id)
            and w.day<=app_private.local_today(l.id) and app_private.revenue_day_open(l.id,w.day)) order by w.day desc),'[]') shifts
      from public.work_shift w join public.location l on l.id=w.location_id
      where w.employee_id=s.user_id and app_private.staff_location_scope(w.location_id) and w.status='closed'
        and w.day>=v_month and w.day<v_month+interval '1 month'
    ) payroll
    where s.partner_id=p_partner and app_private.staff_member_scope(s.user_id)), '[]'::jsonb);
end $$;
