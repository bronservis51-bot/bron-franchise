-- Use the same partner/month lock as royalty_apply_accrual. Every booked
-- payment and adjustment, including a confirmed checkout, shares that lock.
create function app_private.royalty_month_lock(p_partner uuid, p_month date) returns void
language sql strict set search_path = pg_catalog, pg_temp as $$
  select pg_advisory_xact_lock(hashtextextended('royalty.accrual:' || p_partner::text || ':' || (p_month - date '2000-01-01')::text, 0));
$$;

create function app_private.royalty_lock_booked_month() returns trigger
language plpgsql security definer set search_path = pg_catalog, app_private, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    perform app_private.royalty_month_lock(old.partner_id, old.month);
    return old;
  end if;
  perform app_private.royalty_month_lock(new.partner_id, new.month);
  return new;
end $$;

create trigger royalty_payment_month_lock before insert or delete on public.royalty_payment
  for each row execute function app_private.royalty_lock_booked_month();
create trigger royalty_manual_month_lock before insert or delete on public.royalty_manual
  for each row execute function app_private.royalty_lock_booked_month();

create function app_private.royalty_mark_month_paid(p_partner uuid, p_month date, p_expected_debt bigint)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
declare payable bigint; payment_id uuid;
begin
  perform app_private.royalty_partner_check(p_partner);
  if p_month is null or not isfinite(p_month) or extract(day from p_month) <> 1 or p_month >= app_private.current_month() then
    perform app_private.fail('validation', 'Выберите закрытый месяц', 'month');
  end if;
  if p_expected_debt is null or p_expected_debt <= 0 then
    perform app_private.fail('validation', 'У месяца должен быть положительный остаток', 'amount');
  end if;

  perform app_private.royalty_month_lock(p_partner, p_month);
  select g.debt_minor into payable from app_private.royalty_ledger(p_partner) g where g.month = p_month and not g.is_open;
  if payable is distinct from p_expected_debt then
    perform app_private.fail('version-conflict', 'Остаток роялти изменился. Проверьте сумму за месяц.');
  end if;
  if exists (
    select 1 from app_private.royalty_invoice i where i.partner_id = p_partner and i.month = p_month
      and i.status in ('preparing', 'pending')
  ) then
    perform app_private.fail('transition-not-allowed', 'За этот месяц есть открытый счёт ЮKassa. Сверьте его перед учётом оплаты.');
  end if;

  insert into public.royalty_payment(partner_id, month, amount_minor, created_by)
    values (p_partner, p_month, payable, auth.uid()) returning id into payment_id;
  perform app_private.audit('royalty.payment', 'royalty_payment', payment_id, p_partner,
    jsonb_build_object('month', p_month, 'amount', payable, 'source', 'month_balance'));
  return jsonb_build_object('id', payment_id, 'amount_minor', payable::text);
end $$;

revoke all on function app_private.royalty_month_lock(uuid,date), app_private.royalty_lock_booked_month(),
  app_private.royalty_mark_month_paid(uuid,date,bigint) from public, anon, authenticated, service_role;
do $acl$
declare caller name := (select pg_get_userbyid(proowner) from pg_proc where oid = 'public.financial_operation(text,jsonb,uuid)'::regprocedure);
begin
  if caller is null or caller not in ('postgres', 'supabase_admin') then
    raise exception 'Unexpected financial_operation owner';
  end if;
  execute format('grant execute on function app_private.royalty_mark_month_paid(uuid,date,bigint) to %I', caller);
end
$acl$;

create or replace function public.financial_operation(p_command text,p_args jsonb,p_operation uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public,app_private,pg_temp as $$
declare uid uuid := app_private.require_user(); old app_private.operation_receipt; answer jsonb;
  handler text := p_command; expense_owner uuid; expense_month date;
begin
  if p_operation is null then perform app_private.fail('validation','Не указан ключ операции'); end if;
  if p_command in ('royalty_payment_reviewed', 'royalty_set_accrual_only', 'royalty_mark_month_paid') then
    perform app_private.royalty_partner_check((p_args->>'p_partner')::uuid);
  elsif p_command in ('expense_save_with_recurring', 'expense_save_repeating', 'expense_repeat_checked') then
    expense_owner := app_private.expense_partner();
  end if;
  perform pg_advisory_xact_lock(hashtextextended(uid::text||p_operation::text,0));
  select * into old from app_private.operation_receipt where user_id=uid and operation_id=p_operation;
  if found then
    if old.command<>p_command or old.payload<>p_args then perform app_private.fail('idempotency-conflict','Повтор операции с другими суммами'); end if;
    return old.result;
  end if;
  -- A cached app may edit an automatic occurrence with the older command.
  -- Keep that command's manual behavior for expenses outside an automatic series.
  if p_command = 'expense_save_with_recurring' and p_args->>'p_id' is not null then
    expense_month := date_trunc('month', (p_args->>'p_month')::date)::date;
    perform app_private.expense_month_lock(expense_owner, app_private.current_month());
    if exists (select from app_private.expense_effective_rows(expense_owner, expense_month, expense_month) e
        where e.id = (p_args->>'p_id')::uuid and e.repeat_series_id is not null) then
      handler := 'expense_save_repeating';
    end if;
  end if;
  case handler
    when 'royalty_payment_reviewed' then answer:=app_private.royalty_payment_reviewed((p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_amount')::bigint,(p_args->>'p_paid_on')::date,p_args->>'p_note',p_args->'p_reviewed');
    when 'royalty_mark_month_paid' then answer:=app_private.royalty_mark_month_paid(
      (p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_expected_debt')::bigint);
    when 'royalty_set_accrual_only' then answer:=app_private.royalty_apply_accrual((p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_target')::bigint,p_args->>'p_note',true);
    when 'expense_save_with_recurring' then answer:=to_jsonb(app_private.expense_save_with_recurring((p_args->>'p_id')::uuid,(p_args->>'p_month')::date,(p_args->>'p_location')::uuid,p_args->>'p_category',(p_args->>'p_amount')::bigint,p_args->>'p_note',(p_args->>'p_recurring')::boolean));
    when 'expense_save_repeating' then answer:=to_jsonb(app_private.expense_save_repeating((p_args->>'p_id')::uuid,(p_args->>'p_month')::date,(p_args->>'p_location')::uuid,p_args->>'p_category',(p_args->>'p_amount')::bigint,p_args->>'p_note',(p_args->>'p_recurring')::boolean));
    when 'expense_repeat_checked' then answer:=to_jsonb(app_private.expense_repeat_checked((p_args->>'p_month')::date,p_args->'p_rows'));
    when 'royalty_payment_add' then answer:=to_jsonb(public.royalty_payment_add((p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_amount')::bigint,(p_args->>'p_paid_on')::date,p_args->>'p_note'));
    when 'royalty_manual_add' then answer:=to_jsonb(public.royalty_manual_add((p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_amount')::bigint,p_args->>'p_note'));
    when 'royalty_set_accrual' then answer:=public.royalty_set_accrual((p_args->>'p_partner')::uuid,(p_args->>'p_month')::date,(p_args->>'p_target')::bigint,p_args->>'p_note');
    when 'expense_save' then answer:=to_jsonb(public.expense_save((p_args->>'p_id')::uuid,(p_args->>'p_month')::date,(p_args->>'p_location')::uuid,p_args->>'p_category',(p_args->>'p_amount')::bigint,p_args->>'p_note'));
    when 'manager_company_expense_save' then answer:=to_jsonb(public.manager_company_expense_save((p_args->>'p_id')::uuid,(p_args->>'p_month')::date,p_args->>'p_category',(p_args->>'p_amount')::bigint,p_args->>'p_note'));
    else perform app_private.fail('validation','Неизвестная финансовая операция');
  end case;
  insert into app_private.operation_receipt(user_id,operation_id,command,payload,result) values(uid,p_operation,p_command,p_args,answer);
  return answer;
end $$;
