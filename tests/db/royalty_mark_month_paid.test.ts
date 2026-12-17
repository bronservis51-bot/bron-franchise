import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const manager = 'fm@demo.example.com';
const owner = 'alpha.owner@demo.example.com';
const employee = '79000000011@staff.bron.local';
const markSql = "select public.financial_operation('royalty_mark_month_paid',$1::jsonb,$2::uuid) as receipt";
const manualSql = "select public.financial_operation('royalty_payment_reviewed',$1::jsonb,$2::uuid)";

let db: TestDb;
let partner: string;
let month: string;
let otherMonth: string;
let current: string;
let paidOn: string;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ month, other_month: otherMonth, current, paid_on: paidOn }] = await db.admin<{
    month: string; other_month: string; current: string; paid_on: string;
  }>(`select (m - interval '1 month')::date::text as month, (m - interval '2 months')::date::text as other_month,
    m::text as current, (now() at time zone 'Europe/Moscow')::date::text as paid_on from app_private.current_month() m`);
  const otherBalance = BigInt(await debt(otherMonth));
  await db.as(manager, 'select public.royalty_manual_add($1,$2,$3,$4)',
    [partner, otherMonth, String(otherBalance < 0n ? 90000n - otherBalance : 90000n), 'Прошлый долг в тесте']);
}, 180_000);

afterAll(async () => db?.db.close());

async function debt(period: string) {
  const [row] = await db.admin<{ value: string }>(
    'select debt_minor::text as value from app_private.royalty_ledger($1) where month=$2', [partner, period]);
  return row.value;
}

const marking = (period: string | null, expected: string) => ({ p_partner: partner, p_month: period, p_expected_debt: expected });

async function partialPayment(period: string, amount: string) {
  await db.as(manager, manualSql, [{ p_partner: partner, p_month: period, p_amount: amount,
    p_paid_on: paidOn, p_note: 'Частичная оплата', p_reviewed: [] }, crypto.randomUUID()]);
}

it('5.2 books the exact remainder for one closed month, preserves unknown bank date and supports undo', async () => {
  const untouched = await debt(otherMonth);
  const original = BigInt(await debt(month));
  expect(original).toBeGreaterThan(137n);
  await partialPayment(month, '137');
  const remaining = await debt(month);
  expect(BigInt(remaining)).toBe(original - 137n);

  const operation = crypto.randomUUID();
  const args = marking(month, remaining);
  const booked = await db.as<{ receipt: { id: string; amount_minor: string } }>(manager, markSql, [args, operation]);
  const result = booked[0].receipt;
  expect(result.amount_minor).toBe(remaining);
  expect(await debt(month)).toBe('0');
  expect(await debt(otherMonth)).toBe(untouched);
  expect(await db.as(manager, markSql, [args, operation])).toEqual(booked);
  await db.expectError(manager, markSql, 'version-conflict', [args, crypto.randomUUID()]);
  await db.expectError(manager, markSql, 'idempotency-conflict', [marking(otherMonth, untouched), operation]);
  expect(await db.admin('select paid_on, month::text, amount_minor::text from public.royalty_payment where id=$1', [result.id]))
    .toEqual([{ paid_on: null, month, amount_minor: remaining }]);
  expect(await db.admin(`select action, diff->>'source' as source from public.audit_event where entity_id=$1`, [result.id]))
    .toContainEqual({ action: 'royalty.payment', source: 'month_balance' });

  await db.as(manager, 'select public.royalty_payment_delete($1)', [result.id]);
  expect(await debt(month)).toBe(remaining);
  expect(await db.as(manager, markSql, [args, operation])).toEqual(booked);
  expect(await debt(month)).toBe(remaining);
});

it('5.2 requires the displayed balance to match after another payment and protects access', async () => {
  const initial = await debt(otherMonth);
  await partialPayment(otherMonth, '263');
  const currentDebt = await debt(otherMonth);
  const args = marking(otherMonth, initial);
  await db.expectError(manager, markSql, 'version-conflict', [args, crypto.randomUUID()]);
  expect(await debt(otherMonth)).toBe(currentDebt);
  await db.expectError(owner, markSql, 'forbidden', [marking(otherMonth, currentDebt), crypto.randomUUID()]);
  await db.expectError(employee, markSql, 'forbidden', [marking(otherMonth, currentDebt), crypto.randomUUID()]);
  await expect(db.as(null, markSql, [args, crypto.randomUUID()])).rejects.toThrow('permission denied');
  const user = await db.userId(manager);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: user, role: 'authenticated', session_id: crypto.randomUUID(),
    })]);
    await tx.exec('set local role authenticated');
    await tx.query(markSql, [marking(otherMonth, currentDebt), crypto.randomUUID()]);
  })).rejects.toThrow('unauthenticated');
  await db.expectError(manager, markSql, 'validation', [marking(current, '100'), crypto.randomUUID()]);
  await db.expectError(manager, markSql, 'validation', [marking(null, '100'), crypto.randomUUID()]);
  await db.expectError(manager, markSql, 'validation', [marking(otherMonth, '0'), crypto.randomUUID()]);
});

it('5.2 avoids booking the same balance while a YooKassa invoice for the month is unresolved', async () => {
  const remaining = await debt(otherMonth);
  await db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,expires_at)
    values ($1,$2,$3,now()+interval '1 day')`, [partner, otherMonth, remaining]);
  await db.expectError(manager, markSql, 'transition-not-allowed', [marking(otherMonth, remaining), crypto.randomUUID()]);
  expect(await debt(otherMonth)).toBe(remaining);
});
