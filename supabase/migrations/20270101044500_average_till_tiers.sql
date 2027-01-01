-- 3.4.5: anchor the third RUB tier to the mean daily till. Existing dated
-- versions and accepted shifts stay intact. Retain the network rates and bonuses.
create or replace function app_private.point_pay_quote(l public.location, cutoff date, local_floor bigint default null) returns jsonb
language plpgsql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  guarantee bigint;
  observed numeric[];
  daily_mean numeric;
  anchor bigint;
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
  select count(*),max(d.total)>0,avg(d.total),percentile_disc(array[0.17,0.36,0.62,0.75,0.87,0.95])
    within group (order by d.total/guarantee)
    into days,has_sales,daily_mean,observed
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

  if l.currency='RUB' then
    -- Fixed 30-day starting reference, independent of month length. Reserve
    -- at least one kopeck between adjacent tiers within the 11-digit limit.
    anchor:=greatest(2,least(99999999995,case when source='history'
      then round(daily_mean) else guarantee*150/30 end))::bigint;
  end if;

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
  ), thresholds as (
    select n,i,rates[i] rate,bonuses[i] bonus,
      case when anchor is null then bounds[i]*guarantee
        when i=1 then 0
        when i=2 then greatest(1,least(anchor-1,round(bounds[i]*anchor::numeric/bounds[3])::bigint))
        when i=3 then anchor
        else least(99999999999-(cardinality(bounds)-i),
          greatest(anchor+i-3,round(bounds[i]*anchor::numeric/bounds[3])::bigint))
      end amount
    from closest cross join lateral generate_subscripts(bounds,1) i
  ), bands as (
    select n,jsonb_agg(jsonb_build_object('from_minor',amount,
      'rate_bp',rate,'bonus_minor',round(bonus*guarantee/1000.0)::bigint) order by i) tiers
    from thresholds group by n
  )
  select jsonb_object_agg(n,tiers) into ladders from bands;
  return jsonb_build_object('currency',l.currency,'reference_month_minor',guarantee*150,'third_tier_minor',anchor,'sample_days',days,'policy',jsonb_build_object(
    'name','Автоматический расчёт','floor_minor',guarantee,'tiers',ladders->'1',
    'automatic',jsonb_build_object('location_id',l.id,'currency',l.currency,'staffing',ladders-'1','source',source)));
end $$;
