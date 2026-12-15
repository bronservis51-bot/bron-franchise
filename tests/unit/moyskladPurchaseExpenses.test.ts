import { afterEach, expect, it, vi } from 'vitest';
// @ts-expect-error server-side JavaScript entry point
import { syncPurchaseExpenses } from '../../scripts/sync-moysklad-purchase-expenses.mjs';

const scope = {
  counterparty_id: 'a3000000-0000-4000-8000-000000000001',
  partner_id: 'a3000000-0000-4000-8000-000000000002',
  starts_on: '2026-12-01',
};
const observed = new Date('2026-12-15T21:15:00Z');
const agent = { meta: { href: `https://api.moysklad.ru/api/remap/1.2/entity/counterparty/${scope.counterparty_id}` } };
const shipment = {
  id: 'a3000000-0000-4000-8000-000000000003', name: 'П-15', agent, applicable: true,
  sum: 56234, moment: '2026-12-15 17:25:00.000',
};
const refund = {
  id: 'a3000000-0000-4000-8000-000000000004', name: 'В-9', agent, applicable: true,
  sum: 6234, moment: '2026-12-16 00:14:00.000', rate: { currency: { code: '643' } },
};

function page(rows: Record<string, unknown>[]) {
  return Response.json({ rows, meta: { size: rows.length, offset: 0 } });
}

function database() {
  return { query: vi.fn().mockResolvedValueOnce({ rows: [scope] }).mockResolvedValueOnce({ rows: [{ updated: true }] }) };
}

afterEach(() => vi.unstubAllGlobals());

it('проверяет валюту и сохраняет проведённые отгрузки и возвраты одним снимком', async () => {
  const fetcher = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(page([{ isoCode: 'RUB', default: true }]))
    .mockResolvedValueOnce(page([shipment]))
    .mockResolvedValueOnce(page([refund]));
  vi.stubGlobal('fetch', fetcher);
  const db = database();
  await expect(syncPurchaseExpenses(db, 'fixture-token', observed))
    .resolves.toEqual({ scopes: 1, documents: 2, updated: true });
  expect(fetcher.mock.calls.map(([url, init]) => [url.pathname.split('/').pop(), init.method ?? 'GET']))
    .toEqual([['currency', 'GET'], ['demand', 'GET'], ['salesreturn', 'GET']]);
  expect(fetcher.mock.calls[1][0].searchParams.get('filter')).toContain('moment<=2026-12-16 00:15:00');
  const [sql, args] = db.query.mock.calls[1];
  expect(sql).toContain('app_private.purchase_expense_store');
  expect(args[1]).toBe(observed.toISOString());
  expect(JSON.parse(args[0])).toEqual([{ ...scope, documents: [
    { id: shipment.id, kind: 'demand', document_number: 'П-15', document_day: '2026-12-15', amount_minor: 56234 },
    { id: refund.id, kind: 'salesreturn', document_number: 'В-9', document_day: '2026-12-16', amount_minor: 6234 },
  ] }]);
});

it('сбой возвратов оставляет предыдущий снимок, даже когда отгрузки успешно прочитаны', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(page([{ isoCode: 'RUB', default: true }]))
    .mockResolvedValueOnce(page([shipment]))
    .mockResolvedValueOnce(new Response(null, { status: 503 })));
  const db = database();
  await expect(syncPurchaseExpenses(db, 'fixture-token', observed)).rejects.toThrow('MoySklad HTTP 503');
  expect(db.query).toHaveBeenCalledTimes(1);
});

it('не записывает расход в неизвестной валюте и не включает чужого контрагента', async () => {
  for (const row of [
    { ...shipment, rate: { currency: { isoCode: 'USD' } } },
    { ...shipment, agent: { meta: { href: 'https://api.moysklad.ru/api/remap/1.2/entity/counterparty/foreign' } } },
  ]) {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(page([{ isoCode: 'RUB', default: true }]))
      .mockResolvedValueOnce(page([row])));
    const db = database();
    await expect(syncPurchaseExpenses(db, 'fixture-token', observed)).rejects.toThrow('out-of-scope');
    expect(db.query).toHaveBeenCalledTimes(1);
  }
});
