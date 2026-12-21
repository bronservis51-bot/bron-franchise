// Run on a trusted database connection. The checkout client verifies the shop,
// the operation reference, the amount and the payment status with YooKassa.
export async function syncRoyaltyCheckout(db, provider, invoiceId, candidatePaymentId) {
  const { rows: [invoice] } = await db.query(`
    select id, coalesce(checkout_request_id,id) as request_id, amount_minor::text, provider_reference
    from app_private.royalty_invoice where id=$1
  `, [invoiceId]);
  if (!invoice) throw new Error('Счёт по роялти не найден');
  if (candidatePaymentId && invoice.provider_reference && candidatePaymentId !== invoice.provider_reference) {
    throw new Error('Платёж привязан к другой операции');
  }
  const paymentId = invoice.provider_reference ?? candidatePaymentId;
  if (!paymentId) throw new Error('У счёта ещё нет идентификатора оплаты ЮKassa');

  const payment = await provider.checkout({ requestId: invoice.request_id, paymentId, amountMinor: invoice.amount_minor });
  if (payment.id !== paymentId) throw new Error('Ссылка ЮKassa изменилась при сверке');
  if (payment.status === 'succeeded') {
    const result = await settle(db, invoice, payment);
    // Receipt delivery and settlement are independent. Never charge again on a receipt error.
    return {
      status: result.royalty_payment_id ? 'paid' : 'review',
      royalty_payment_id: result.royalty_payment_id,
      ...(payment.receipt_registration && { receipt_registration: payment.receipt_registration }),
    };
  }

  if (payment.status === 'canceled') {
    await db.query(`
      update app_private.royalty_invoice set status='canceled', provider_reference=$2, payment_url=null
      where id=$1 and status in ('preparing','pending') and coalesce(checkout_request_id,id)=$3 and (provider_reference is null or provider_reference=$2)
    `, [invoice.id, payment.id, invoice.request_id]);
  } else if (payment.status === 'pending' && invoice.provider_reference && payment.payment_url) {
    await db.query(`
      update app_private.royalty_invoice set payment_url=$3, expires_at=least(now()+interval '5 minutes',$4::timestamptz)
      where id=$1 and provider_reference=$2 and status='pending'
    `, [invoice.id, payment.id, payment.payment_url, payment.expires_at ?? null]);
  }
  return { status: payment.status };
}

async function settle(db, invoice, payment) {
  const book = async id => {
    const { rows: [result] } = await db.query(
      'select app_private.royalty_checkout_settle($1,$2,$3,$4) as royalty_payment_id',
      [invoice.id, id, invoice.amount_minor, payment.paid_at]);
    return result;
  };
  if (!payment.id.startsWith('invoice:')) return book(payment.id);

  // The existing settlement function expects a payment reference. Bind the
  // verified pair under the row lock and retain both IDs after settlement.
  await db.query('begin');
  try {
    const { rows } = await db.query(`
      update app_private.royalty_invoice set provider_reference=case when status='preparing' then null else $4 end
      where id=$1 and coalesce(checkout_request_id,id)=$2
        and ((provider_reference=$3 and status in ('pending','paid')) or status='preparing')
      returning id
    `, [invoice.id, invoice.request_id, payment.id, payment.payment_id]);
    // A preparing row requires a URL for pending status. It can go straight
    // to paid when a retry recovers an already captured invoice.
    if (!rows.length) throw new Error('Счёт изменился при сверке');
    const result = await book(payment.payment_id);
    await db.query('update app_private.royalty_invoice set provider_reference=$2 where id=$1',
      [invoice.id, payment.id]);
    await db.query('commit');
    return result;
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}
