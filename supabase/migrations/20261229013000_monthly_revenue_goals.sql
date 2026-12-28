-- 4.4.3–4.4.4. Proposals are computed on read, only confirmation writes a goal.
create table app_private.plan_policy (
  singleton boolean primary key default true check(singleton),
  growth_bp integer not null check (growth_bp between 0 and 5000)
);
create table app_private.plan_opening_review (
  location_id uuid primary key references public.location(id),
  opened_on date not null, reviewed_by uuid not null references public.app_user(id),
  reviewed_at timestamptz not null default now()
);
alter table app_private.plan_policy enable row level security;
alter table app_private.plan_opening_review enable row level security;
revoke all on app_private.plan_policy, app_private.plan_opening_review from public, anon, authenticated;

-- a, b, c are consecutive complete months, oldest first. All currencies in
-- this application have 100 minor units. Round once, after both bounds.
create function app_private.month_goal(a numeric,b numeric,c numeric,growth_bp integer)
returns numeric language sql immutable strict set search_path=pg_catalog,pg_temp as $$
  select nullif(round(greatest(
    least(a,b,c)*(10000+growth_bp)/10000,
    least((b+2*c)*92/300, greatest(a,b)+(c-greatest(a,b))/4)
  ) / 100000)*100000,0)
$$;

create function app_private.goal_history(l public.location, cutoff date) returns numeric[]
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  with months as (
    select (cutoff - n * interval '1 month')::date as m from generate_series(1,3) n
  ), facts as materialized (
    select d.day, sum(d.total_minor) as amount from public.daily_revenue d
    where d.location_id=l.id and d.currency=l.currency
      and d.day >= (cutoff - interval '3 months')::date and d.day < cutoff
    group by d.day
  ), totals as (
    select m, case when m>=coalesce(least(l.first_opened_on,l.opened_on),m)
      and count(*) filter(where cal.available)>0
      and bool_and(not cal.available or f.amount is not null)
      and not exists(select from public.work_shift w where w.location_id=l.id
        and w.day>=m and w.day<m+interval '1 month' and w.status='open')
      then sum(f.amount) end as amount
    from months cross join lateral app_private.plan_calendar(l,m,'{1,2,3,4,5,6,7}','{}') cal
    left join facts f using(day) group by m
  )
  select array_agg(amount order by m) from totals
$$;

create function app_private.goal_proposal(l public.location, mo date, growth integer) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  today date := app_private.local_today(l.id);
  current_mo date := date_trunc('month',today)::date;
  cutoff date := least(mo,current_mo);
  opened date := least(l.opened_on,l.first_opened_on);
  history numeric[] := app_private.goal_history(l,cutoff);
  prior bigint;
  current_goal public.revenue_plan;
  proposed numeric;
  reason text;
  estimate numeric;
  review boolean := false;
begin
  select * into current_goal from public.revenue_plan where location_id=l.id and month=mo;
  select amount_minor into prior from public.revenue_plan where location_id=l.id and month=mo-interval '1 month';
  proposed := app_private.month_goal(history[1],history[2],history[3],growth);
  if l.currency='RUB' and opened is not null and mo>=date_trunc('month',opened)::date
      and mo<=date_trunc('month',opened+15)::date then
    proposed := coalesce(prior,15000000);
    reason := 'opening';
    if exists (
      select from app_private.plan_opening_review r where r.location_id=l.id
    ) then
      proposed := current_goal.amount_minor;
      reason := null;
    elsif mo=current_mo and today>=opened+15 then
      -- Only the original calendar window. A submitted zero counts, a missing
      -- report never does. Confirmed closures are excluded from the sample.
      with dates as (
        select opened+n as day from generate_series(0,14) n
        where not (l.closed_days @> (opened+n)) and not exists (
          select from app_private.revenue_day_off d where d.location_id=l.id and d.day=opened+n)
      ), sales as (
        select d.day, sum(d.total_minor) as amount from public.daily_revenue d
        where d.location_id=l.id and d.currency=l.currency and d.day between opened and opened+14
        group by d.day
      )
      select round(avg(s.amount)*((mo+interval '1 month')::date-mo)/100000)*100000
        into estimate from dates left join sales s using(day)
        having count(*)=count(s.amount) and not exists (
          select from public.work_shift w where w.location_id=l.id and w.status='open'
            and w.day between opened and opened+14);
      if estimate is null then reason := 'missing_opening';
      else
        review := true;
        proposed := coalesce(nullif(estimate,0),current_goal.amount_minor,proposed);
        reason := 'review';
      end if;
    end if;
  elsif proposed is null or array_position(history,0::numeric) is not null then
    proposed := prior;
    reason := 'incomplete';
  elsif history[3]*2<=history[2] or history[2]*2<=history[1] then
    reason := 'drop';
  end if;
  return jsonb_build_object('location_id',l.id,'location_name',l.name,'currency',l.currency,
    'current_plan_minor',current_goal.amount_minor::text,'previous_plan_minor',prior::text,
    'version',current_goal.updated_at,'history',array[history[1]::text,history[2]::text,history[3]::text],
    'last_month',(cutoff-interval '1 month')::date,'preliminary',mo>current_mo,
    'reason',reason,'review',review,'estimate_minor',estimate::text,'proposed_minor',proposed::text);
end $$;

create function public.revenue_monthly_board(p_month date,p_growth_bp int) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare mo date; saved int; items jsonb;
begin
  perform app_private.require_user();
  perform app_private.require_perm('plan.manage');
  mo := app_private.plan_month(p_month);
  saved := coalesce((select growth_bp from app_private.plan_policy),300);
  if p_growth_bp not between 0 and 5000 then
    perform app_private.fail('validation','Цель роста от 0 до 50 %');
  end if;
  select jsonb_agg(app_private.goal_proposal(l,mo,coalesce(p_growth_bp,saved)) ||
      jsonb_build_object('partner_name',p.name) order by p.name,l.name,l.id)
    into items from public.location l join public.partner p on p.id=l.partner_id
    where l.status='active' and p.status='active' and app_private.has_perm('plan.manage',l.partner_id)
      and exists(select from app_private.plan_calendar(l,mo,'{1,2,3,4,5,6,7}','{}') where available);
  return jsonb_build_object('growth_bp',saved,'rows',coalesce(items,'[]'::jsonb));
end $$;

-- Existing clients keep the old shape, without the weekday calculation.
create or replace function public.revenue_plan_suggestions(p_month date,p_growth_bp int) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('plan.manage');
  return (select coalesce(jsonb_agg(item || jsonb_build_object('workdays',
    (select count(*) from public.location l cross join lateral
      app_private.plan_calendar(l,app_private.plan_month(p_month),'{1,2,3,4,5,6,7}','{}') c
      where l.id=(item->>'location_id')::uuid and c.available),
    'proposed_minor',case when item->>'reason' is null then item->>'proposed_minor' end)),'[]')
    from jsonb_array_elements(public.revenue_monthly_board(p_month,p_growth_bp)->'rows') item);
end $$;

create function public.revenue_monthly_save(p_month date,p_plans jsonb,p_growth_bp int,
  p_expected_growth_bp int,p_operation uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  actor uuid := app_private.require_user();
  mo date := app_private.plan_month(p_month);
  payload jsonb := jsonb_build_array(mo,p_plans,p_growth_bp,p_expected_growth_bp);
  receipt app_private.operation_receipt;
  saved integer;
  row_data record;
  l public.location;
  prior public.revenue_plan;
  preview jsonb;
begin
  perform app_private.require_perm('plan.manage');
  if p_operation is null or jsonb_typeof(p_plans) is distinct from 'array'
    or p_growth_bp not between 0 and 5000 or (p_growth_bp is null)<>(p_expected_growth_bp is null) then
    perform app_private.fail('validation','Проверьте планы и цель роста');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation::text,0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command<>'revenue_monthly_save' or receipt.payload<>payload then
      perform app_private.fail('idempotency-conflict','Состав операции изменился');
    end if;
    return;
  end if;
  insert into app_private.plan_policy(growth_bp) values(300) on conflict do nothing;
  select growth_bp into saved from app_private.plan_policy for update;
  if p_expected_growth_bp is not null and saved<>p_expected_growth_bp then
    perform app_private.fail('version-conflict','УК уже изменила процент роста. Откройте планы заново.');
  end if;
  if p_growth_bp<>saved then
    update app_private.plan_policy set growth_bp=p_growth_bp;
    perform app_private.audit('plan.growth','plan_policy',null,null,
      jsonb_build_object('before_bp',saved,'after_bp',p_growth_bp));
  elsif jsonb_array_length(p_plans)=0 then
    perform app_private.fail('validation','Выберите точки');
  end if;
  if exists(select from jsonb_array_elements(p_plans) item group by (item->>'location_id')::uuid having count(*)>1) then
    perform app_private.fail('validation','Точка указана дважды');
  end if;
  for row_data in select * from jsonb_to_recordset(p_plans) as d(location_id uuid,amount_minor bigint,
      version timestamptz,automatic boolean,review boolean,currency text,reason text) order by location_id loop
    perform app_private.revenue_location(row_data.location_id,'plan.manage');
    select * into l from public.location where id=row_data.location_id for no key update;
    if row_data.amount_minor is null or row_data.amount_minor<0 or l.currency is distinct from row_data.currency
      or (row_data.amount_minor>0 and (l.status<>'active'
        or not exists(select from public.partner p where p.id=l.partner_id and p.status='active')
        or not exists(select from app_private.plan_calendar(l,mo,'{1,2,3,4,5,6,7}','{}') where available))) then
      perform app_private.fail('validation','Проверьте статус точки, валюту и сумму плана');
    end if;
    select * into prior from public.revenue_plan where location_id=l.id and month=mo for update;
    if prior.updated_at is distinct from row_data.version then
      perform app_private.fail('version-conflict','План изменён. Откройте список заново и проверьте суммы.');
    end if;
    if row_data.automatic or row_data.review then
      preview := app_private.goal_proposal(l,mo,coalesce(p_growth_bp,saved));
      if (row_data.automatic and ((preview->>'proposed_minor')::numeric is distinct from row_data.amount_minor
          or preview->>'reason' is distinct from row_data.reason))
        or (row_data.review and not (preview->>'review')::boolean) then
        perform app_private.fail('version-conflict','Расчёт обновился. Откройте список заново и сверьте предложение.');
      end if;
    end if;
    if row_data.review then
      insert into app_private.plan_opening_review(location_id,opened_on,reviewed_by)
        values(l.id,least(l.opened_on,l.first_opened_on),actor);
      perform app_private.audit('plan.review','location',l.id,l.partner_id,jsonb_build_object('month',mo,'amount',row_data.amount_minor));
    end if;
    if row_data.amount_minor<>coalesce(prior.amount_minor,0) then
      perform public.revenue_plan_set(l.id,mo,row_data.amount_minor);
    end if;
  end loop;
  insert into app_private.operation_receipt(user_id,operation_id,command,payload)
    values(actor,p_operation,'revenue_monthly_save',payload);
end $$;

-- Existing approved sums and legacy calendars stay intact. The forecast
-- extrapolates only confirmed turnover, regardless of the goal amount.
create or replace function app_private.plan_month_report(p_point public.location,p_month date) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  v_today date := app_private.local_today(p_point.id);
  v_end date := (p_month+interval '1 month')::date;
  v_plan public.revenue_plan;
  result jsonb;
begin
  select * into v_plan from public.revenue_plan where location_id=p_point.id and month=p_month;
  with days as materialized (
    select c.*,f.total as fact, c.day<v_today and f.total is not null and not exists(
      select from public.work_shift w where w.location_id=p_point.id and w.day=c.day and w.status='open'
    ) as confirmed
    from app_private.plan_calendar(p_point,p_month,'{1,2,3,4,5,6,7}','{}') c
    left join app_private.daily_totals(p_point.id,p_month,least(v_end,v_today+1)) f using(day)
  ), totals as (
    select count(*) filter(where working) as planned_days,
      count(*) filter(where working and confirmed) as reported,
      count(*) filter(where working and day<v_today and not confirmed) as missing,
      coalesce(sum(fact),0) as total, coalesce(sum(fact) filter(where confirmed),0) as closed_total,
      avg(fact) filter(where working and confirmed) as mean
    from days
  )
  select jsonb_build_object(
    'location_id',p_point.id,'location_name',p_point.name,'currency',p_point.currency,
    'month',p_month,'today',v_today,'plan_minor',v_plan.amount_minor::text,'version',v_plan.updated_at,
    'work_weekdays',coalesce(v_plan.work_weekdays,'{1,2,3,4,5,6,7}'),'planned_days_off',coalesce(v_plan.planned_days_off,'{}'),
    'staff_visible',coalesce(v_plan.staff_visible,false),
    'fact_minor',t.total::text,'confirmed_days',t.reported,'missing_days',t.missing,
    'forecast_minor',(case when v_plan.amount_minor is null or t.planned_days=0 then null
      when v_today>=v_end and t.missing=0 then t.total
      when v_today<v_end and t.reported>=least(3,t.planned_days) then round(t.closed_total+(t.planned_days-t.reported)*t.mean)
      end)::text,
    'days',(select jsonb_agg(jsonb_build_object('day',day,'available',available,'working',working,
      'target_minor',null,'fact_minor',fact::text,'confirmed',confirmed) order by day) from days)
  ) into result from totals t;
  return result;
end $$;

revoke all on function app_private.month_goal(numeric,numeric,numeric,integer),
  app_private.goal_history(public.location,date), app_private.goal_proposal(public.location,date,integer)
  from public,anon,authenticated,service_role;
insert into app_private.client_command(fn) values
  ('public.revenue_monthly_board(date,int)'),('public.revenue_monthly_save(date,jsonb,int,int,uuid)');
select app_private.apply_grants();
