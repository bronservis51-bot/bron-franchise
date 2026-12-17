import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const manager = 'fm@demo.example.com';
const employee = '79000000011@staff.bron.local';
const list = 'select public.notifications_list() as inbox';
const acknowledge = 'select public.month_review_update($1,$2,$3,$4)';
const saveRevenue = 'select public.revenue_save($1,$2,$3,0,null,null)';

interface Review {
  partner_id: string;
  month: string;
  fingerprint: string;
  changed: boolean;
  confirmed: boolean;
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

async function review(email = owner) {
  const [{ inbox }] = await db.as<{ inbox: { month_reviews?: Review[] } }>(email, list);
  return inbox.month_reviews?.find(row => row.partner_id === point.partner_id && row.month === dates.previous);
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

it('6.5 reviews last month independently by authorized viewer and detects later edits', async () => {
  const first = (await review())!;
  expect(first).toMatchObject({ month: dates.previous, purchase_state: 'unlinked', purchase_minor: null,
    unread: true, confirmed: false, changed: false });
  expect(await review(manager)).toMatchObject({ fingerprint: first.fingerprint, unread: true });
  expect(await review(otherOwner)).toBeUndefined();
  expect(await review(employee)).toBeUndefined();
  await expect(db.as(null, list)).rejects.toThrow('permission denied');
  await expect(db.as(owner, 'select * from app_private.month_review')).rejects.toThrow('permission denied');
  const args = [point.partner_id, dates.previous, first.fingerprint];
  await db.expectError(employee, acknowledge, 'forbidden', [...args, true]);
  await db.expectError(otherOwner, acknowledge, 'forbidden', [...args, true]);
  await db.expectError(owner, acknowledge, 'validation', [point.partner_id, dates.current, first.fingerprint, true]);
  const user = await db.userId(owner);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({
      sub: user, role: 'authenticated', session_id: crypto.randomUUID(),
    })]);
    await tx.exec('set local role authenticated');
    await tx.query(acknowledge, [...args, true]);
  })).rejects.toThrow('unauthenticated');

  await db.as(owner, acknowledge, [...args, false]);
  expect(await review()).toMatchObject({ unread: false, confirmed: false });
  await db.as(owner, acknowledge, [...args, true]);
  await db.as(owner, acknowledge, [...args, true]);
  expect(await review()).toMatchObject({ unread: false, confirmed: true, changed: false });
  expect(await review(manager)).toMatchObject({ unread: true, confirmed: false });

  await db.as(owner, saveRevenue, [point.id, dates.previous, 120000]);
  const changed = (await review())!;
  expect(changed).toMatchObject({ unread: true, confirmed: false, changed: true });
  expect(changed.revenue_minor).not.toBe(first.revenue_minor);
  await db.expectError(owner, acknowledge, 'version-conflict', [...args, true]);
});

it('6.4 and 6.5 distinguish a pending sync, a successful zero, and actual net purchases', async () => {
  await db.admin('select app_private.purchase_counterparty_store($1,$2)', [JSON.stringify([
    { id: counterparty, name: 'Франчайзи из справочника', archived: false },
  ]), new Date(Date.now() - 3_000).toISOString()]);
  await db.as(manager, 'select public.manager_purchase_link_save($1,$2,$3,null,true)',
    [point.partner_id, `https://online.moysklad.ru/app/#company/edit?id=${counterparty}`, dates.previous]);
  expect(await review()).toMatchObject({ purchase_state: 'pending', purchase_minor: null });
  const data = { counterparty_id: counterparty, partner_id: point.partner_id, starts_on: dates.previous, currency: 'RUB' };
  const availableAt = (await db.admin<{ observed: string }>("select (app_private.current_month()::timestamp at time zone 'Europe/Moscow')::text as observed"))[0].observed;
  await db.admin('select app_private.purchase_expense_store($1,$2)', [JSON.stringify([{ ...data, documents: [] }]), availableAt]);
  const empty = (await review())!;
  expect(empty).toMatchObject({ purchase_state: 'ready', purchase_minor: '0' });
  const documents = [{ id: crypto.randomUUID(), kind: 'demand', document_number: 'Р-1', document_day: dates.previous, amount_minor: 754000 },
    { id: crypto.randomUUID(), kind: 'salesreturn', document_number: 'В-1', document_day: dates.previous, amount_minor: 54000 }];
  await db.admin("select app_private.purchase_expense_store($1,$2::timestamptz + interval '1 millisecond')",
    [JSON.stringify([{ ...data, documents }]), availableAt]);
  const actual = (await review())!;
  expect(actual).toMatchObject({ purchase_state: 'ready', purchase_minor: '700000' });
  expect(BigInt(actual.net_minor)).toBe(BigInt(empty.net_minor) - 700000n);
});

it('6.5 opens the next period on month rollover and keeps alerts for changes to a reviewed month', async () => {
  const previous = (await review())!;
  await db.as(owner, acknowledge, [point.partner_id, dates.previous, previous.fingerprint, true]);
  await db.admin(`create or replace function app_private.current_month() returns date language sql stable as $$
    select (date_trunc('month', now() at time zone 'Europe/Moscow') + interval '1 month')::date
  $$`);
  const [{ inbox }] = await db.as<{ inbox: { month_reviews: Review[] } }>(owner, list);
  expect(inbox.month_reviews.map(item => item.month)).toEqual([dates.current]);
  await db.as(owner, saveRevenue, [point.id, dates.previous, 125000]);
  expect(await review()).toMatchObject({ month: dates.previous, changed: true, unread: true });
});
