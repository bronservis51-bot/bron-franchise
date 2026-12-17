import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const manager = 'fm@demo.example.com';
const owner = 'alpha.owner@demo.example.com';
const counterparty = 'c4000000-0000-4000-8000-000000000001';
const otherCounterparty = 'c4000000-0000-4000-8000-000000000002';
const documentId = 'c4000000-0000-4000-8000-000000000003';
const reference = `https://online.moysklad.ru/app/#company/edit?id=${counterparty}`;
const listSql = 'select public.manager_purchase_links($1) as links';
const previewSql = 'select public.manager_purchase_link_preview($1,$2,$3) as preview';
const saveSql = 'select public.manager_purchase_link_save($1,$2,$3,$4,$5)';
const enableSql = 'select public.manager_purchase_link_enable($1,$2,$3)';
const storeSql = 'select app_private.purchase_expense_store($1::jsonb,$2) as updated';
const financeSql = 'select public.finance_my($1::date,$2::uuid) as report';
let db: TestDb;
let partner: string;
let otherPartner: string;
let points: string[];
let month: string;
let observed: number;

interface Report {
  current: { expenses_minor: number; revenue_minor: number };
  expenses: Array<{ source?: string; amount_minor: number; category: string; document_day?: string }>;
}

beforeAll(async () => {
  db = await createTestDb();
  const [scope] = await db.admin<{ partner: string; other_partner: string; month: string }>(`
    select p.id as partner, (select id from public.partner where code='BETA') as other_partner,
      (app_private.current_month()-interval '6 months')::date::text as month
    from public.partner p where p.code='ALPHA'`);
  ({ partner, other_partner: otherPartner, month } = scope);
  const matchingPoints = await db.admin<{ id: string }>("select id from public.location where code in ('ALPHA-1','ALPHA-2') order by code");
  points = matchingPoints.map(row => row.id);
  observed = Date.now() - 10_000;
  await db.admin('update public.partner set is_demo=false where id=any($1::uuid[])', [[partner, otherPartner]]);
  await db.admin('update public.location set is_demo=false where id=any($1::uuid[])', [points]);
  await db.admin('select app_private.purchase_counterparty_store($1::jsonb,$2)', [JSON.stringify([
    { id: counterparty, name: 'Франчайзи из справочника', archived: false },
    { id: otherCounterparty, name: 'Архивная карточка', archived: true },
  ]), new Date(observed).toISOString()]);
}, 180_000);

afterAll(async () => db?.db.close());

async function report(location: string | null = null) {
  return (await db.as<{ report: Report }>(owner, financeSql, [month, location]))[0].report;
}

function upload(amount: number, kind: 'demand' | 'salesreturn', offset: number) {
  return db.admin(storeSql, [JSON.stringify([{ counterparty_id: counterparty, partner_id: partner, starts_on: month,
    currency: 'RUB', documents: [{ id: documentId, kind, document_number: 'Т-20', document_day: month, amount_minor: amount }],
  }]), new Date(observed + offset).toISOString()]);
}

it('показывает карточку из справочника менеджеру и защищает сведения, принадлежность и повтор сохранения', async () => {
  await db.expectError(owner, previewSql, 'forbidden', [partner, reference, month]);
  await db.expectError(owner, saveSql, 'forbidden', [partner, reference, month, null, false]);
  await expect(db.as(null, listSql, [partner])).rejects.toThrow('permission denied');
  await expect(db.as(owner, 'select name from app_private.purchase_counterparty_catalog')).rejects.toThrow('permission denied');
  const managerId = await db.userId(manager);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: managerId, role: 'authenticated', session_id: 'c4000000-0000-4000-8000-000000000009',
    })]);
    await tx.exec('set local role authenticated');
    await tx.query(saveSql, [partner, reference, month, null, false]);
  })).rejects.toThrow('unauthenticated');
  await db.expectError(manager, previewSql, 'validation', [partner, `https://example.invalid/${counterparty}`, month]);
  await db.expectError(manager, previewSql, 'not-found', [partner, otherCounterparty, month]);
  expect(await db.as(manager, previewSql, [partner, reference, month])).toEqual([
    { preview: { id: counterparty, name: 'Франчайзи из справочника', manual_count: 0 } },
  ]);
  await db.as(owner, 'select public.expense_save(null,$1,$2,$3,$4,null)', [month, null, 'Плёнки и материалы', 7000]);
  await db.expectError(manager, saveSql, 'validation', [partner, reference, month, null, false]);
  await db.as(manager, saveSql, [partner, reference, month, null, true]);
  await db.as(manager, saveSql, [partner, reference, month, null, true]);
  await db.expectError(manager, previewSql, 'validation', [otherPartner, reference, month]);
  expect(await db.as(manager, listSql, [partner])).toEqual([{ links: [expect.objectContaining({ id: counterparty, active: true })] }]);
  await expect(db.admin('update app_private.supply_counterparty set partner_id=$1 where counterparty_id=$2',
    [otherPartner, counterparty])).rejects.toThrow('validation');
});

it('распределяет общий закуп по выручке с точностью до копейки и сохраняет общий итог', async () => {
  expect(await upload(10003, 'demand', 10)).toEqual([{ updated: true }]);
  expect((await report(points[0])).expenses.some(row => row.source === 'moysklad')).toBe(false);
  await db.as(owner, 'select public.revenue_save($1,$2,60000,0,null,null)', [points[0], month]);
  await db.as(owner, 'select public.revenue_save($1,$2,40000,0,null,null)', [points[1], month]);
  const [all, first, second] = await Promise.all([report(), report(points[0]), report(points[1])]);
  expect(all.expenses.filter(row => row.source === 'moysklad')).toEqual([
    expect.objectContaining({ category: 'Закуп', amount_minor: 10003, document_day: month }),
  ]);
  expect(all.current.expenses_minor).toBe(17003);
  expect(first.expenses.filter(row => row.source === 'moysklad')).toEqual([
    expect.objectContaining({ category: 'Доля общих закупок', amount_minor: 6002 }),
  ]);
  expect(first.current.expenses_minor).toBe(6002);
  expect(second.current.expenses_minor).toBe(4001);
  expect(await upload(10003, 'salesreturn', 20)).toEqual([{ updated: true }]);
  expect((await report(points[0])).current.expenses_minor).toBe(-6002);
  expect((await report(points[1])).current.expenses_minor).toBe(-4001);
});

it('приостанавливает только обновление и сохраняет ранее учтённые закупки', async () => {
  const before = await report();
  await db.expectError(owner, enableSql, 'forbidden', [partner, counterparty, false]);
  await db.as(manager, enableSql, [partner, counterparty, false]);
  expect(await report()).toEqual(before);
  await expect(upload(1200, 'demand', 30)).rejects.toThrow('version-conflict');
  await db.as(manager, enableSql, [partner, counterparty, true]);
  expect(await upload(1200, 'demand', 40)).toEqual([{ updated: true }]);
  expect((await report()).current.expenses_minor).toBe(8200);
});
