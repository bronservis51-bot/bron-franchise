create function app_private.location_pay_formula(p_policy jsonb) returns jsonb
language sql immutable strict set search_path=pg_catalog,pg_temp as $$
  select case
    when jsonb_typeof(p_policy) is distinct from 'object' then null
    when p_policy ? 'mode' then jsonb_build_object('mode',p_policy->'mode','fee_minor',p_policy->'fee_minor',
      'rate_bp',p_policy->'rate_bp','rate_tiers',p_policy->'rate_tiers')
    else jsonb_build_object('floor_minor',p_policy->'floor_minor','tiers',p_policy->'tiers',
      'automatic',case when jsonb_typeof(p_policy->'automatic')='object' then jsonb_build_object(
        'location_id',p_policy->'automatic'->'location_id','currency',p_policy->'automatic'->'currency',
        'staffing',p_policy->'automatic'->'staffing') end)
  end
$$;

revoke all on function app_private.location_pay_formula(jsonb) from public,anon,authenticated,service_role;
do $acl$
declare trusted name;
begin
  for trusted in select rolname from pg_roles where rolname in ('postgres','supabase_admin') loop
    execute format('grant execute on function app_private.location_pay_formula(jsonb) to %I',trusted);
  end loop;
end $acl$;

create or replace function public.location_pay_policy_list(p_partner uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('team.manage',p_partner);
  return coalesce((
    select jsonb_agg(jsonb_build_object('location_id',l.id,'location_name',l.name,'currency',l.currency,'today',clock.today,
      'revision',coalesce(versions.revision,0),'effective_from',current_terms.effective_from,'terms_since',continuous.effective_from,
      'policy',current_terms.policy,'scheme_id',current_terms.scheme_id,'scheme_version',current_terms.scheme_version,
      'scheduled',coalesce(versions.scheduled,'[]'::jsonb)) order by l.name,l.id)
    from public.location l
    cross join lateral (select app_private.local_today(l.id) today) clock
    left join lateral (
      select effective_from,policy,scheme_id,scheme_version,app_private.location_pay_formula(v.policy) formula
      from app_private.location_pay_policy_version v
      where v.location_id=l.id and v.effective_from<=clock.today order by v.effective_from desc limit 1
    ) current_terms on true
    left join lateral (
      select v.effective_from from app_private.location_pay_policy_version v
      where v.location_id=l.id and v.effective_from<current_terms.effective_from and current_terms.formula is not null
        and app_private.location_pay_formula(v.policy) is distinct from current_terms.formula
      order by v.effective_from desc limit 1
    ) previous_change on true
    left join lateral (
      select v.effective_from from app_private.location_pay_policy_version v
      where v.location_id=l.id and v.effective_from<=current_terms.effective_from and current_terms.formula is not null
        and v.effective_from>coalesce(previous_change.effective_from,'-infinity'::date)
      order by v.effective_from limit 1
    ) continuous on true
    cross join lateral (
      select max(revision) revision, jsonb_agg(jsonb_build_object('effective_from',effective_from,'policy',policy,
        'scheme_id',scheme_id,'scheme_version',scheme_version) order by effective_from) filter (where effective_from>clock.today) scheduled
      from app_private.location_pay_policy_version where location_id=l.id
    ) versions
    where l.partner_id=p_partner and l.status='active'
  ),'[]'::jsonb);
end $$;
