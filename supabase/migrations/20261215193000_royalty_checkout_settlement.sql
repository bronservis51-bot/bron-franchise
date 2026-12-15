alter table app_private.royalty_invoice
  add column royalty_payment_id uuid unique references public.royalty_payment(id) on delete set null,
  add check (royalty_payment_id is null or status = 'paid');

-- The server checks the payment with YooKassa before invoking this function.
-- Lock the invoice and book the payment in the same transaction.
create function app_private.settle_royalty_checkout(p_invoice uuid, p_payment text, p_amount bigint, p_paid_at timestamptz)
returns uuid language plpgsql set search_path = pg_catalog, public, app_private, pg_temp as $$
declare
  v_invoice app_private.royalty_invoice;
  v_payment uuid;
  v_paid_on date;
begin
  if p_payment is null or p_payment !~ '^[A-Za-z0-9_-]{1,128}$' or p_paid_at is null or not isfinite(p_paid_at) then
    perform app_private.fail('validation', 'Укажите подтверждённую оплату ЮKassa');
  end if;
  v_paid_on := (p_paid_at at time zone 'Europe/Moscow')::date;
  if v_paid_on > current_date + 1 then
    perform app_private.fail('validation', 'Неверная дата оплаты', 'paid_on');
  end if;

  select * into v_invoice from app_private.royalty_invoice where id=p_invoice for update;
  if not found then perform app_private.fail('not-found', 'Счёт по роялти не найден'); end if;
  if p_amount is distinct from v_invoice.amount_minor or
      (v_invoice.provider_reference is not null and p_payment is distinct from v_invoice.provider_reference) then
    perform app_private.fail('version-conflict', 'Оплата ЮKassa не совпадает со счётом');
  end if;
  if v_invoice.status = 'paid' then
    if p_payment is distinct from v_invoice.provider_payment_id or p_paid_at is distinct from v_invoice.paid_at then
      perform app_private.fail('version-conflict', 'Параметры подтверждённой оплаты изменились');
    end if;
    return v_invoice.royalty_payment_id;
  end if;
  if v_invoice.status not in ('preparing','pending') then
    perform app_private.fail('version-conflict', 'Статус счёта требует сверки');
  end if;

  insert into public.royalty_payment(partner_id, month, amount_minor, paid_on, note)
    values (v_invoice.partner_id, v_invoice.month, v_invoice.amount_minor, v_paid_on, 'ЮKassa') returning id into v_payment;
  update app_private.royalty_invoice set status='paid', provider_reference=p_payment, provider_payment_id=p_payment,
    paid_at=p_paid_at, royalty_payment_id=v_payment, payment_url=null where id=v_invoice.id;
  perform app_private.audit('royalty.payment', 'royalty_payment', v_payment, v_invoice.partner_id,
    jsonb_build_object('month',v_invoice.month, 'amount',v_invoice.amount_minor, 'source','yookassa', 'invoice_id',v_invoice.id));
  return v_payment;
end $$;

revoke all on function app_private.settle_royalty_checkout(uuid,text,bigint,timestamptz) from public, anon, authenticated, service_role;
