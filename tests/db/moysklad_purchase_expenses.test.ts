import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const manager = 'fm@demo.example.com';
const counterparty = 'c3000000-0000-4000-8000-000000000001';
const shipment = 'c3000000-0000-4000-8000-000000000002';
const refund = 'c3000000-0000-4000-8000-000000000003';
const storeSql = 'select app_private.purchase_expense_store($1::jsonb,$2) as updated';
const financeSql = 'select public.finance_my($1::date,$2::uuid) as report';
let db: TestDb;
let partner: string;
let location: string;
let month: string;
let current: string;
let observed: number;

interface Document {
  id: string;
  kind: 'demand' | 'salesreturn';
  document_number: string;
  document_day: string;
  amount_minor: number;
}

interface Report {
  current: { expenses_minor: number; net_minor: number };
  purchase_sync: { fetched_at: string } | null;
  expenses: Array<{ id: string; source?: string; amount_minor: number }>;
}

beforeAll(async () => {
  db = await createTestDb();
  const [scope] = await db.admin<{ partner: string; location: string; month: string; current: string }>(`
    select p.id as partner,l.id as location,
      (app_private.current_month()-interval '1 month')::date::text as month,
      app_private.current_month()::text as current
    from public.partner p join public.location l on l.partner_id=p.id
    where p.code='ALPHA' and l.code='ALPHA-1'`);
  ({ partner, location, month, current } = scope);
  observed = Date.now() - 10_000;
  await db.admin('update public.partner set is_demo=false where id=$1', [partner]);
  await db.admin('insert into app_private.supply_counterparty(counterparty_id,partner_id) values($1,$2)', [counterparty, partner]);
  await db.admin(`insert into app_private.purchase_expense_scope(counterparty_id,partner_id,location_id,starts_on)
    values($1,$2,$3,$4)`, [counterparty, partner, location, month]);
  await db.as(owner, 'select public.expense_save(null,$1,$2,$3,$4,null)', [month, location, 'Плёнки и материалы', 500]);
}, 180_000);

afterAll(async () => db?.db.close());

function document(id: string, kind: Document['kind'], amount: number, day = month): Document {
  return { id, kind, document_number: kind === 'demand' ? 'П-14' : 'В-18', document_day: day, amount_minor: amount };
}

function upload(documents: Document[], offset: number) {
  return db.admin<{ updated: boolean }>(storeSql, [
    JSON.stringify([{ counterparty_id: counterparty, partner_id: partner, starts_on: month, documents }]),
    new Date(observed + offset).toISOString(),
  ]);
}

async function report(email = owner, point: string | null = null, period = month) {
  return (await db.as<{ report: Report }>(email, financeSql, [period, point]))[0].report;
}

it('показывает пробную выгрузку отдельно и включает подтверждённые закупки в единый ОПиУ', async () => {
  const before = await report();
  const docs = [document(shipment, 'demand', 124000), document(refund, 'salesreturn', 24000)];
  expect(await upload(docs, 10)).toEqual([{ updated: true }]);
  expect(await report()).toEqual(before);
  const preview = await db.admin<{ amount_minor: string }>(`
    select amount_minor::text from app_private.purchase_expense_entries($1,$2,$3,true) order by amount_minor`,
    [partner, month, current]);
  expect(preview.map(r => r.amount_minor)).toEqual(['-24000', '124000']);

  await db.admin('update app_private.purchase_expense_scope set enabled=true where counterparty_id=$1', [counterparty]);
  const active = await report();
  const imported = active.expenses.filter(e => e.source === 'moysklad');
  expect(imported).toEqual(expect.arrayContaining([
    expect.objectContaining({ document_day: month, document_kind: 'demand', amount_minor: 124000 }),
    expect.objectContaining({ document_day: month, document_kind: 'salesreturn', amount_minor: -24000 }),
  ]));
  expect(imported).toHaveLength(2);
  for (const row of imported) expect(row).not.toHaveProperty('document_number');
  expect(active.current.expenses_minor).toBe(before.current.expenses_minor + 100000);
  expect(active.current.net_minor).toBe(before.current.net_minor - 100000);
  expect(active.purchase_sync?.fetched_at).toBeTruthy();
  expect((await report(owner, location)).expenses.filter(e => e.source === 'moysklad')).toEqual(imported);
  const [otherPoint] = await db.admin<{ id: string }>(`select id from public.location where partner_id=$1 and id<>$2 limit 1`, [partner, location]);
  if (otherPoint) expect((await report(owner, otherPoint.id)).expenses.some(e => e.source === 'moysklad')).toBe(false);
  expect((await report(otherOwner)).expenses.some(e => e.source === 'moysklad')).toBe(false);
  const [network] = await db.as<{ report: Report }>(manager,
    'select public.manager_partner_finance($1,$2::date,null) as report', [partner, month]);
  expect(network.report.current.expenses_minor).toBe(active.current.expenses_minor);
  expect(network.report.expenses.filter(e => e.source === 'moysklad')).toEqual(imported);

  const ids = imported.map(row => row.id);
  const exported = await db.admin<{ key: string; amount: string; day: string }>(`
    select key,amount,day from app_private.google_finance_rows($1,$2)
    where key = any($3::text[]) order by amount::bigint`, [month, current, ids.map(id => `expense:${id}`)]);
  expect(exported.map(e => [e.amount, e.day])).toEqual([['-24000', month], ['124000', month]]);
  const [rollup] = await db.as<{ totals: number }>(manager, `
    select (x->>'expenses_minor')::int as totals from jsonb_array_elements(public.manager_economy($1)->'partners') x
    where x->>'partner_id'=$2`, [month, partner]);
  expect(rollup.totals).toBe(active.current.expenses_minor);
  expect(await db.admin('select id from public.expense where id=any($1::uuid[])', [ids])).toEqual([]);
  await db.expectError(owner, "select public.financial_operation('expense_save_repeating',$1::jsonb,gen_random_uuid())",
    'not-found', [JSON.stringify({ p_id: ids[0], p_month: month, p_location: location,
      p_category: 'Плёнки и материалы', p_amount: '1', p_note: null, p_recurring: false })]);
});

it('обновляет отгрузку и возврат по документу, сохраняет корректировку и оставляет прежний снимок при сбое', async () => {
  const before = await report();
  const id = before.expenses.find(e => e.source === 'moysklad' && e.amount_minor === 124000)?.id;
  await db.admin(`insert into app_private.purchase_expense_adjustment(counterparty_id,partner_id,document_id,amount_minor,reason)
    values($1,$2,$3,-500,'Часть поставки уже внесена вручную')`, [counterparty, partner, shipment]);
  const revised = [document(shipment, 'demand', 135000), document(refund, 'salesreturn', 24000, current)];
  expect(await upload(revised, 30)).toEqual([{ updated: true }]);
  const after = await report();
  expect(after.expenses.filter(e => e.source === 'moysklad')).toEqual([
    expect.objectContaining({ id, amount_minor: 134500 }),
  ]);
  expect(await db.admin(`select document_number, source_minor::text, adjusted
    from app_private.purchase_expense_entries($1,$2,$2) where id=$3`, [partner, month, id])).toEqual([
    { document_number: 'П-14', source_minor: '135000', adjusted: true },
  ]);
  expect(after.current.expenses_minor).toBe(before.current.expenses_minor + 34500);
  expect((await report(owner, null, current)).expenses.filter(e => e.source === 'moysklad')).toEqual([
    expect.objectContaining({ document_kind: 'salesreturn', amount_minor: -24000 }),
  ]);
  expect(await upload(revised, 30)).toEqual([{ updated: false }]);
  expect(await upload([], 20)).toEqual([{ updated: false }]);
  await expect(upload([revised[0], revised[0]], 40)).rejects.toThrow('validation');
  expect(await report()).toEqual(after);
  await expect(db.as(owner, 'select documents from app_private.purchase_expense_snapshot')).rejects.toThrow('permission denied');
  await expect(db.as(owner, storeSql, ['[]', new Date(observed + 40).toISOString()])).rejects.toThrow('permission denied');
  expect(await upload([], 50)).toEqual([{ updated: true }]);
  expect((await report()).expenses.some(e => e.source === 'moysklad')).toBe(false);
});

it('включает рублёвые закупки Стамбула и Караганды в валюте их ОПиУ по курсу на дату', async () => {
  const foreign = await db.admin<{ partner_id: string; location_id: string; currency: string }>(`
    select p.id as partner_id,l.id as location_id,p.currency
    from public.partner p join public.location l on l.partner_id=p.id
    where p.code in ('BETA','GAMMA') order by p.currency`);
  const batch = [{ counterparty_id: counterparty, partner_id: partner, starts_on: month, currency: 'RUB', documents: [] as Document[] }];
  for (const [index, target] of foreign.entries()) {
    const id = `c3000000-0000-4000-8000-00000000001${index}`;
    const doc = document(`c3000000-0000-4000-8000-00000000002${index}`, 'demand', 10000);
    await db.admin('update public.partner set is_demo=false where id=$1', [target.partner_id]);
    await db.admin('insert into app_private.supply_counterparty(counterparty_id,partner_id) values($1,$2)', [id, target.partner_id]);
    await db.admin(`insert into app_private.purchase_expense_scope(counterparty_id,partner_id,location_id,starts_on,enabled)
      values($1,$2,$3,$4,true)`, [id, target.partner_id, target.location_id, month]);
    batch.push({ ...target, counterparty_id: id, starts_on: month, documents: [Object.assign(doc, {
      cbr_rate_day: month, cbr_nominal: target.currency === 'KZT' ? 100 : 10,
      cbr_value: target.currency === 'KZT' ? '20.0000' : '10.1000',
    })] });
  }
  expect(await db.admin(storeSql, [JSON.stringify(batch), new Date(observed + 60).toISOString()])).toEqual([{ updated: true }]);
  const [kzt, tryReport] = await Promise.all([report(otherOwner), report('gamma.owner@demo.example.com')]);
  expect(kzt.expenses.filter(row => row.source === 'moysklad')).toEqual([expect.objectContaining({ amount_minor: 50000 })]);
  expect(tryReport.expenses.filter(row => row.source === 'moysklad')).toEqual([expect.objectContaining({ amount_minor: 9901 })]);
  expect(kzt.current.expenses_minor).toBe(50000);
  expect(tryReport.current.expenses_minor).toBe(9901);
  const ids = [...kzt.expenses, ...tryReport.expenses].filter(row => row.source === 'moysklad').map(row => `expense:${row.id}`);
  expect(await db.admin(`select currency,amount from app_private.google_finance_rows($1,$2)
    where key = any($3::text[]) order by currency`, [month, current, ids])).toEqual([
    { currency: 'KZT', amount: '50000' }, { currency: 'TRY', amount: '9901' },
  ]);
  const missingRate = batch.map(row => ({ ...row, documents: row.documents.map(d => ({ ...d, cbr_value: null })) }));
  await expect(db.admin(storeSql, [JSON.stringify(missingRate), new Date(observed + 70).toISOString()])).rejects.toThrow('validation');
  expect(await report('gamma.owner@demo.example.com')).toEqual(tryReport);
});
