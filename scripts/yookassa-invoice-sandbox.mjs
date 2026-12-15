import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const api = 'https://api.yookassa.ru/v3';
const sandboxPurpose = 'bron_royalty_sandbox';
const operationId = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
const providerId = /^[\da-z_-]{1,128}$/i;

function rubles(minor) {
  if (typeof minor !== 'string' || !/^[1-9]\d*$/.test(minor)) throw new Error('Укажите положительную сумму в копейках');
  const formatted = minor.padStart(3, '0');
  return { value: `${formatted.slice(0, -2)}.${formatted.slice(-2)}`, currency: 'RUB' };
}

function checkAmount(amount, expected) {
  if (amount?.value !== expected.value || amount?.currency !== expected.currency) {
    throw new Error('Сумма или валюта в ответе ЮKassa отличается от запрошенной');
  }
}

function payLink(delivery) {
  try {
    const url = new URL(delivery?.url);
    if (delivery.type === 'self' && url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        (url.hostname === 'yookassa.ru' || url.hostname.endsWith('.yookassa.ru'))) return url.href;
  } catch { /* The provider did not return a usable URL. */ }
  throw new Error('ЮKassa не вернула ссылку на тестовый счёт');
}

export async function connectYooKassaSandbox({ shopId, secret, request = fetch }) {
  if (!/^\d+$/.test(shopId ?? '') || !secret?.startsWith('test_')) throw new Error('Нужны реквизиты тестового магазина ЮKassa');

  async function call(path, { body, key } = {}) {
    const headers = { Authorization: `Basic ${Buffer.from(`${shopId}:${secret}`).toString('base64')}`, Accept: 'application/json' };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Idempotence-Key'] = key;
    }
    const response = await request(`${api}${path}`, {
      method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Тестовый API ЮKassa вернул HTTP ${response.status}`);
    }
    return response.json();
  }

  const shop = await call('/me');
  if (shop?.test !== true || shop.status !== 'enabled' || String(shop.account_id) !== shopId) {
    throw new Error('ЮKassa не подтвердила доступ к указанному тестовому магазину');
  }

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
      result.payment_url = payLink(invoice.delivery_method);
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
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    invoice: { type: 'string' }, request: { type: 'string' }, expires: { type: 'string' }, amount: { type: 'string' },
  } });
  if (values.invoice ? values.request || values.expires : !values.request || !values.expires) {
    throw new Error('Укажите --invoice для сверки или --request и --expires для выставления тестового счёта');
  }
  const sandbox = await connectYooKassaSandbox({ shopId: process.env.YOOKASSA_TEST_SHOP_ID, secret: process.env.YOOKASSA_TEST_SECRET });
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
