-- 4.6. A report replaces the month-to-date total, never adds a second turnover.
-- A future ingestion service must supply the same period, currency and revision
-- through its own authenticated adapter. Clients cannot choose the source.
create table app_private.company_revenue_report (
  currency text not null references public.currency(code),
  month date not null check(month >= date '2027-01-01' and extract(day from month)=1),
  revision integer not null check(revision>0),
  through_day date not null check(through_day>=month and through_day<month+interval '1 month'),
  amount_minor bigint not null check(amount_minor>=0),
  source text not null check(btrim(source)<>''),
  source_ref text,
  recorded_by uuid not null references public.app_user(id),
  recorded_at timestamptz not null default now(),
  primary key(currency,month,revision),
  unique(source,source_ref)
);
alter table app_private.company_revenue_report enable row level security;
revoke all on app_private.company_revenue_report from public,anon,authenticated,service_role;

create function app_private.goal_today() returns date
language sql stable set search_path=pg_catalog,pg_temp as $$
  select (now() at time zone 'Europe/Moscow')::date
$$;
revoke all on function app_private.goal_today() from public,anon,authenticated,service_role;

create function public.revenue_company_save(p_currency text,p_through_day date,p_amount_minor bigint,
  p_revision integer,p_operation uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  actor uuid := app_private.require_user();
  mo date := date_trunc('month',p_through_day)::date;
  payload jsonb := jsonb_build_array(p_currency,p_through_day,p_amount_minor::text,p_revision);
  receipt app_private.operation_receipt;
  previous app_private.company_revenue_report;
begin
  if not app_private.is_manager() then perform app_private.fail('forbidden','Только для менеджера по франшизе'); end if;
  perform app_private.require_perm('revenue.read');
  perform app_private.require_perm('plan.manage');
  if p_operation is null or p_through_day is null or not isfinite(p_through_day)
    or p_through_day not between date '2027-01-01' and app_private.goal_today()
    or p_amount_minor is null or p_amount_minor<0 or p_revision is null or p_revision<0
    or not exists(select from public.currency where code=p_currency) then
    perform app_private.fail('validation','Проверьте валюту, дату и сумму выручки УК');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation::text,0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command<>'revenue_company_save' or receipt.payload<>payload then
      perform app_private.fail('idempotency-conflict','Состав операции изменился');
    end if;
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('company_revenue:'||p_currency||to_char(mo,'YYYYMM'),0));
  select * into previous from app_private.company_revenue_report where currency=p_currency and month=mo
    order by revision desc limit 1;
  if coalesce(previous.revision,0)<>p_revision then
    perform app_private.fail('version-conflict','Отчёт УК уже изменён. Закройте форму и проверьте новую сумму.');
  end if;
  insert into app_private.company_revenue_report(currency,month,revision,through_day,amount_minor,source,recorded_by)
    values(p_currency,mo,p_revision+1,p_through_day,p_amount_minor,'manual',actor);
  insert into app_private.operation_receipt(user_id,operation_id,command,payload)
    values(actor,p_operation,'revenue_company_save',payload);
end $$;

create function public.revenue_annual_goal(p_year integer) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare
  today date := app_private.goal_today();
  start_day date;
  result jsonb;
begin
  perform app_private.require_user();
  if not app_private.is_manager() then perform app_private.fail('forbidden','Только для менеджера по франшизе'); end if;
  perform app_private.require_perm('revenue.read');
  if p_year is null or p_year not between 2027 and extract(year from today) then
    perform app_private.fail('validation','Год сравнения недоступен');
  end if;
  start_day:=make_date(p_year,1,1);
  with periods as materialized (
    select c.code currency,m.mo,least(today,(m.mo+interval '1 month - 1 day')::date) last_day,
      r.through_day,r.amount_minor,r.revision,r.source
    from public.currency c cross join lateral (
      select (start_day+n*interval '1 month')::date mo from generate_series(0,11) n
    ) m left join lateral (
      select * from app_private.company_revenue_report a where a.currency=c.code and a.month=m.mo
        order by revision desc limit 1
    ) r on true where m.mo<=today
  ), facts as materialized (
    -- Sum the reconciled tills exactly once, including historical reports at closed points.
    select d.location_id,d.day,d.currency,sum(d.total_minor) amount
    from public.daily_revenue d where d.day between start_day and least(today,make_date(p_year,12,31))
    group by d.location_id,d.day,d.currency
  ), retail as (
    select p.currency,p.mo,sum(f.amount) amount,
      count(*) filter(where cal.available and cal.day>=coalesce(l.revenue_required_from,cal.day)
        and cal.day<app_private.local_today(l.id) and f.amount is null) missing,
      bool_or(cal.day>=app_private.local_today(l.id) and cal.available) or
        bool_or(exists(select from public.work_shift w where w.location_id=l.id and w.day=cal.day and w.status='open')) pending
    from periods p join public.location l on l.currency=p.currency
    cross join lateral app_private.plan_calendar(l,p.mo,'{1,2,3,4,5,6,7}','{}') cal
    left join facts f on f.location_id=l.id and f.day=cal.day and f.currency=p.currency
    where cal.day<=coalesce(p.through_day,p.last_day)
    group by p.currency,p.mo
  )
  select jsonb_agg(jsonb_build_object('month',p.mo,'currency',p.currency,'last_day',p.last_day,
    'through_day',p.through_day,'revision',coalesce(p.revision,0),'source',p.source,
    'company',p.amount_minor::text,'franchise',r.amount::text,'missing',coalesce(r.missing,0),
    'pending',coalesce(r.pending,false)) order by p.currency<>'RUB',p.currency,p.mo)
    into result from periods p left join retail r using(currency,mo);
  return coalesce(result,'[]'::jsonb);
end $$;

insert into app_private.client_command(fn) values
  ('public.revenue_company_save(text,date,bigint,integer,uuid)'),('public.revenue_annual_goal(integer)');
select app_private.apply_grants();
