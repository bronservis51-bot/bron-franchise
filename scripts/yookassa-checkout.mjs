import { pathToFileURL } from 'node:url';

const api = 'https://api.yookassa.ru/v3';
export const operationId = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const providerId = /^[\da-z_-]{1,128}$/i;

export function rubles(minor) {
  if (typeof minor !== 'string' || !/^[1-9]\d*$/.test(minor)) throw new Error('Укажите положительную сумму в копейках');
  const formatted = minor.padStart(3, '0');
  return { value: `${formatted.slice(0, -2)}.${formatted.slice(-2)}`, currency: 'RUB' };
}

export function checkAmount(amount, expected) {
  if (amount?.value !== expected.value || amount?.currency !== expected.currency) {
    throw new Error('Сумма или валюта в ответе ЮKassa отличается от запрошенной');
  }
}

export function payLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && url.href.length <= 2048 &&
        /^(?:[a-z0-9-]+\.)*(?:yookassa|yoomoney)\.ru$/.test(url.hostname)) return url.href;
  } catch { /* The provider did not return a usable URL. */ }
  throw new Error('ЮKassa не вернула ссылку на оплату');
}

export async function connectYooKassaMerchant({ shopId, secret, test, request = fetch }) {
  if (!/^\d+$/.test(shopId ?? '') || typeof test !== 'boolean' ||
      typeof secret !== 'string' || !secret.startsWith(test ? 'test_' : 'live_')) {
    throw new Error(test ? 'Нужны реквизиты тестового магазина ЮKassa' : 'Нужны реквизиты рабочего магазина ЮKassa');
  }
  const purpose = test ? 'bron_royalty_checkout_check' : 'bron_royalty_checkout';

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
      const label = test ? 'Тестовый API' : 'API';
      throw new Error(`${label} ЮKassa вернул HTTP ${response.status}`);
    }
    return response.json();
  }

  const shop = await call('/me');
  if (shop?.test !== test || shop.status !== 'enabled' || String(shop.account_id) !== shopId) {
    throw new Error('ЮKassa не подтвердила доступ к указанному магазину и его режим');
  }

  // Only expose the settings needed for the pilot. Never print the shop response.
  let receipts = 'unknown';
  if (shop.fiscalization?.enabled === true || shop.fiscalization_enabled === true) receipts = 'enabled';
  else if (shop.fiscalization_enabled === false || shop.fiscalization_enabled === undefined) {
    if (shop.fiscalization === undefined) receipts = 'not_configured';
    else if (shop.fiscalization?.enabled === false) receipts = 'disabled';
  }
  const checks = {
    bank_card: Array.isArray(shop.payment_methods) && shop.payment_methods.includes('bank_card'),
    currency_mismatch: shop.currency !== undefined && shop.currency !== 'RUB',
    receipts,
  };
  // The current checkout does not send a receipt. Keep polling previous payments
  // if the merchant changes settings after a link has been issued.
  const canCreate = checks.bank_card && !checks.currency_mismatch &&
    ['disabled', 'not_configured'].includes(checks.receipts);

  async function checkout({ amountMinor, requestId, paymentId }) {
    if (!operationId.test(requestId ?? '')) throw new Error('Укажите UUID операции');
    if (paymentId !== undefined && (typeof paymentId !== 'string' || !providerId.test(paymentId))) {
      throw new Error('Укажите идентификатор оплаты');
    }
    const amount = rubles(amountMinor);
    if (!test && !paymentId && !canCreate) throw new Error('Проверьте приём карт, валюту и настройки чеков ЮKassa');
    const payment = paymentId ? await call(`/payments/${paymentId}`) : await call('/payments', {
      key: requestId,
      body: {
        amount, capture: true, payment_method_data: { type: 'bank_card' },
        description: test ? 'Тестовая оплата роялти' : 'Оплата роялти',
        confirmation: { type: 'redirect', return_url: 'https://app.bronservis.ru/#/' },
        metadata: { purpose, request_id: requestId },
      },
    });
    checkAmount(payment?.amount, amount);
    if (typeof payment.id !== 'string' || !providerId.test(payment.id) || (paymentId && paymentId !== payment.id) ||
        payment.test !== test || String(payment.recipient?.account_id) !== shopId ||
        payment.metadata?.purpose !== purpose || payment.metadata?.request_id !== requestId ||
        !['pending', 'succeeded', 'canceled'].includes(payment.status) || (payment.status === 'succeeded' && payment.paid !== true)) {
      throw new Error('ЮKassa не подтвердила оплату для указанной операции');
    }
    const result = { id: payment.id, status: payment.status, amount };
    if (payment.status === 'pending') {
      result.payment_url = payLink(payment.confirmation?.type === 'redirect' ? payment.confirmation.confirmation_url : null);
    }
    if (payment.status === 'succeeded') result.paid_at = payment.captured_at;
    return result;
  }

  return { call, checkout, checks, canCreate };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--check-shop') {
    console.error('Используйте --check-shop без других параметров');
    process.exitCode = 1;
  } else {
    try {
      const { checks, canCreate } = await connectYooKassaMerchant({
        shopId: process.env.YOOKASSA_LIVE_SHOP_ID, secret: process.env.YOOKASSA_LIVE_SECRET, test: false,
      });
      console.log(JSON.stringify({ live_shop_verified: true, ...checks }));
      if (!canCreate) process.exitCode = 2;
    } catch {
      console.error('Не удалось проверить рабочий магазин. Проверьте подключение и реквизиты в хранилище.');
      process.exitCode = 1;
    }
  }
}
