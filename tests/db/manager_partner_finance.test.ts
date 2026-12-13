import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const manager = 'fm@demo.example.com';
const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const staff = '79000000011@staff.bron.local';
const managerReportSql = 'select public.manager_partner_finance($1,$2,$3) result';
const ownerReportSql = 'select public.finance_my($1,$2) result';

type Report = {
  location_id: string | null;
  locations: { id: string; status: string }[];
  current: { revenue_minor: number; payroll_minor: number; royalty_minor: number };
  by_location: { location_id: string }[] | null;
  by_staff: { user_id: string; earned_minor: number }[];
  expenses: { id: string; category: string }[];
  royalty: { partner_id: string; payments: { amount_minor: number }[] } | null;
};

let t: TestDb;
let partner: string;
let firstPoint: string;
let oldPoint: string;
let otherPoint: string;
let month: string;
let previous: string;

beforeAll(async () => {
  t = await createTestDb();
  const [fixture] = await t.admin<{
    partner: string; firstPoint: string; oldPoint: string; otherPoint: string; month: string; previous: string;
  }>(`
    select p.partner_id as partner, p.id as "firstPoint",
      (select id from public.location where code = 'ALPHA-2') as "oldPoint",
      (select id from public.location where code = 'BETA-1') as "otherPoint",
      m.month::text, (m.month - interval '1 month')::date::text as previous
    from public.location p
    cross join lateral (
      select date_trunc('month', max(day))::date as month from public.work_shift where location_id = p.id and status = 'closed'
    ) m where p.code = 'ALPHA-1'
  `);
  ({ partner, firstPoint, oldPoint, otherPoint, month, previous } = fixture);
}, 180_000);

afterAll(async () => { await t?.db.close(); });

async function report(user: string, sql: string, args: unknown[]) {
  return (await t.as<{ result: Report }>(user, sql, args))[0].result;
}

async function withoutNetworkPermissions(permissions: string[], check: () => Promise<void>) {
  const removed = await t.admin<{ permission: string }>(
    "delete from public.role_permission where role = 'franchise_manager' and permission = any($1::text[]) returning permission", [permissions]);
  try {
    await check();
  } finally {
    await t.admin("insert into public.role_permission(role, permission) select 'franchise_manager', unnest($1::text[])",
      [removed.map(row => row.permission)]);
  }
}

it('provides the owner report for all and selected points, including historical data and royalty payments', async () => {
  const [{ id: common }] = await t.as<{ id: string }>(owner,
    "select public.expense_save(null,$1,null,'Общий расход для проверки отчета',65000) id", [month]);
  const [{ id: local }] = await t.as<{ id: string }>(owner,
    "select public.expense_save(null,$1,$2,'Расход точки для проверки отчета',45000) id", [month, firstPoint]);
  await t.as(manager,
    "select public.royalty_payment_add($1,$2,173042,current_date,'Платеж для проверки отчета')", [partner, month]);
  const all = await report(manager, managerReportSql, [partner, month, null]);
  expect(all).toEqual(await report(owner, ownerReportSql, [month, null]));
  expect(all.expenses.map(expense => expense.id)).toEqual(expect.arrayContaining([common, local]));
  expect(all.by_staff).not.toEqual([]);
  expect(all.current.payroll_minor).toBeGreaterThan(0);
  expect(all.royalty).toMatchObject({
    partner_id: partner, payments: expect.arrayContaining([expect.objectContaining({ amount_minor: 173042 })]),
  });
  const point = await report(manager, managerReportSql, [partner, month, firstPoint]);
  expect(point).toEqual(await report(owner, ownerReportSql, [month, firstPoint]));
  expect(point.expenses.map(expense => expense.id)).toContain(local);
  expect(point.expenses.map(expense => expense.id)).not.toContain(common);
  expect(point.royalty).toBeNull();
  expect(point.locations.some(location => location.id === otherPoint)).toBe(false);

  await t.admin("update public.location set status = 'closed' where id = $1", [oldPoint]);
  const historical = await report(manager, managerReportSql, [partner, previous, oldPoint]);
  expect(historical).toEqual(await report(owner, ownerReportSql, [previous, oldPoint]));
  expect(historical.locations).toContainEqual(expect.objectContaining({ id: oldPoint, status: 'closed' }));
  expect(historical.current.revenue_minor).toBeGreaterThan(0);
});

it('requires both network permissions, an active session and the selected partner’s point', async () => {
  const args = [partner, month, firstPoint];
  for (const user of [owner, otherOwner, staff]) {
    await t.expectError(user, managerReportSql, 'forbidden', args);
  }
  await t.expectError(owner, managerReportSql, 'forbidden', [crypto.randomUUID(), month, null]);
  await expect(t.as(null, managerReportSql, args)).rejects.toThrow(/permission denied/);
  await t.expectError(manager, managerReportSql, 'not-found', [partner, month, otherPoint]);
  await t.expectError(manager, managerReportSql, 'not-found', [crypto.randomUUID(), month, null]);
  await t.expectError(manager, managerReportSql, 'validation', [partner, null, null]);
  await t.expectError(manager, ownerReportSql, 'forbidden', [month, firstPoint]);

  const sub = await t.userId(manager);
  const [{ id: ownerAssignment }] = await t.admin<{ id: string }>(
    "insert into public.role_assignment(user_id,role,scope_type,scope_id) values($1,'franchisee','partner',$2) returning id", [sub, partner]);
  try {
    for (const permission of ['org.manage', 'revenue.read']) {
      await withoutNetworkPermissions([permission], async () => {
        await t.expectError(manager, managerReportSql, 'forbidden', args);
      });
    }
  } finally {
    await t.admin('delete from public.role_assignment where id = $1', [ownerAssignment]);
  }

  await expect(t.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub, role: 'authenticated', session_id: crypto.randomUUID() })]);
    await tx.exec('set local role authenticated');
    await tx.query(managerReportSql, args);
  })).rejects.toThrow('unauthenticated');

  for (const read of [
    'select app_private.partner_finance_report($1,$2,$3,true,true)',
    'select app_private.partner_finance_royalty($1)',
  ]) {
    const params = read.includes('$3') ? args : [partner];
    await expect(t.as(manager, read, params)).rejects.toThrow(/permission denied/);
  }
});

it('keeps expense and payroll totals without granting named payroll, royalty history, or financial writes', async () => {
  const args = [partner, month, null];
  const full = await report(manager, managerReportSql, args);
  expect(full.by_staff).not.toEqual([]);
  expect(full.royalty).not.toBeNull();
  await withoutNetworkPermissions(['staff.manage', 'staff.view', 'royalty.manage'], async () => {
    const limited = await report(manager, managerReportSql, args);
    expect(limited).toEqual({ ...full, by_staff: [], royalty: null });
    await t.expectError(manager,
      "select public.expense_save(null,$1,$2,'Расход',1000)", 'forbidden', [month, firstPoint]);
    await t.expectError(manager,
      'select public.royalty_payment_add($1,$2,1000,current_date,null)', 'forbidden', [partner, month]);
  });
});
