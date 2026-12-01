-- Rate tiers extend fixed-plus-percent snapshots; one rate keeps the existing JSON shape.
create or replace function app_private.validate_fixed_scheme(p jsonb) returns void
language plpgsql immutable set search_path=pg_catalog,app_private,pg_temp as $$
declare
  tier jsonb;
  threshold bigint;
  previous_threshold bigint:=-1;
  rate integer;
begin
  if p - array['name','mode','rate_bp','fee_minor','rate_tiers'] <> '{}'::jsonb or p->>'mode' is distinct from 'legacy'
    or jsonb_typeof(p->'rate_bp') is distinct from 'number' or coalesce(p->>'rate_bp','') !~ '^[0-9]{1,5}$'
    or jsonb_typeof(p->'fee_minor') is distinct from 'number' or coalesce(p->>'fee_minor','') !~ '^[0-9]{1,11}$' then
    perform app_private.fail('validation','Проверьте ставку за выход и процент');
  end if;
  perform app_private.check_pay((p->>'rate_bp')::int,(p->>'fee_minor')::bigint);

  if not (p ? 'rate_tiers') then return; end if;
  if jsonb_typeof(p->'rate_tiers') is distinct from 'array' then
    perform app_private.fail('validation','Проверьте ступени процента');
  end if;
  if jsonb_array_length(p->'rate_tiers') not between 2 and 20 then
    perform app_private.fail('validation','Нужно от 2 до 20 ступеней процента');
  end if;
  for tier in select value from jsonb_array_elements(p->'rate_tiers') loop
    if jsonb_typeof(tier) is distinct from 'object' then
      perform app_private.fail('validation','Проверьте порог выручки и процент');
    end if;
    if tier - array['from_minor','rate_bp'] <> '{}'::jsonb
      or jsonb_typeof(tier->'from_minor') is distinct from 'number' or coalesce(tier->>'from_minor','') !~ '^[0-9]{1,11}$'
      or jsonb_typeof(tier->'rate_bp') is distinct from 'number' or coalesce(tier->>'rate_bp','') !~ '^[0-9]{1,5}$' then
      perform app_private.fail('validation','Проверьте порог выручки и процент');
    end if;
    threshold:=(tier->>'from_minor')::bigint;
    rate:=(tier->>'rate_bp')::integer;
    if rate>10000 or threshold<=previous_threshold
      or (previous_threshold=-1 and (threshold<>0 or rate<>(p->>'rate_bp')::integer)) then
      perform app_private.fail('validation','Ступени процента должны начинаться с нуля и возрастать по выручке');
    end if;
    previous_threshold:=threshold;
  end loop;
end $$;

create or replace function app_private.shift_motivation() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare claimed_point uuid; basis bigint; policy jsonb; declared bigint; staff_count integer; solo_shift uuid;
begin
  if tg_op='INSERT' then
    new.pay_policy:=app_private.staff_pay_policy(new.employee_id,new.day);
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
