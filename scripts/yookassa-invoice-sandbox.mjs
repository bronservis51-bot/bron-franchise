import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { checkAmount, connectYooKassaMerchant, operationId, payLink, providerId, rubles } from './yookassa-checkout.mjs';

const sandboxPurpose = 'bron_royalty_sandbox';

export async function connectYooKassaSandbox({ shopId, secret, request = fetch, receiptMonth }) {
  const receiptProfile = receiptMonth === undefined ? undefined
    : { month: receiptMonth, mode: 'full_payment', email: 'royalty-test@example.com' };
  const { call, checkout } = await connectYooKassaMerchant({ shopId, secret, test: true, request, receiptProfile });

  async function inspect(invoice, expectedAmount) {
    if (typeof invoice?.id !== 'string' || !providerId.test(invoice.id) || invoice.metadata?.purpose !== sandboxPurpose ||
        !['pending', 'succeeded', 'canceled'].includes(invoice.status)) {
      throw new Error('ЮKassa не подтвердила тестовый счёт по роялти');
    }
    const [item] = Array.isArray(invoice.cart) ? invoice.cart : [];
    if (invoice.cart?.length !== 1 || Number(item?.quantity) !== 1 || item.discount_price) {
      throw new Error('Ответ ЮKassa не соответствует одной позиции тестового счёта');
    }
    checkAmount(item.price, expectedAmount);
    const result = { id: invoice.id, status: invoice.status, amount: expectedAmount };
    if (invoice.status === 'pending') {
      result.payment_url = payLink(invoice.delivery_method?.type === 'self' ? invoice.delivery_method.url : null);
      result.expires_at = invoice.expires_at;
    }
    if (invoice.status === 'succeeded') {
      const paymentId = invoice.payment_details?.id;
      if (typeof paymentId !== 'string' || !providerId.test(paymentId)) throw new Error('ЮKassa не вернула идентификатор тестовой оплаты');
      const payment = await call(`/payments/${paymentId}`);
      checkAmount(payment.amount, expectedAmount);
      if (payment.id !== paymentId || payment.test !== true || payment.status !== 'succeeded' || payment.paid !== true ||
          payment.invoice_details?.id !== invoice.id || String(payment.recipient?.account_id) !== shopId) {
        throw new Error('ЮKassa не подтвердила тестовую оплату по этому счёту');
      }
      result.payment_id = payment.id;
      result.paid_at = payment.captured_at;
    }
    return result;
  }

  return {
    async issue({ amountMinor, requestId, expiresAt }) {
      if (!operationId.test(requestId ?? '')) throw new Error('Параметр --request должен содержать UUID операции');
      if (new Date(expiresAt).toJSON() !== expiresAt || Date.parse(expiresAt) <= Date.now()) {
        throw new Error('Укажите будущий срок действия счёта в формате ISO 8601 UTC');
      }
      const amount = rubles(amountMinor);
      const description = 'Тестовый счёт за роялти';
      const invoice = await call('/invoices', {
        key: requestId,
        body: {
          payment_data: { amount, capture: true },
          cart: [{ description, quantity: 1, price: amount }],
          delivery_method_data: { type: 'self' },
          expires_at: expiresAt,
          description,
          metadata: { purpose: sandboxPurpose, request_id: requestId },
        },
      });
      if (invoice?.metadata?.request_id !== requestId) throw new Error('ЮKassa вернула счёт с другим ключом операции');
      return inspect(invoice, amount);
    },
    async read({ invoiceId, amountMinor }) {
      if (!providerId.test(invoiceId ?? '')) throw new Error('Укажите идентификатор счёта в параметре --invoice');
      const amount = rubles(amountMinor);
      const invoice = await call(`/invoices/${invoiceId}`);
      if (invoice?.id !== invoiceId) throw new Error('ЮKassa вернула другой счёт');
      return inspect(invoice, amount);
    },
    checkout,
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    invoice: { type: 'string' }, request: { type: 'string' }, expires: { type: 'string' }, amount: { type: 'string' },
    'receipt-month': { type: 'string' }, checkout: { type: 'boolean' }, payment: { type: 'string' },
  } });
  if (values.checkout && (values.invoice || values.expires || !values.request)) {
    throw new Error('Для --checkout укажите --request, --amount и, при сверке, --payment');
  }
  if (!values.checkout && (values.payment || (values.invoice ? values.request || values.expires : !values.request || !values.expires))) {
    throw new Error('Укажите --invoice для сверки или --request и --expires для выставления тестового счёта');
  }
  const receiptMonth = values['receipt-month'];
  if (receiptMonth !== undefined && !values.checkout) throw new Error('Для чека нужен режим --checkout');
  const sandbox = await connectYooKassaSandbox({ receiptMonth, shopId: process.env.YOOKASSA_TEST_SHOP_ID, secret: process.env.YOOKASSA_TEST_SECRET });
  if (values.checkout) {
    const data = await sandbox.checkout({ month: receiptMonth, amountMinor: values.amount, requestId: values.request, paymentId: values.payment });
    console.log(JSON.stringify(data));
    return;
  }
  const data = values.invoice
    ? await sandbox.read({ amountMinor: values.amount, invoiceId: values.invoice })
    : await sandbox.issue({ amountMinor: values.amount, requestId: values.request, expiresAt: values.expires });
  console.log(JSON.stringify(data));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
