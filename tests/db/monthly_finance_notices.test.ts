import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const manager = 'fm@demo.example.com';
const employee = '79000000011@staff.bron.local';
const list = 'select public.notifications_list() as inbox';
const readNotice = 'select public.month_finance_notice_read($1,$2)';
const saveRevenue = 'select public.revenue_save($1,$2,$3,0,null,null)';

interface MonthNotice {
  partner_id: string;
  month: string;
  unread: boolean;
  missing_days: number;
  purchase_state: string;
  purchase_minor: string | null;
  revenue_minor: string;
  net_minor: string;
}

let db: TestDb;
let dates: { current: string; previous: string; older: string; opening: string };
let point: { id: string; partner_id: string };
let counterparty: string;

beforeAll(async () => {
  db = await createTestDb();
  [dates] = await db.admin(`select m::text as current,
    (m - interval '1 month')::date::text as previous, (m - interval '2 months')::date::text as older,
    (m - interval '4 months')::date::text as opening
    from app_private.current_month() m`);
  [point] = await db.admin("select id, partner_id from public.location where code = 'ALPHA-1'");
  await db.admin('update public.location set opened_on=$2, first_opened_on=$2 where id=$1', [point.id, dates.opening]);
  await db.admin('delete from public.daily_revenue where location_id=$1 and day in ($2::date + 3, $3::date + 3)',
    [point.id, dates.older, dates.previous]);
  await db.admin('update public.partner set is_demo=false where id=$1', [point.partner_id]);
  counterparty = crypto.randomUUID();
}, 180_000);

afterAll(async () => db?.db.close());

async function notice(email = owner) {
  const [{ inbox }] = await db.as<{ inbox: { month_finance_notices?: MonthNotice[] } }>(email, list);
  return inbox.month_finance_notices?.find(row => row.partner_id === point.partner_id && row.month === dates.previous);
}

async function locationMonth(month: string) {
  const [row] = await db.admin<{ data: { missing_days: string[]; editable_days: string[]; fact_minor: number } }>(
    'select app_private.location_month(l,$2) as data from public.location l where l.id=$1', [point.id, month]);
  return row.data;
}

it('4.2 removes old reporting gaps for owner and staff while retaining actuals and edits', async () => {
  await db.as(owner, saveRevenue, [point.id, dates.older, 33000]);
  const before = await locationMonth(dates.older);
  const required = await locationMonth(dates.previous);
  expect(before.missing_days.length).toBeGreaterThan(0);
  expect(required.missing_days.length).toBeGreaterThan(0);

  await expect(db.as(employee, 'update public.location set revenue_required_from=$2 where id=$1', [point.id, dates.previous]))
    .rejects.toThrow('permission denied');
  await db.admin('update public.location set revenue_required_from=$2 where id=$1', [point.id, dates.previous]);
  expect(await locationMonth(dates.older)).toMatchObject({ missing_days: [], editable_days: before.editable_days, fact_minor: before.fact_minor });
  expect((await locationMonth(dates.previous)).missing_days).toEqual(required.missing_days);
  await db.as(owner, saveRevenue, [point.id, dates.older, 42000]);
  expect((await locationMonth(dates.older)).fact_minor).toBe(before.fact_minor + 9000);

  const [{ home }] = await db.as<{ home: { locations: { location_id: string; opened_on: string; missing_periods: { from: string }[] }[] } }>(
    employee, 'select public.staff_home() as home');
  const location = home.locations.find(row => row.location_id === point.id)!;
  expect(location.opened_on).toBe(dates.opening);
  expect(location.missing_periods.length).toBeGreaterThan(0);
  expect(location.missing_periods.every(period => period.from >= dates.previous)).toBe(true);
});

it('6.5 shows last month only to authorized viewers and marks it read per account', async () => {
  const first = (await notice())!;
  expect(first).toMatchObject({ month: dates.previous, purchase_state: 'unlinked', purchase_minor: null, unread: true });
  expect(await notice(manager)).toEqual(first);
  expect(await notice(otherOwner)).toBeUndefined();
  expect(await notice(employee)).toBeUndefined();
  await expect(db.as(null, list)).rejects.toThrow('permission denied');
  await expect(db.as(owner, 'select * from app_private.month_finance_notice_seen')).rejects.toThrow('permission denied');
  const args = [point.partner_id, dates.previous];
  await db.expectError(employee, readNotice, 'forbidden', args);
  await db.expectError(otherOwner, readNotice, 'forbidden', args);
  await db.expectError(owner, readNotice, 'forbidden', [point.partner_id, dates.current]);
  const user = await db.userId(owner);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: user, role: 'authenticated', session_id: crypto.randomUUID(),
    })]);
    await tx.exec('set local role authenticated');
    await tx.query(readNotice, args);
  })).rejects.toThrow('unauthenticated');

  await db.as(owner, readNotice, args);
  await db.as(owner, readNotice, args);
  expect(await notice()).toEqual({ ...first, unread: false });
  expect(await notice(manager)).toEqual(first);

  await db.as(owner, saveRevenue, [point.id, dates.previous, 120000]);
  const updated = (await notice())!;
  expect(updated.unread).toBe(false);
  expect(updated.revenue_minor).not.toBe(first.revenue_minor);
});

it('6.4 and 6.5 distinguish a pending sync, a successful zero, and actual net purchases', async () => {
  await db.admin('select app_private.purchase_counterparty_store($1,$2)', [JSON.stringify([
    { id: counterparty, name: 'Франчайзи из справочника', archived: false },
  ]), new Date(Date.now() - 3_000).toISOString()]);
  await db.as(manager, 'select public.manager_purchase_link_save($1,$2,$3,null,true)',
    [point.partner_id, `https://online.moysklad.ru/app/#company/edit?id=${counterparty}`, dates.previous]);
  expect(await notice()).toMatchObject({ purchase_state: 'pending', purchase_minor: null });
  const data = { counterparty_id: counterparty, partner_id: point.partner_id, starts_on: dates.previous, currency: 'RUB' };
  const availableAt = (await db.admin<{ observed: string }>("select (app_private.current_month()::timestamp at time zone 'Europe/Moscow')::text as observed"))[0].observed;
  await db.admin('select app_private.purchase_expense_store($1,$2)', [JSON.stringify([{ ...data, documents: [] }]), availableAt]);
  const empty = (await notice())!;
  expect(empty).toMatchObject({ purchase_state: 'ready', purchase_minor: '0' });
  const documents = [{ id: crypto.randomUUID(), kind: 'demand', document_number: 'Р-1', document_day: dates.previous, amount_minor: 754000 },
    { id: crypto.randomUUID(), kind: 'salesreturn', document_number: 'В-1', document_day: dates.previous, amount_minor: 54000 }];
  await db.admin("select app_private.purchase_expense_store($1,$2::timestamptz + interval '1 millisecond')",
    [JSON.stringify([{ ...data, documents }]), availableAt]);
  const actual = (await notice())!;
  expect(actual).toMatchObject({ purchase_state: 'ready', purchase_minor: '700000' });
  expect(BigInt(actual.net_minor)).toBe(BigInt(empty.net_minor) - 700000n);
});

it('6.5 shows a new unread notice on the first day of the next month', async () => {
  await db.as(owner, readNotice, [point.partner_id, dates.previous]);
  await db.admin(`create or replace function app_private.current_month() returns date language sql stable as $$
    select (date_trunc('month', now() at time zone 'Europe/Moscow') + interval '1 month')::date
  $$`);
  const [{ inbox }] = await db.as<{ inbox: { month_finance_notices: MonthNotice[] } }>(owner, list);
  expect(inbox.month_finance_notices).toEqual([expect.objectContaining({ month: dates.current, unread: true })]);
  await db.expectError(owner, readNotice, 'forbidden', [point.partner_id, dates.previous]);
});
