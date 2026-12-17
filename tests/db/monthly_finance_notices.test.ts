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
  missing_purchase: boolean;
}

let db: TestDb;
let dates: { current: string; previous: string; older: string; opening: string };
let point: { id: string; partner_id: string };
let counterparty: string;
let noticeClock: string;

async function setNoticeClock(defaultTime: string) {
  await db.admin(noticeClock.replace(/DEFAULT now\(\)/i, `DEFAULT (${defaultTime})`));
}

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
  [{ definition: noticeClock }] = await db.admin<{ definition: string }>(
    "select pg_get_functiondef('app_private.month_finance_notice_month(timestamptz)'::regprocedure) as definition");
  expect(noticeClock).toMatch(/DEFAULT now\(\)/i);
  await setNoticeClock("(app_private.current_month() + time '12:00') at time zone 'Europe/Moscow'");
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

async function fillRevenueGaps() {
  const locations = await db.admin<{ id: string; days: string[] }>(
    "select l.id, app_private.location_month(l,$2)->'missing_days' as days from public.location l where l.partner_id=$1",
    [point.partner_id, dates.previous]);
  for (const location of locations) {
    for (const day of location.days) await db.as(owner, saveRevenue, [location.id, day, 0]);
  }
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

it('6.5 starts the previous-month check at 09:00 Moscow time on the first', async () => {
  const [calendar] = await db.admin(`select
    app_private.month_finance_notice_month('2027-01-01 05:59:59+00')::text as before,
    app_private.month_finance_notice_month('2027-01-01 06:00:00+00')::text as first,
    app_private.month_finance_notice_month('2027-01-02 00:00:00+00')::text as later`);
  expect(calendar).toEqual({ before: null, first: '2026-12-01', later: '2026-12-01' });
});

it('6.5 shows revenue gaps to authorized viewers and marks them read per account', async () => {
  const first = (await notice())!;
  expect(first).toMatchObject({ month: dates.previous, missing_days: expect.any(Number), missing_purchase: false, unread: true });
  expect(first.missing_days).toBeGreaterThan(0);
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

  await fillRevenueGaps();
  expect(await notice()).toBeUndefined();
  expect(await notice(manager)).toBeUndefined();
});

it('6.5 reports only outstanding purchase loads on active links and accepts an empty successful load', async () => {
  await db.admin('select app_private.purchase_counterparty_store($1,$2)', [JSON.stringify([
    { id: counterparty, name: 'Франчайзи из справочника', archived: false },
  ]), new Date(Date.now() - 3_000).toISOString()]);
  await db.as(manager, 'select public.manager_purchase_link_save($1,$2,$3,null,true)',
    [point.partner_id, `https://online.moysklad.ru/app/#company/edit?id=${counterparty}`, dates.previous]);
  expect(await notice()).toMatchObject({ missing_days: 0, missing_purchase: true });
  const data = { counterparty_id: counterparty, partner_id: point.partner_id, starts_on: dates.previous, currency: 'RUB' };
  const availableAt = (await db.admin<{ observed: string }>("select (app_private.current_month()::timestamp at time zone 'Europe/Moscow')::text as observed"))[0].observed;
  const emptyBatch = JSON.stringify([{ ...data, documents: [] }]);
  await db.admin("select app_private.purchase_expense_store($1,$2::timestamptz - interval '1 minute')", [emptyBatch, availableAt]);
  expect(await notice()).toMatchObject({ missing_days: 0, missing_purchase: true });

  await db.admin('delete from public.daily_revenue where location_id=$1 and day=$2::date + 3', [point.id, dates.previous]);
  expect(await notice()).toMatchObject({ missing_days: 1, missing_purchase: true });
  await db.as(manager, 'select public.manager_purchase_link_enable($1,$2,false)', [point.partner_id, counterparty]);
  expect(await notice()).toMatchObject({ missing_days: 1, missing_purchase: false });
  await db.as(manager, 'select public.manager_purchase_link_enable($1,$2,true)', [point.partner_id, counterparty]);
  await db.admin('select app_private.purchase_expense_store($1,$2)', [emptyBatch, availableAt]);
  expect(await notice()).toMatchObject({ missing_days: 1, missing_purchase: false });
  await fillRevenueGaps();
  expect(await notice()).toBeUndefined();
});

it('6.5 counts a new unread notice when the next month starts with reporting gaps', async () => {
  await db.as(owner, readNotice, [point.partner_id, dates.previous]);
  await setNoticeClock("(app_private.current_month() + interval '1 month 12 hours') at time zone 'Europe/Moscow'");
  await db.admin(`create or replace function app_private.local_today(p_location uuid) returns date language sql stable as $$
    select (app_private.current_month() + interval '1 month')::date
  $$`);
  const [{ inbox }] = await db.as<{ inbox: { month_finance_notices: MonthNotice[] } }>(owner, list);
  expect(inbox.month_finance_notices).toEqual([expect.objectContaining({ month: dates.current, unread: true })]);
  await db.expectError(owner, readNotice, 'forbidden', [point.partner_id, dates.previous]);
});
