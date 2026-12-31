-- 3.1, 3.4: a cashier can declare one team per local business day.
-- Keep today's roster and dispute details outside employee-readable work_shift.
create table app_private.shift_team_setting (
  location_id uuid primary key references public.location(id),
  automatic boolean not null, revision integer not null
);
create table app_private.shift_team (
  location_id uuid references public.location(id), day date,
  cashier uuid not null references public.app_user(id), members uuid[] not null,
  automatic boolean not null, revision integer not null default 1,
  issues jsonb not null default '{}', former uuid[] not null default '{}',
  primary key(location_id,day),
  check (cardinality(members) between 1 and 3 and cashier=any(members))
);
alter table app_private.shift_team enable row level security;
alter table app_private.shift_team_setting enable row level security;
revoke all on app_private.shift_team,app_private.shift_team_setting from public,anon,authenticated,service_role;

create function app_private.shift_team_candidates(l public.location, excluded uuid, include_ids uuid[] default '{}')
returns jsonb language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',s.user_id,'name',u.full_name) order by u.full_name,s.user_id),'[]')
  from public.staff_member s join public.app_user u on u.id=s.user_id
  where s.partner_id=l.partner_id and s.user_id<>excluded
    and ((s.active and u.status='active' and l.id=any(s.location_ids)) or s.user_id=any(include_ids))
$$;

-- An old form cannot silently attach a fourth employee or overwrite attendance.
create function app_private.shift_team_guard() returns trigger
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  if tg_op='DELETE' then
    if exists(select from app_private.shift_team t where t.location_id=old.location_id and t.day=old.day
         and old.employee_id=any(t.members)) then
      perform app_private.fail('version-conflict','Смена общая. Исправьте кассу или состав в разделе «Смены и начисления».');
    end if;
    return old;
  end if;
  if exists(select from app_private.shift_team t where t.location_id=new.location_id and t.day=new.day
      and not new.employee_id=any(t.members)) then
    perform app_private.fail('version-conflict','Смена уже сдана. Если вас забыли указать, сообщите об ошибке в составе.');
  end if;
  return new;
end $$;
create trigger shift_team_guard before insert or delete on public.work_shift for each row execute function app_private.shift_team_guard();

create function app_private.shift_team_add(l public.location, d date, person uuid) returns void
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
declare w public.work_shift;
begin
  perform 1 from public.staff_member s join public.app_user u on u.id=s.user_id
    where s.partner_id=l.partner_id and s.user_id=person and s.active and u.status='active' and l.id=any(s.location_ids)
    for share of s,u;
  if not found then perform app_private.fail('forbidden','Сотрудник недоступен на этой точке. Обновите список.'); end if;
  if exists(select from public.work_shift where employee_id=person and status='open'
      and (day<>d or location_id<>l.id)) then
    perform app_private.fail('version-conflict','У сотрудника есть другая открытая смена. Обратитесь к руководителю.');
  end if;
  w:=app_private.shift_store(l,person,d,0,0,null);
  if not w.shared_till then perform app_private.fail('version-conflict','Сначала проверьте основную смену'); end if;
  update public.work_shift set submitted_without_open=true where id=w.id and opened_at=closed_at;
end $$;

-- Use the same payroll calculation for an owner confirmation and for an
-- explicitly enabled automatic team day. The latter never receives owner grants.
create function app_private.shift_team_calculate(l public.location,p_day date,p_expected_staff uuid[],p_reason text) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public,app_private,pg_temp as $$
declare full_total bigint; roster uuid[]; roster_shifts uuid[]; expected uuid[]; updated int;
  confirmed_hash text; changed_staff uuid[]; current_earnings jsonb; new_earnings jsonb;
begin
  select array_agg(w.employee_id order by w.employee_id),array_agg(w.id order by w.id) into roster,roster_shifts
    from public.work_shift w where w.location_id=l.id and w.day=p_day and w.status='closed';
  select array_agg(x order by x) into expected from unnest(p_expected_staff) x;
  if expected is distinct from roster then
    perform app_private.fail('version-conflict','Состав смен изменился. Проверьте список сотрудников');
  end if;
  if coalesce(cardinality(roster),0) not between 1 and 3 or exists(
    select 1 from public.work_shift w where w.location_id=l.id and w.day=p_day and w.status='open') then
    perform app_private.fail('validation','Закройте все смены и проверьте, что для состава есть настроенная схема');
  end if;
  select sum(r.total_minor)::bigint into full_total from public.daily_revenue r
    where r.location_id=l.id and r.day=p_day and r.currency=l.currency;
  if full_total is null then perform app_private.fail('validation','Сначала внесите кассу за день'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('shift',w.id,'earned_minor',w.earned_minor) order by w.id),'[]') into current_earnings
    from public.work_shift w where w.location_id=l.id and w.day=p_day and w.status='closed' and w.pay_policy ? 'automatic';
  confirmed_hash:=md5(array_to_string(roster_shifts,','));
  with changed as (
    insert into app_private.automatic_pay_basis as b(employee_id,location_id,day,total_minor,staff_count,roster_hash)
      select w.employee_id,l.id,p_day,full_total,cardinality(roster),confirmed_hash
      from public.work_shift w where w.location_id=l.id and w.day=p_day and w.status='closed' and w.pay_policy ? 'automatic'
        and app_private.automatic_pay_is_configured(w.pay_policy,l.id,l.currency,cardinality(roster))
      on conflict(location_id,day,employee_id) do update set total_minor=excluded.total_minor,
        staff_count=excluded.staff_count,roster_hash=excluded.roster_hash
        where b.total_minor is distinct from excluded.total_minor or b.roster_hash is distinct from excluded.roster_hash
      returning employee_id
  )
  select array_agg(employee_id) into changed_staff from changed;

  -- Updating the shift reruns its calculation with its own unchanged policy.
  update public.work_shift w set earned_minor=w.earned_minor
    where w.location_id=l.id and w.day=p_day and w.employee_id=any(changed_staff) and w.status='closed';
  get diagnostics updated=row_count;
  if updated>0 then
    select jsonb_agg(jsonb_build_object('shift',w.id,'earned_minor',w.earned_minor) order by w.id) into new_earnings
      from public.work_shift w where w.location_id=l.id and w.day=p_day and w.status='closed' and w.pay_policy ? 'automatic';
    perform app_private.audit('staff.pay_day_confirm','location',l.id,l.partner_id,
      jsonb_build_object('day',p_day,'total_minor',full_total,'currency',l.currency,'staff_ids',roster,
        'prior_earnings',current_earnings,'new_earnings',new_earnings),btrim(p_reason));
  end if;
  return jsonb_build_object('updated',updated,'total_minor',full_total);
end $$;

create or replace function public.automatic_pay_confirm(p_location uuid,p_day date,p_expected_version text,p_expected_staff uuid[],p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location;
begin
  perform app_private.require_user();
  select * into l from public.location where id=p_location;
  if not found then perform app_private.fail('not-found','Точка не найдена'); end if;
  perform app_private.require_perm('team.manage',l.partner_id);
  l:=app_private.revenue_location(p_location,'revenue.enter');
  perform app_private.require_partner_operational(l.partner_id);
  if p_day is null or not isfinite(p_day) or p_day>app_private.local_today(l.id)
     or not app_private.revenue_day_open(l.id,p_day) or length(btrim(coalesce(p_reason,''))) not between 3 and 1000 then
    perform app_private.fail('validation','Проверьте рабочую дату и укажите причину подтверждения');
  end if;
  perform app_private.revenue_day_lock(l.id,p_day);
  if p_expected_version is distinct from app_private.revenue_day_version(l.id,p_day) then
    perform app_private.fail('version-conflict','Касса изменилась. Проверьте новый итог перед подтверждением');
  end if;

  if exists(select from app_private.shift_team where location_id=l.id and day=p_day and issues<>'{}') then
    perform app_private.fail('version-conflict','Сначала разберите замечания к составу смены');
  end if;
  return app_private.shift_team_calculate(l,p_day,p_expected_staff,p_reason);
end $$;

create function public.shift_team_submit(p_location uuid,p_day date,p_cash bigint,p_card bigint,p_return bigint,
  p_comment text,p_colleagues uuid[],p_operation uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare actor uuid:=app_private.require_user(); employee public.staff_member; l public.location;
  person uuid; roster uuid[]; immediate boolean; payload jsonb; receipt app_private.operation_receipt; result jsonb;
begin
  employee:=app_private.my_staff();
  select * into l from public.location where id=p_location and partner_id=employee.partner_id
    and id=any(employee.location_ids) and status='active';
  if not found then perform app_private.fail('forbidden','Эта точка недоступна'); end if;
  if p_operation is null or p_day is null or p_day>app_private.local_today(l.id) or not isfinite(p_day) or p_colleagues is null or coalesce(array_ndims(p_colleagues),1)<>1 or cardinality(p_colleagues)>2 then
    perform app_private.fail('validation','Укажите дату и до двух коллег'); end if;
  select array_agg(distinct id order by id) into roster from unnest(array_append(p_colleagues,actor)) id where id is not null;
  if cardinality(roster)<>cardinality(p_colleagues)+1 then perform app_private.fail('validation','Проверьте состав смены'); end if;
  payload:=jsonb_build_object('location',l.id,'day',p_day,'cash',p_cash,'card',p_card,'return',p_return,'comment',p_comment,'members',roster);
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation,0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command<>'shift_team_submit' or receipt.payload<>payload then
      perform app_private.fail('idempotency-conflict','Операция содержит другие данные'); end if;
    return receipt.result;
  end if;
  foreach person in array roster loop
    perform pg_advisory_xact_lock(hashtextextended('shift-user:'||person,0));
  end loop;
  perform app_private.revenue_day_lock(l.id,p_day);
  if exists(select from public.work_shift w where w.location_id=l.id and w.day=p_day
    and (w.status='closed' or not w.employee_id=any(roster))) then
    perform app_private.fail('version-conflict','Смена уже изменена. Обновите список и проверьте состав.');
  end if;
  if not app_private.revenue_day_open(l.id,p_day) then perform app_private.fail('period-locked','Период закрыт'); end if;
  result:=public.shift_record_with_return(p_cash,p_card,p_return,gen_random_uuid(),p_comment,l.id,p_day,null,null,null);
  foreach person in array roster loop
    if person<>actor then perform app_private.shift_team_add(l,p_day,person); end if;
  end loop;
  -- Backdated/offline arrivals and inconsistent owner totals always go to review.
  immediate:=p_day=app_private.local_today(l.id)
    and exists(select from app_private.shift_team_setting where location_id=l.id and automatic)
    and not exists(select from public.daily_revenue r where r.location_id=l.id and r.day=p_day and r.employee_id is null
      and r.reported_total_minor is distinct from p_cash+p_card);
  insert into app_private.shift_team(location_id,day,cashier,members,automatic) values(l.id,p_day,actor,roster,immediate);
  if immediate then
    perform app_private.shift_team_calculate(l,p_day,roster,'Автоматический расчёт по составу смены');
  end if;
  select result||jsonb_build_object('shift',to_jsonb(w),'month_earned_minor',(
      select coalesce(sum(x.earned_minor),0) from public.work_shift x where x.employee_id=actor and x.status='closed'
        and x.day>=date_trunc('month',p_day) and x.day<date_trunc('month',p_day)+interval '1 month'))
    into result from public.work_shift w where w.location_id=l.id and w.day=p_day and w.employee_id=actor;
  perform app_private.audit('shift.team_submit','location',l.id,l.partner_id,jsonb_build_object('day',p_day,'members',roster,'automatic',immediate));
  insert into app_private.operation_receipt(user_id,operation_id,command,payload,result)
    values(actor,p_operation,'shift_team_submit',payload,result);
  return result;
end $$;

-- In-app notices contain only the current employee's own pay, never colleagues' wages.
create function app_private.shift_team_notices(point uuid, actor uuid, period_start date, today date) returns jsonb
language sql stable set search_path=pg_catalog,public,app_private,pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('day',t.day,'revision',t.revision,'count',cardinality(t.members),
    'included',actor=any(t.members),'removed',actor=any(t.former) and not actor=any(t.members),
    'names',case when actor=any(t.members) then (select jsonb_agg(u.full_name order by u.full_name,u.id)
       from public.app_user u where u.id=any(t.members)) end,
    'reported',t.issues ? actor::text,'disputed',t.issues<>'{}',
    'amount',w.earned_minor,'estimate',case when w.earned_minor is null and w.pay_policy ? 'automatic'
      and app_private.automatic_pay_is_configured(w.pay_policy,point,l.currency,cardinality(t.members))
      then app_private.motivation_pay((select sum(r.total_minor)::bigint from public.daily_revenue r
        where r.location_id=point and r.day=t.day and r.currency=l.currency),
        app_private.automatic_pay_for_staff(w.pay_policy,cardinality(t.members))) end)
    order by t.day desc),'[]')
  from app_private.shift_team t join public.location l on l.id=t.location_id
  left join public.work_shift w on w.location_id=point and w.day=t.day and w.employee_id=actor
  where t.location_id=point and (t.day=today or t.day=today-1 or
    (t.day>=period_start and t.day<period_start+interval '1 month'))
$$;

create function public.shift_team_report(p_location uuid,p_day date,p_revision integer,p_reason text) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare actor uuid:=app_private.require_user(); employee public.staff_member; t app_private.shift_team;
begin
  employee:=app_private.my_staff();
  if not exists(select from public.location where id=p_location and partner_id=employee.partner_id
    and id=any(employee.location_ids) and status='active') then perform app_private.fail('forbidden','Нет доступа к точке'); end if;
  perform app_private.require_partner_operational(employee.partner_id);
  if length(btrim(coalesce(p_reason,''))) not between 3 and 500 then perform app_private.fail('validation','Опишите ошибку'); end if;
  perform app_private.revenue_day_lock(p_location,p_day);
  select * into t from app_private.shift_team where location_id=p_location and day=p_day for update;
  if not found then perform app_private.fail('not-found','Смена не найдена'); end if;
  if not app_private.revenue_day_open(p_location,p_day) then
    perform app_private.fail('period-locked','Период закрыт. Обратитесь к руководителю.'); end if;
  if t.issues->>actor::text=btrim(p_reason) then return; end if;
  if t.revision is distinct from p_revision then perform app_private.fail('version-conflict','Список изменился. Проверьте смену'); end if;
  update app_private.shift_team set issues=issues||jsonb_build_object(actor::text,btrim(p_reason)),revision=revision+1
    where location_id=p_location and day=p_day;
  perform app_private.audit('shift.team_report','location',p_location,employee.partner_id,jsonb_build_object('day',p_day),btrim(p_reason));
end $$;

create function public.staff_team_days(p_partner uuid,p_month date) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare m date:=date_trunc('month',p_month)::date;
begin
  perform app_private.require_user();
  perform app_private.require_perm('team.manage',p_partner);
  return (select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'name',l.name,'currency',l.currency,
    'automatic',coalesce(s.automatic,false),'revision',coalesce(s.revision,0),
    'days',(select coalesce(jsonb_agg(jsonb_build_object('day',t.day,'revision',t.revision,'version',app_private.revenue_day_version(l.id,t.day),
      'cashier',t.cashier,'cashier_name',u.full_name,'members',t.members,
      'total',(select sum(r.total_minor) from public.daily_revenue r where r.location_id=l.id and r.day=t.day),
      'candidates',app_private.shift_team_candidates(l,t.cashier,t.members),
      'issues',(select coalesce(jsonb_agg(jsonb_build_object('name',a.full_name,'reason',q.value)),'[]')
        from jsonb_each_text(t.issues) q join public.app_user a on a.id=q.key::uuid)
      ) order by (t.issues<>'{}') desc,t.day desc),'[]')
      from app_private.shift_team t join public.app_user u on u.id=t.cashier
      where t.location_id=l.id and (t.issues<>'{}' or (t.day>=m and t.day<m+interval '1 month'))))
    order by l.name),'[]') from public.location l left join app_private.shift_team_setting s on s.location_id=l.id
    where l.partner_id=p_partner and l.status='active' and app_private.staff_location_scope(l.id));
end $$;

create function public.staff_team_mode(p_location uuid,p_automatic boolean,p_revision integer) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare l public.location;
begin
  perform app_private.require_user();
  l:=app_private.revenue_location(p_location,'revenue.enter');
  perform app_private.require_perm('team.manage',l.partner_id);
  if not app_private.staff_location_scope(l.id) then perform app_private.fail('forbidden','Нет доступа к этой точке'); end if;
  perform app_private.require_partner_operational(l.partner_id);
  perform pg_advisory_xact_lock(hashtextextended('team-mode:'||l.id,0));
  if coalesce((select revision from app_private.shift_team_setting where location_id=l.id),0) is distinct from p_revision then
    perform app_private.fail('version-conflict','Условия изменились. Обновите настройки'); end if;
  insert into app_private.shift_team_setting values(l.id,p_automatic,1)
    on conflict(location_id) do update set automatic=excluded.automatic,revision=p_revision+1;
  perform app_private.audit('shift.team_mode','location',l.id,l.partner_id,jsonb_build_object('automatic',p_automatic));
end $$;

create function public.staff_team_resolve(p_location uuid,p_day date,p_revision integer,p_version text,
  p_colleagues uuid[],p_reason text,p_operation uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare actor uuid:=app_private.require_user(); l public.location; t app_private.shift_team; person uuid;
  roster uuid[]; removed uuid[]; archive jsonb; receipt app_private.operation_receipt; payload jsonb;
begin
  l:=app_private.revenue_location(p_location,'revenue.enter');
  perform app_private.require_perm('team.manage',l.partner_id);
  if not app_private.staff_location_scope(l.id) then perform app_private.fail('forbidden','Нет доступа к этой точке'); end if;
  perform app_private.require_partner_operational(l.partner_id);
  if p_operation is null or p_colleagues is null or coalesce(array_ndims(p_colleagues),1)<>1 or cardinality(p_colleagues)>2 or length(btrim(coalesce(p_reason,''))) not between 3 and 500 then
    perform app_private.fail('validation','Сверьте состав и укажите причину'); end if;
  payload:=jsonb_build_object('point',l.id,'day',p_day,'revision',p_revision,'version',p_version,'team',p_colleagues,'reason',p_reason);
  perform pg_advisory_xact_lock(hashtextextended(actor::text||p_operation,0));
  select * into receipt from app_private.operation_receipt where user_id=actor and operation_id=p_operation;
  if found then
    if receipt.command<>'staff_team_resolve' or receipt.payload<>payload then
      perform app_private.fail('idempotency-conflict','Состав операции изменился'); end if;
    return;
  end if;
  select * into t from app_private.shift_team where location_id=l.id and day=p_day;
  if not found or not app_private.revenue_day_open(l.id,p_day) then perform app_private.fail('period-locked','Проверьте дату смены'); end if;
  select array_agg(distinct id order by id) into roster from unnest(array_append(p_colleagues,t.cashier)) id where id is not null;
  if cardinality(roster)<>cardinality(p_colleagues)+1 then perform app_private.fail('validation','Проверьте состав'); end if;
  for person in select distinct id from unnest(roster||t.members) id order by id loop
    perform pg_advisory_xact_lock(hashtextextended('shift-user:'||person,0));
  end loop;
  perform app_private.revenue_day_lock(l.id,p_day);
  select * into t from app_private.shift_team where location_id=l.id and day=p_day for update;
  if not found or t.revision is distinct from p_revision or app_private.revenue_day_version(l.id,p_day) is distinct from p_version
    or t.members is distinct from (select array_agg(employee_id order by employee_id) from public.work_shift
       where location_id=l.id and day=p_day and status='closed') then
    perform app_private.fail('version-conflict','Касса или состав изменились. Проверьте заново'); end if;
  removed:=array(select id from unnest(t.members) id where not id=any(roster));
  update app_private.shift_team set members=roster,issues='{}',revision=revision+1,
    former=array(select distinct id from unnest(t.former||removed) id where not id=any(roster))
    where location_id=l.id and day=p_day;
  -- Only zero-sale attendance rows created for this team can be removed.
  with deleted as (
    delete from public.work_shift w where w.location_id=l.id and w.day=p_day and w.employee_id=any(removed)
      and w.shared_till and w.status='closed' returning w.*
  ) select coalesce(jsonb_agg(to_jsonb(d)),'[]') into archive from deleted d;
  if jsonb_array_length(archive)<>cardinality(removed) then perform app_private.fail('version-conflict','Проверьте смены коллег'); end if;
  delete from app_private.employee_daily_exit e where e.location_id=l.id and e.day=p_day and e.employee_id=any(removed)
    and not exists(select from public.work_shift other where other.day=p_day and other.employee_id=e.employee_id and other.status='closed');
  foreach person in array roster loop
    if not person=any(t.members) then perform app_private.shift_team_add(l,p_day,person); end if;
  end loop;
  perform app_private.shift_team_calculate(l,p_day,roster,p_reason);
  perform app_private.audit('shift.team_resolve','location',l.id,l.partner_id,
    jsonb_build_object('day',p_day,'before',t.members,'after',roster,'removed',archive,'issues',t.issues),btrim(p_reason));
  insert into app_private.operation_receipt(user_id,operation_id,command,payload,result)
    values(actor,p_operation,'staff_team_resolve',payload,'{}');
end $$;

-- Only previously opted-in days are repriced immediately on a cashier correction.
create function app_private.shift_team_refresh() returns trigger
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
declare t app_private.shift_team; l public.location;
begin
  select * into t from app_private.shift_team where location_id=new.location_id and day=new.day
    and cashier=new.employee_id and automatic and issues='{}';
  if found and app_private.revenue_day_open(new.location_id,new.day) and not exists(
    select from public.daily_revenue where location_id=new.location_id and day=new.day and employee_id is null) then
    select * into l from public.location where id=new.location_id;
    perform app_private.shift_team_calculate(l,t.day,t.members,'Исправление общей кассы');
  end if;
  return null;
end $$;
create trigger shift_team_refresh after update on public.daily_revenue
  for each row when (new.employee_id is not null and new.total_minor is distinct from old.total_minor)
  execute function app_private.shift_team_refresh();

revoke all on function app_private.shift_team_guard(),app_private.shift_team_refresh(),
  app_private.shift_team_add(public.location,date,uuid),app_private.shift_team_candidates(public.location,uuid,uuid[]),
  app_private.shift_team_calculate(public.location,date,uuid[],text),app_private.shift_team_notices(uuid,uuid,date,date)
  from public,anon,authenticated,service_role;

do $acl$
declare fn regprocedure;
begin
  foreach fn in array array['public.shift_team_submit(uuid,date,bigint,bigint,bigint,text,uuid[],uuid)'::regprocedure,
    'public.shift_team_report(uuid,date,integer,text)'::regprocedure,
    'public.staff_team_days(uuid,date)'::regprocedure,'public.staff_team_mode(uuid,boolean,integer)'::regprocedure,
    'public.staff_team_resolve(uuid,date,integer,text,uuid[],text,uuid)'::regprocedure] loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
    execute format('grant execute on function %s to authenticated',fn);
    insert into app_private.client_command(fn) values(fn);
  end loop;
end $acl$;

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
        'colleagues',app_private.shift_team_candidates(l,v_user),
        'team_days',app_private.shift_team_notices(l.id,v_user,v_month,calendar.today),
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

-- A new notification id prevents a late read from acknowledging a newer revision.
create table app_private.shift_team_notice (
  id uuid primary key default gen_random_uuid(), recipient uuid not null references public.app_user(id),
  location_id uuid not null, day date not null, for_owner boolean not null,
  created_at timestamptz not null default now(), read_at timestamptz,
  foreign key(location_id,day) references app_private.shift_team on delete cascade,
  unique(recipient,location_id,day,for_owner)
);
alter table app_private.shift_team_notice enable row level security;
revoke all on app_private.shift_team_notice from public,anon,authenticated,service_role;

create function app_private.shift_team_notify() returns trigger
language plpgsql set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  if auth.uid() is null then return null; end if;
  if new.issues<>'{}' then
    insert into app_private.shift_team_notice(recipient,location_id,day,for_owner)
      select distinct a.user_id,l.id,new.day,true from public.location l join public.role_assignment a
        on a.scope_id=l.partner_id and a.scope_type='partner' and a.role='franchisee' and a.revoked_at is null
      where l.id=new.location_id
      on conflict(recipient,location_id,day,for_owner) do update set id=excluded.id,created_at=now(),read_at=null;
  else
    delete from app_private.shift_team_notice where location_id=new.location_id and day=new.day and for_owner;
    insert into app_private.shift_team_notice(recipient,location_id,day,for_owner)
      select distinct id,new.location_id,new.day,false
      from unnest(new.members||case when tg_op='UPDATE' then old.members||
        array(select k::uuid from jsonb_object_keys(old.issues) k) else '{}'::uuid[] end) id
      where id<>auth.uid()
      on conflict(recipient,location_id,day,for_owner) do update set id=excluded.id,created_at=now(),read_at=null;
  end if;
  return null;
end $$;
revoke all on function app_private.shift_team_notify() from public,anon,authenticated,service_role;
create trigger shift_team_notify after insert or update on app_private.shift_team for each row execute function app_private.shift_team_notify();


create or replace function public.notifications_list() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user(); result jsonb;
begin
  with visible as (
    select n.*, e.at as created_at, e.actor_id
    from app_private.shift_correction_notification n
    join public.audit_event e on e.id = n.audit_event_id
    where n.recipient_id = actor and exists (
      select 1 from app_private.shift_correction_recipients(e.partner_id, n.location_id, e.actor_id, actor)
    )
  ), recent as (
    select * from visible order by (read_at is null) desc, created_at desc, audit_event_id desc limit 100
  )
  select jsonb_build_object(
    'unread_count', (select count(*) from visible where read_at is null),
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'created_at', r.created_at, 'employee_name', u.full_name, 'location_name', l.name,
      'actor_name', correcting_user.full_name,
      'shift_day', r.shift_day, 'currency', r.currency,
      'before_minor', r.before_cash_minor + r.before_card_minor, 'after_minor', r.after_cash_minor + r.after_card_minor,
      'before_cash_minor', r.before_cash_minor, 'before_card_minor', r.before_card_minor,
      'after_cash_minor', r.after_cash_minor, 'after_card_minor', r.after_card_minor, 'read_at', r.read_at
    ) order by (r.read_at is null) desc, r.created_at desc, r.audit_event_id desc), '[]'::jsonb)
  ) into result
  from recent r
  join public.app_user u on u.id = r.employee_id
  join public.location l on l.id = r.location_id
  left join public.app_user correcting_user on correcting_user.id = r.actor_id and r.actor_id <> r.employee_id;
  if app_private.has_perm('org.manage') then
    result := result || coalesce((
      select jsonb_build_object('opening_notices',jsonb_agg(jsonb_build_object(
        'id',r.id,'partner_id',p.id,'partner_name',p.name,'city',r.city,'place',r.place,
        'unread',s.user_id is null) order by r.created_at desc))
      from app_private.opening_request r join public.partner p on p.id=r.partner_id
      left join app_private.opening_seen s on s.request_id=r.id and s.user_id=actor
      where r.location_id is null and r.stage is null and p.status='active' having count(*)>0
    ),'{}'::jsonb);
  end if;
  return result || app_private.month_finance_notice_feed(actor) || coalesce((
    select jsonb_build_object('team_notices',jsonb_agg(item order by created_at desc))
    from (
      select n.created_at,jsonb_build_object('id',n.id,'location',l.name,'day',n.day,'owner',n.for_owner,
        'included',actor=any(t.members),'unread',n.read_at is null,'count',cardinality(t.members)) item
      from app_private.shift_team_notice n join app_private.shift_team t using(location_id,day)
      join public.location l on l.id=n.location_id
      where n.recipient=actor and l.status='active' and
        ((n.for_owner and app_private.has_perm('team.manage',l.partner_id) and app_private.staff_location_scope(l.id))
          or (not n.for_owner and app_private.has_perm('shift.work',l.partner_id) and exists(
            select from public.staff_member s where s.user_id=actor and s.active and s.partner_id=l.partner_id and l.id=any(s.location_ids))))
      order by (n.read_at is null) desc,n.created_at desc limit 100
    ) notices having count(*)>0
  ),'{}'::jsonb);
end $$;

create or replace function public.notifications_read(p_ids uuid[]) returns void
language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare actor uuid := app_private.require_user();
begin
  update app_private.shift_correction_notification n set read_at = now()
  from public.audit_event e
  where n.audit_event_id = e.id and n.id = any(p_ids) and n.recipient_id = actor and n.read_at is null
    and exists (
      select 1 from app_private.shift_correction_recipients(e.partner_id, n.location_id, e.actor_id, actor)
    );
  update app_private.shift_team_notice set read_at=now() where recipient=actor and id=any(p_ids) and read_at is null;
end $$;

-- Existing RPCs and triggers may run as postgres after a split-owner upgrade.
do $trusted$
declare role_name text;
begin
  for role_name in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant select on app_private.shift_team to %I',role_name);
    execute format('grant select,update on app_private.shift_team_notice to %I',role_name);
    execute format('grant execute on function app_private.shift_team_candidates(public.location,uuid,uuid[]),
      app_private.shift_team_notices(uuid,uuid,date,date),app_private.shift_team_calculate(public.location,date,uuid[],text) to %I',role_name);
  end loop;
end $trusted$;
