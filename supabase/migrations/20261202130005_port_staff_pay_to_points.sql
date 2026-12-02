-- Preserve the effective calculation at staffed points before switching new
-- shifts to point terms. Candidate schemes stay available for manual review.
-- The existing employee versions and all work_shift snapshots remain intact.
do $port$
declare
  point record;
  candidate record;
  scheme app_private.pay_scheme;
  name text;
  base_name text;
  suffix integer;
  named_policy jsonb;
  candidates uuid[];
  incompatible boolean;
  status text;
begin
  create temporary table staff_pay_point_candidates on commit drop as
  with roster as (
    select l.id as location_id, l.name as location_name, l.partner_id, l.currency, p.currency as catalogue_currency,
      app_private.local_today(l.id) as today, s.user_id
    from public.staff_member s
    join public.app_user u on u.id=s.user_id and u.status='active'
    join public.partner p on p.id=s.partner_id and p.status='active'
    join public.location l on l.partner_id=s.partner_id and l.id=any(s.location_ids) and l.status='active'
    where s.active
  ), effective as (
    select r.*, v.terms,
      coalesce(v.terms->>'kind'='trainee' and r.today between (v.terms->>'start')::date and (v.terms->>'end')::date,false) as trainee,
      exists (select 1 from app_private.employee_pay_version future
        where future.employee_id=r.user_id and future.effective_from>r.today) as future_personal
    from roster r
    left join lateral (
      select terms from app_private.employee_pay_version
      where employee_id=r.user_id and effective_from<=r.today order by effective_from desc limit 1
    ) v on true
  ), formulas as (
    select e.*,
      -- Trainee guarantees are personal and temporary. Expose the shared base
      -- in the catalogue for review, never assign their guarantee to a point.
      (case when trainee then app_private.team_pay_on(e.partner_id,e.today)
        else app_private.staff_pay_policy(e.user_id,e.today) end)-'name' as formula,
      (coalesce((terms->>'partner')::boolean,true) or trainee) and exists (
        select 1 from app_private.team_pay_version future
        where future.partner_id=e.partner_id and future.effective_from>e.today
      ) as future_team
    from effective e
  )
  select location_id, location_name, partner_id, today, formula, trainee, future_personal or future_team as future_terms,
    formula is not null and currency=catalogue_currency and (not (formula ? 'automatic') or
      coalesce(app_private.automatic_pay_is_configured(formula,location_id,currency,1),false)) as compatible
  from formulas;

  for point in
    select location_id, location_name, partner_id, today, count(*) as staff_count,
      bool_or(trainee) as trainee, bool_or(future_terms) as future_terms,
      bool_or(not compatible) as has_incompatible
    from staff_pay_point_candidates
    group by location_id, location_name, partner_id, today
    order by location_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('location-pay:'||point.location_id,0));
    if exists (select 1 from public.audit_event
      where action='staff.point_pay_migrated' and entity_type='location' and entity_id=point.location_id) then
      continue;
    end if;

    candidates:='{}';
    incompatible:=point.has_incompatible;
    for candidate in select distinct formula from staff_pay_point_candidates
      where location_id=point.location_id and compatible order by formula
    loop
      select * into scheme from app_private.pay_scheme s
      where s.partner_id=point.partner_id and s.active and s.policy-'name'=candidate.formula
      order by lower(s.policy->>'name'),s.id limit 1 for share;
      if not found then
        base_name:=left(case when candidate.formula ? 'automatic' then 'Автоматический расчёт · '||point.location_name
          when candidate.formula->>'mode'='legacy' and
            ((candidate.formula->>'rate_bp')::integer>0 or candidate.formula ? 'rate_tiers') then 'Фикс + процент'
          when candidate.formula->>'mode'='legacy' then 'Фикс'
          else 'Ступени выручки' end,88);
        name:=base_name;
        suffix:=1;
        while exists (select 1 from app_private.pay_scheme s
          where s.partner_id=point.partner_id and lower(btrim(s.policy->>'name'))=lower(name)) loop
          suffix:=suffix+1;
          name:=base_name||' '||suffix;
        end loop;
        named_policy:=candidate.formula||jsonb_build_object('name',name);
        begin
          perform app_private.staff_custom_pay_validate(named_policy);
        exception when raise_exception then
          if sqlerrm<>'validation' then raise; end if;
          incompatible:=true;
          continue;
        end;
        insert into app_private.pay_scheme(partner_id,policy) values(point.partner_id,named_policy) returning * into scheme;
      end if;
      candidates:=array_append(candidates,scheme.id);
    end loop;

    status:=case
      when exists (select 1 from app_private.location_pay_policy_version where location_id=point.location_id) then 'existing-point-policy'
      when incompatible then 'incompatible-formula'
      when point.trainee then 'trainee-terms'
      when point.future_terms then 'future-terms'
      when cardinality(candidates)<>1 then 'conflicting-formulas'
      else 'assigned' end;
    if status='assigned' then
      insert into app_private.location_pay_policy_version(location_id,effective_from,revision,scheme_id,scheme_version,policy)
      values(point.location_id,point.today,1,scheme.id,scheme.version,scheme.policy);
    end if;
    perform app_private.audit('staff.point_pay_migrated','location',point.location_id,point.partner_id,
      jsonb_build_object('status',status,'local_date',point.today,'staff_count',point.staff_count,'candidate_scheme_ids',candidates,
        'has_incompatible',incompatible,'has_trainee',point.trainee,'has_future_terms',point.future_terms));
  end loop;
end $port$;
