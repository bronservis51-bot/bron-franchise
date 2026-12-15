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

  async function checkout({ amountMinor, requestId, paymentId }) {
    if (!operationId.test(requestId ?? '')) throw new Error('Укажите UUID операции');
    if (paymentId !== undefined && (typeof paymentId !== 'string' || !providerId.test(paymentId))) {
      throw new Error('Укажите идентификатор оплаты');
    }
    const amount = rubles(amountMinor);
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

  return { call, checkout };
}
