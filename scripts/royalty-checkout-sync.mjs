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
  if (payment.status === 'succeeded') {
    const { rows: [result] } = await db.query(`
      select app_private.royalty_checkout_settle($1,$2,$3,$4) as royalty_payment_id
    `, [invoice.id, payment.id, invoice.amount_minor, payment.paid_at]);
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
      where id=$1 and status in ('preparing','pending') and (provider_reference is null or provider_reference=$2)
    `, [invoice.id, payment.id]);
  } else if (payment.status === 'pending' && invoice.provider_reference && payment.payment_url) {
    await db.query(`
      update app_private.royalty_invoice set payment_url=$3, expires_at=now()+interval '5 minutes'
      where id=$1 and provider_reference=$2 and status='pending'
    `, [invoice.id, payment.id, payment.payment_url]);
  }
  return { status: payment.status };
}
