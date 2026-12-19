import { expect, it, vi } from 'vitest';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { connectYooKassaSandbox } from '../../scripts/yookassa-invoice-sandbox.mjs';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { connectYooKassaMerchant } from '../../scripts/yookassa-checkout.mjs';

const shop = { account_id: '123', test: true, status: 'enabled' };
const config = { shopId: shop.account_id, secret: 'test_fixture' };
const amount = { value: '147.31', currency: 'RUB' };
const requestId = '022bb3ff-aa3c-4c8f-ab85-acd7eb331946';
const paymentUrl = 'https://yookassa.ru/invoices/fixture';
const invoice = {
  id: 'in-fixture', status: 'pending',
  metadata: { purpose: 'bron_royalty_sandbox', request_id: requestId },
  cart: [{ quantity: '1', price: amount }],
  delivery_method: { type: 'self', url: paymentUrl },
  expires_at: '2027-01-01T10:00:00.000Z',
};

it('проверяет тестовый режим магазина до выдачи доступа к созданию счёта', async () => {
  const request = vi.fn(async () => Response.json({ ...shop, test: false }));
  await expect(connectYooKassaSandbox({ ...config, secret: 'live_fixture', request })).rejects.toThrow('тестового магазина');
  expect(request).not.toHaveBeenCalled();
  await expect(connectYooKassaSandbox({ ...config, request })).rejects.toThrow('не подтвердила');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('https://api.yookassa.ru/v3/me', expect.objectContaining({ method: 'GET', redirect: 'error' }));
});

it('передаёт точную сумму рублями и сохраняет ключ и тело при повторе', async () => {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValueOnce(Response.json(shop));
  request.mockRejectedValueOnce(new TypeError('network lost after submission'));
  request.mockResolvedValueOnce(Response.json(invoice));
  const sandbox = await connectYooKassaSandbox({ ...config, request });
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  const attempt = { amountMinor: '14731', requestId, expiresAt };
  await expect(sandbox.issue(attempt)).rejects.toThrow('network lost');
  await expect(sandbox.issue(attempt)).resolves.toMatchObject({ id: invoice.id, payment_url: paymentUrl, amount });
  const [, first, repeat] = request.mock.calls;
  expect(first[0]).toBe('https://api.yookassa.ru/v3/invoices');
  expect(first[1]).toMatchObject({ method: 'POST', headers: { 'Idempotence-Key': requestId } });
  expect(repeat[1].body).toBe(first[1].body);
  expect(repeat[1].headers).toEqual(first[1].headers);
  expect(JSON.parse(String(first[1].body))).toMatchObject({
    payment_data: { amount, capture: true }, delivery_method_data: { type: 'self' }, expires_at: expiresAt,
    metadata: invoice.metadata, cart: [{ price: amount, quantity: 1 }],
  });
});

it('сверяет сумму, магазин и принадлежность оплаты к тому же тестовому счёту', async () => {
  const paidInvoice = { ...invoice, status: 'succeeded', payment_details: { id: 'payment-fixture' }, delivery_method: undefined };
  const payment = {
    id: 'payment-fixture', test: true, status: 'succeeded', paid: true, invoice_details: { id: invoice.id },
    amount, recipient: { account_id: shop.account_id }, captured_at: '2026-12-15T16:30:00Z',
  };
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValueOnce(Response.json(shop));
  const sandbox = await connectYooKassaSandbox({ ...config, request });
  request.mockResolvedValueOnce(Response.json(paidInvoice));
  request.mockResolvedValueOnce(Response.json({ ...payment, invoice_details: { id: 'other-invoice' } }));
  await expect(sandbox.read({ invoiceId: invoice.id, amountMinor: '14731' })).rejects.toThrow('по этому счёту');
  request.mockResolvedValueOnce(Response.json(invoice));
  await expect(sandbox.read({ invoiceId: invoice.id, amountMinor: '14730' })).rejects.toThrow('Сумма или валюта');
  request.mockResolvedValueOnce(Response.json(paidInvoice));
  request.mockResolvedValueOnce(Response.json(payment));
  await expect(sandbox.read({ invoiceId: invoice.id, amountMinor: '14731' })).resolves.toEqual({
    id: invoice.id, status: 'succeeded', amount, payment_id: payment.id, paid_at: payment.captured_at,
  });
});

it('проверяет отдельно тестовую платёжную ссылку и связь со своей операцией', async () => {
  const confirmationUrl = 'https://yoomoney.ru/checkout/payments/fixture';
  const fixture = {
    id: 'checkout-fixture', status: 'pending', test: true, paid: false, amount,
    recipient: { account_id: shop.account_id }, metadata: { request_id: requestId, purpose: 'bron_royalty_checkout_check' },
    confirmation: { type: 'redirect', confirmation_url: confirmationUrl },
  };
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValueOnce(Response.json(shop));
  request.mockResolvedValueOnce(Response.json(fixture));
  const sandbox = await connectYooKassaSandbox({ ...config, request });
  const operation = { requestId, amountMinor: '14731' };
  await expect(sandbox.checkout(operation)).resolves.toMatchObject({ status: 'pending', payment_url: confirmationUrl, amount });
  expect(request.mock.calls[1][0]).toBe('https://api.yookassa.ru/v3/payments');
  expect(request.mock.calls[1][1].headers).toMatchObject({ 'Idempotence-Key': requestId });
  request.mockResolvedValueOnce(Response.json({ ...fixture, status: 'succeeded', paid: true, captured_at: '2026-12-15T17:00:00Z' }));
  await expect(sandbox.checkout({ ...operation, paymentId: fixture.id })).resolves.toEqual({
    id: fixture.id, status: 'succeeded', amount, paid_at: '2026-12-15T17:00:00Z',
  });
  request.mockResolvedValueOnce(Response.json({ ...fixture, metadata: { ...fixture.metadata, request_id: 'other' } }));
  await expect(sandbox.checkout({ ...operation, paymentId: fixture.id })).rejects.toThrow('указанной операции');
});

it('пилот использует рабочий магазин и возвращает покупателя на главную', async () => {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  await expect(connectYooKassaMerchant({ ...config, request, test: false })).rejects.toThrow('рабочего магазина');
  expect(request).not.toHaveBeenCalled();
  const liveConfig = { shopId: config.shopId, secret: 'live_fixture', test: false, request };
  request.mockResolvedValueOnce(Response.json(shop));
  await expect(connectYooKassaMerchant(liveConfig)).rejects.toThrow('не подтвердила');
  request.mockResolvedValueOnce(Response.json({ ...shop, test: false, payment_methods: ['bank_card'] }));
  const live = await connectYooKassaMerchant(liveConfig);
  request.mockResolvedValueOnce(Response.json({
    id: 'pilot-payment', status: 'pending', test: false, amount, recipient: { account_id: shop.account_id },
    metadata: { request_id: requestId, purpose: 'bron_royalty_checkout' },
    confirmation: { type: 'redirect', confirmation_url: paymentUrl },
  }));
  await expect(live.checkout({ requestId, amountMinor: '14731' })).resolves.toMatchObject({ status: 'pending', payment_url: paymentUrl });
  const [, init] = request.mock.calls.at(-1)!;
  expect(JSON.parse(String(init.body))).toMatchObject({
    amount, capture: true, confirmation: { type: 'redirect', return_url: 'https://app.bronservis.ru/#/' },
  });
});

const liveShop = { ...shop, test: false, payment_methods: ['bank_card'], itn: 'private' };
const merchant = { shopId: shop.account_id, secret: 'live_fixture', test: false };

it('проверяет только свой рабочий магазин одним GET и не выдаёт реквизиты в сводке', async () => {
  const request = vi.fn(async () => Response.json(liveShop));
  const live = await connectYooKassaMerchant({ ...merchant, request });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('https://api.yookassa.ru/v3/me', expect.objectContaining({ method: 'GET', redirect: 'error' }));
  expect(live.checks).toEqual({ bank_card: true, currency_mismatch: false, receipts: 'not_configured' });
  expect(live.canCreate).toBe(true);
});

it.each([{ account_id: '456' }, { test: true }, { status: 'disabled' }])('отклоняет чужой или недоступный магазин %j', async patch => {
  const request = vi.fn(async () => Response.json({ ...liveShop, ...patch }));
  await expect(connectYooKassaMerchant({ ...merchant, request })).rejects.toThrow('не подтвердила');
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  { payment_methods: ['sbp'] }, { payment_methods: undefined }, { currency: 'KZT' },
  { fiscalization: { enabled: true, provider: 'atol' } }, { fiscalization_enabled: true },
  { fiscalization: {} }, { fiscalization: { enabled: false }, fiscalization_enabled: true },
])('запрещает новую ссылку, сохраняя проверку ранее выданной при %j', async patch => {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValueOnce(Response.json({ ...liveShop, ...patch }));
  const live = await connectYooKassaMerchant({ ...merchant, request });
  expect(live.canCreate).toBe(false);
  const operation = { requestId, amountMinor: '14731' };
  await expect(live.checkout(operation)).rejects.toThrow('настройки чеков');
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(Response.json({
    id: 'existing', status: 'succeeded', paid: true, test: false, amount, recipient: { account_id: shop.account_id },
    captured_at: '2026-12-15T17:00:00Z', metadata: { request_id: requestId, purpose: 'bron_royalty_checkout' },
  }));
  await expect(live.checkout({ ...operation, paymentId: 'existing' })).resolves.toMatchObject({ status: 'succeeded' });
  expect(request.mock.calls[1][1].method).toBe('GET');
});

it('не зачитывает оплату сайта финдиректора с той же суммой в общем магазине', async () => {
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  request.mockResolvedValueOnce(Response.json(liveShop));
  const live = await connectYooKassaMerchant({ ...merchant, request });
  request.mockResolvedValueOnce(Response.json({
    id: 'website', status: 'succeeded', paid: true, test: false, amount, recipient: { account_id: shop.account_id },
    metadata: { request_id: requestId, purpose: 'website' },
  }));
  await expect(live.checkout({ requestId, amountMinor: '14731', paymentId: 'website' })).rejects.toThrow('указанной операции');
});
