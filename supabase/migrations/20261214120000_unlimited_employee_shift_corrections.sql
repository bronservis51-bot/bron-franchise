-- Correcting a closed legacy shift preserves its original close time, if known.
create or replace function app_private.shift_store(p_location public.location, p_employee uuid, p_day date, p_cash bigint, p_card bigint, p_comment text)
returns public.work_shift
language plpgsql security definer set search_path = public, app_private, pg_temp as $$
declare s public.staff_member; w public.work_shift;
begin
  perform app_private.revenue_day_lock(p_location.id,p_day);
  select * into s from public.staff_member where user_id = p_employee and partner_id = p_location.partner_id;
  if not found then perform app_private.fail('validation', 'Это не сотрудник этого франчайзи', 'employee'); end if;
  insert into public.work_shift(partner_id, location_id, employee_id, day, status, opened_at, closed_at, cash_minor, card_minor, comment,
    rate_bp, shift_fee_minor, earned_minor)
  values (p_location.partner_id, p_location.id, p_employee, p_day, 'closed', now(), now(), p_cash, p_card, nullif(trim(p_comment), ''),
    s.rate_bp, s.shift_fee_minor, app_private.shift_pay(p_cash + p_card, s.rate_bp, s.shift_fee_minor))
  on conflict (employee_id, location_id, day) do update set status = 'closed',
    closed_at = case when public.work_shift.status = 'closed' then public.work_shift.closed_at
      else coalesce(public.work_shift.closed_at, now()) end,
    cash_minor = excluded.cash_minor, card_minor = excluded.card_minor, comment = excluded.comment,
    rate_bp = coalesce(public.work_shift.rate_bp, excluded.rate_bp), shift_fee_minor = coalesce(public.work_shift.shift_fee_minor, excluded.shift_fee_minor),
    earned_minor = app_private.shift_pay(excluded.cash_minor + excluded.card_minor, coalesce(public.work_shift.rate_bp, excluded.rate_bp),
      coalesce(public.work_shift.shift_fee_minor, excluded.shift_fee_minor))
  returning * into w;
  insert into public.daily_revenue(location_id, partner_id, day, currency, cash_minor, card_minor, comment, entered_by, employee_id)
  values (p_location.id, p_location.partner_id, p_day, p_location.currency, p_cash, p_card, nullif(trim(p_comment), ''), auth.uid(), p_employee)
  on conflict (location_id, day, employee_id) do update set cash_minor = excluded.cash_minor, card_minor = excluded.card_minor,
    comment = excluded.comment, entered_by = excluded.entered_by, updated_at = now(), revision = public.daily_revenue.revision + 1;
  return w;
end $$;

-- Correct an employee's own versioned shift on an assigned point regardless
-- of when it was first closed. The outer command still replays prior receipts.
create or replace function app_private.employee_shift_close(p_shift uuid, p_cash bigint, p_card bigint, p_comment text, p_expected_revision bigint) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public,app_private,pg_temp as $$
declare v_user uuid:=app_private.require_user(); w public.work_shift; previous public.work_shift; l public.location; v_month date;
begin
 perform app_private.my_staff();
 select * into w from public.work_shift where id=p_shift and employee_id=v_user;
 if not found then perform app_private.fail('not-found','Смена не найдена');end if;
 perform app_private.revenue_day_lock(w.location_id,w.day);
 select * into w from public.work_shift where id=p_shift and employee_id=v_user for update;
 if not found then perform app_private.fail('not-found','Смена не найдена');end if;
 if w.status='closed' and not (w.location_id = any((app_private.my_staff()).location_ids)) then
  perform app_private.fail('forbidden','Эта точка вам больше не назначена. За исправлением обратитесь к руководителю');
 end if;
 if p_expected_revision is not null and w.revision <> p_expected_revision then
  perform app_private.fail('version-conflict','Смена уже изменена. Откройте её заново и сверьте суммы');
 end if;
 -- Preserve a real open shift even when the point's opening date was subsequently changed.
 if not isfinite(w.day) or w.day > app_private.local_today(w.location_id) then
  perform app_private.fail('validation','Нельзя сдать смену за будущий день','day');
 end if;
 if w.status='closed' and p_expected_revision is null then
  perform app_private.fail('version-conflict','Смена уже закрыта. Обновите приложение и сверьте суммы перед исправлением');
 end if;
 if p_cash is null or p_card is null then perform app_private.fail('validation','Укажите обе суммы; если продаж не было — 0');end if;
 if p_cash<0 or p_card<0 then perform app_private.fail('validation','Сумма не может быть отрицательной','cash');end if;
 if p_cash::numeric+p_card::numeric>100000000000 then perform app_private.fail('validation','Слишком большая сумма','cash');end if;
 previous:=w;
 select * into l from public.location where id=w.location_id;
 w:=app_private.shift_store(l,v_user,w.day,p_cash,p_card,p_comment);
 if previous.status='closed' then
  perform app_private.audit('shift.correct','work_shift',w.id,l.partner_id,jsonb_build_object(
   'before',jsonb_build_object('cash',previous.cash_minor,'card',previous.card_minor,'earned',previous.earned_minor,'comment',previous.comment,'revision',previous.revision),
   'after',jsonb_build_object('cash',w.cash_minor,'card',w.card_minor,'earned',w.earned_minor,'comment',w.comment,'revision',w.revision),
   'first_closed_at',previous.closed_at));
 else
  perform app_private.audit('shift.close','work_shift',w.id,l.partner_id,jsonb_build_object('cash',w.cash_minor,'card',w.card_minor,'earned',w.earned_minor));
 end if;
 v_month:=date_trunc('month',w.day)::date;
 return jsonb_build_object('shift',to_jsonb(w),'currency',l.currency,
  'month_earned_minor',(select coalesce(sum(earned_minor),0) from public.work_shift where employee_id=v_user and status='closed' and day>=v_month and day<v_month+interval '1 month'),
  'month_shifts',(select count(*) filter (where counts_as_exit) from public.work_shift where employee_id=v_user and status='closed' and day>=v_month and day<v_month+interval '1 month'));
end $$;
