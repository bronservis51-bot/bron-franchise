-- Employee payment records stay available for history and recovery. The roster
-- command changes identity, staff assignments and training only.
drop trigger staff_pay_terms on public.staff_member;

create function public.staff_roster_save_phone(
  p_user uuid, p_partner uuid, p_full_name text, p_phone text, p_password text,
  p_locations uuid[], p_settings jsonb
) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare previous public.staff_member;
begin
  perform app_private.require_user();
  if jsonb_typeof(p_settings) is distinct from 'object'
    or p_settings - array['employee_kind','internship_from','internship_until','learning_enabled','position','access'] <> '{}'::jsonb then
    perform app_private.fail('validation','Проверьте данные сотрудника. Схема оплаты задаётся для точки.');
  end if;

  if p_user is not null then
    perform app_private.require_perm('staff.manage',p_partner);
    perform pg_advisory_xact_lock(hashtextextended('team:'||p_user,0));
    select * into previous from public.staff_member
    where user_id=p_user and partner_id=p_partner for update;
  end if;

  return public.staff_profile_save_phone(
    p_user,p_partner,p_full_name,p_phone,p_password,p_locations,
    coalesce(previous.rate_bp,0),coalesce(previous.shift_fee_minor,0),
    coalesce(previous.use_partner_motivation,true),
    p_settings || jsonb_build_object('internship_floor_minor',coalesce(previous.internship_floor_minor,0))
  );
end $$;

revoke all on function public.staff_roster_save_phone(uuid,uuid,text,text,text,uuid[],jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.staff_roster_save_phone(uuid,uuid,text,text,text,uuid[],jsonb)
  to authenticated;
insert into app_private.client_command(fn) values
  ('public.staff_roster_save_phone(uuid,uuid,text,text,text,uuid[],jsonb)');

-- Existing implementations are retained as private dependencies of supported
-- operations and as schema history. The client cannot write personal pay.
do $acl$
declare endpoint regprocedure;
begin
  foreach endpoint in array array[
    'public.staff_pay_save(uuid,uuid,integer,bigint,boolean,jsonb,date,integer,bigint)',
    'public.staff_profile_save_phone(uuid,uuid,text,text,text,uuid[],integer,bigint,boolean,jsonb)',
    'public.staff_profile_save(uuid,uuid,text,text,text,uuid[],integer,bigint,boolean,jsonb)',
    'public.staff_profile_save_scheme(uuid,uuid,text,text,text,uuid[],uuid,integer,jsonb)',
    'public.staff_create(uuid,text,text,text,uuid[],integer,bigint)',
    'public.staff_create_terms(uuid,text,text,text,uuid[],integer,bigint,boolean)',
    'public.staff_update(uuid,text,uuid[],integer,bigint)',
    'public.staff_terms_set(uuid,text,uuid[],integer,bigint,boolean)',
    'public.staff_motivation_set(uuid,boolean)',
    'public.staff_onboarding_set(uuid,jsonb)',
    'public.staff_location_pay_covered(uuid,uuid[])',
    'public.pay_scheme_apply(uuid,uuid,integer,uuid,date,integer,bigint)',
    'public.motivation_set(uuid,jsonb,integer)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',endpoint);
    delete from app_private.client_command where fn=endpoint;
  end loop;
end $acl$;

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
          'pay_pending_reason',case when w.pay_policy->>'point_pay_error'='missing_scheme' then 'missing_scheme' end,
          'can_correct',app_private.can_manage_user(s.user_id) and app_private.has_perm('revenue.enter',w.partner_id)
            and w.day<=app_private.local_today(l.id) and app_private.revenue_day_open(l.id,w.day)) order by w.day desc),'[]') shifts
      from public.work_shift w join public.location l on l.id=w.location_id
      where w.employee_id=s.user_id and app_private.staff_location_scope(w.location_id) and w.status='closed'
        and w.day>=v_month and w.day<v_month+interval '1 month'
    ) payroll
    where s.partner_id=p_partner and app_private.staff_member_scope(s.user_id)), '[]'::jsonb);
end $$;
