import {
  checkAmount, connectYooKassaMerchant, operationId, payLink, providerId, receiptCustomer, royaltyReceipt, rubles,
} from './yookassa-checkout.mjs';

const prefix = 'invoice:';
const purpose = 'bron_royalty_checkout';

// Store the invoice reference separately from the captured payment. Older
// direct links can still be reconciled, but creation always uses /invoices.
export async function connectRoyaltyInvoices({ shopId, secret, request, receiptProfile }) {
  const merchant = await connectYooKassaMerchant({ shopId, secret, request, receiptProfile, test: false });
  const customer = receiptCustomer(receiptProfile);
  const canCreate = Boolean(customer && merchant.canCreate);

  async function checkout({ requestId, amountMinor, partnerId, month, paymentId, expiresAt }) {
    if (!operationId.test(requestId ?? '')) throw new Error('Укажите UUID операции');
    const amount = rubles(amountMinor);
    let invoice;
    if (paymentId !== undefined) {
      if (typeof paymentId !== 'string' || !paymentId) throw new Error('Нет идентификатора операции');
      if (!paymentId.startsWith(prefix)) return merchant.checkout({ requestId, amountMinor, paymentId });
      const id = paymentId.slice(prefix.length);
      if (!providerId.test(id)) throw new Error('Неверный идентификатор счёта');
      invoice = await merchant.call('/invoices/' + id);
    } else {
      if (!canCreate || !merchant.matchesReceipt(partnerId, month)) throw new Error('Проверьте параметры чека');
      if (!(Date.parse(expiresAt) > Date.now()) || BigInt(amountMinor) < 100n) {
        throw new Error('Проверьте срок действия и сумму счёта');
      }
      const receipt = royaltyReceipt(customer, month, amount);
      const description = receipt.items[0].description;
      const metadata = { purpose, request_id: requestId };
      invoice = await merchant.call('/invoices', {
        key: requestId,
        body: {
          payment_data: { amount, capture: true, description, metadata, receipt },
          cart: [{ description, quantity: 1, price: amount }],
          delivery_method_data: { type: 'self' },
          expires_at: expiresAt, description, metadata,
        },
      });
    }
    const item = Array.isArray(invoice?.cart) && invoice.cart.length === 1 && invoice.cart[0];
    if (typeof invoice?.id !== 'string' || !providerId.test(invoice.id) ||
        (paymentId && prefix + invoice.id !== paymentId) ||
        invoice.metadata?.request_id !== requestId || invoice.metadata?.purpose !== purpose ||
        !['pending', 'canceled', 'succeeded'].includes(invoice.status) ||
        Number(item?.quantity) !== 1 || item.discount_price != null) {
      throw new Error('ЮKassa не подтвердила счёт роялти');
    }
    checkAmount(item.price, amount);
    const result = { id: prefix + invoice.id, status: invoice.status };
    if (invoice.status === 'pending') {
      if (!Number.isFinite(Date.parse(invoice.expires_at))) throw new Error('Нет срока действия счёта');
      return { ...result, expires_at: invoice.expires_at,
        payment_url: payLink(invoice.delivery_method?.type === 'self' ? invoice.delivery_method.url : null) };
    }
    const details = invoice.payment_details;
    if (invoice.status === 'canceled' && (!details || details.status === 'canceled')) return result;
    if (invoice.status !== 'succeeded' || details?.status !== 'succeeded' ||
        typeof details.id !== 'string' || !providerId.test(details.id)) {
      throw new Error('Платёж по счёту требует сверки');
    }
    const payment = await merchant.checkout({ requestId, amountMinor, paymentId: details.id });
    if (payment.invoice_id !== invoice.id || payment.status !== 'succeeded' || !Number.isFinite(Date.parse(payment.paid_at))) {
      throw new Error('ЮKassa не подтвердила поступление по этому счёту');
    }
    return { ...result, payment_id: payment.id, paid_at: payment.paid_at,
      receipt_registration: payment.receipt_registration ?? 'unknown' };
  }

  return { canCreate, matchesReceipt: merchant.matchesReceipt, checkout };
}
