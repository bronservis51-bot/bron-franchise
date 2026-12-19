import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const MANAGER = 'fm@demo.example.com';
const OWNER = 'alpha.owner@demo.example.com';
const OTHER_OWNER = 'beta.owner@demo.example.com';
const STAFF = 'plan-worker@access.bron.local';
const MONTH = '2026-12-01';
const SAVE = 'select public.revenue_daily_plans_save($1,$2)';
const REPORT = 'select public.revenue_daily_plans($1,$2) report';
const STAFF_REPORT = 'select public.staff_daily_plan() report';
const SUGGEST = 'select public.revenue_plan_suggestions($1,$2) suggestions';

type PlanDay = { day: string; working: boolean; target_minor: string | null; fact_minor: string | null; confirmed: boolean };
type PlanReport = { plan_minor: string | null; forecast_minor: string | null; fact_minor: string; confirmed_days: number;
  missing_days: number; work_weekdays: number[]; planned_days_off: string[]; days: PlanDay[] };
type Suggestion = { location_id: string; current_plan_minor: string | null; proposed_minor: string | null };

let db: TestDb;
let weighted: string;
let pilot: string;
let partner: string;

async function save(plans: unknown[], month = MONTH) {
  await db.as(MANAGER, SAVE, [month, JSON.stringify(plans)]);
}

async function getPlan(location: string, month = MONTH) {
  const [{ report }] = await db.as<{ report: PlanReport[] }>(OWNER, REPORT, [[location], month]);
  expect(report).toHaveLength(1);
  return report[0];
}

async function staffPlans() {
  return (await db.as<{ report: unknown[] }>(STAFF, STAFF_REPORT))[0].report;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.admin(`create or replace function app_private.local_today(p_location uuid) returns date
    language sql stable security definer set search_path = public, pg_temp as $$ select '2026-12-10'::date $$`);
  const rows = await db.admin<{ id: string; partner_id: string; code: string }>(`insert into public.location
    (partner_id, code, name, city, currency, timezone, status, opened_on)
    select p.id, 'PLAN-' || fixture.code, fixture.code, 'Москва', p.currency, 'Europe/Moscow', 'active', '2026-01-01'::date
    from public.partner p cross join (values ('WEIGHTED'), ('PILOT')) fixture(code) where p.code = 'ALPHA'
    returning id, partner_id, code`);
  ({ id: weighted, partner_id: partner } = rows.find(row => row.code === 'PLAN-WEIGHTED')!);
  ({ id: pilot } = rows.find(row => row.code === 'PLAN-PILOT')!);
}, 180_000);

afterAll(async () => db?.db.close());

it('suggests a monthly goal from complete history and distributes it exactly across the configured calendar', async () => {
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    select $1, $2, 'RUB', day, case when extract(isodow from day) = 6 then 20000 else 10000 end
    from generate_series('2026-11-01'::date, '2026-11-30'::date, '1 day') day`, [weighted, partner]);
  // An incomplete month with an outlier is ignored.
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-10-01',900000)`, [weighted, partner]);
  const [{ suggestions }] = await db.as<{ suggestions: Suggestion[] }>(MANAGER, SUGGEST, [MONTH, 1000]);
  expect(suggestions.find(s => s.location_id === weighted)?.proposed_minor).toBe('385000');
  expect(suggestions.find(s => s.location_id === pilot)?.proposed_minor).toBeNull();

  await save([{ location_id: weighted, amount_minor: '30001', work_weekdays: [6, 5, 4, 3, 2, 1, 1],
    planned_days_off: ['2026-12-25'] }], '2026-12-20');
  const report = await getPlan(weighted);
  expect(report).toMatchObject({ work_weekdays: [1, 2, 3, 4, 5, 6], planned_days_off: ['2026-12-25'], plan_minor: '30001' });
  expect(report.days.filter(day => day.working)).toHaveLength(26);
  expect(report.days.reduce((total, day) => total + Number(day.target_minor), 0)).toBe(30001);
  expect(report.days[0]).toMatchObject({ target_minor: '1000' });
  expect(report.days[4]).toMatchObject({ target_minor: '2001' });
  expect(report.days[5]).toMatchObject({ working: false, target_minor: null });
  expect(report.days[24]).toMatchObject({ working: false, target_minor: null });

  await db.admin("update public.daily_revenue set cash_minor=1 where location_id=$1 and day='2026-11-07'", [weighted]);
  expect((await getPlan(weighted)).days).toEqual(report.days);
  await save([{ location_id: weighted, amount_minor: '30001', staff_visible: true }]);
  expect((await getPlan(weighted)).days).toEqual(report.days);
  const january = '2027-01-01';
  const maximum = '9223372036854775807';
  await save([{ location_id: weighted, amount_minor: maximum }], january);
  const future = await getPlan(weighted, january);
  expect(future).toMatchObject({ work_weekdays: [1, 2, 3, 4, 5, 6], plan_minor: maximum, planned_days_off: [], forecast_minor: null });
  expect(future.days.reduce((total, day) => total + BigInt(day.target_minor ?? '0'), 0n)).toBe(BigInt(maximum));
  await save([{ location_id: weighted, amount_minor: '0' }], january);
  expect((await getPlan(weighted, january)).plan_minor).toBeNull();
});

it('uses closed days only, counts reported zero and refreshes the projection after an older shift is corrected', async () => {
  const [{ id: staffId }] = await db.as<{ id: string }>(OWNER, 'select public.staff_account_create($1,$2,$3,$4,$5,false) id',
    [partner, 'Сотрудник пилота', 'plan-worker', 'test-only-password', [pilot]]);
  await save([{ location_id: pilot, amount_minor: '31000' }, { location_id: weighted, amount_minor: '30001', staff_visible: true }]);
  // A bulk save and a stale client sending the old pilot flag must have the same scope.
  const expected = [{ location_id: pilot, location_name: 'PILOT', currency: 'RUB', day: '2026-12-10',
    working: true, target_minor: '1000', fact_minor: null, forecast_minor: null }];
  expect(await staffPlans()).toEqual(expected);
  await save([{ location_id: pilot, amount_minor: '0' }]);
  expect(await staffPlans()).toEqual([]);
  await save([{ location_id: pilot, amount_minor: '31000', staff_visible: false }]);
  expect(await staffPlans()).toEqual(expected);
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-12-01',1000), ($1,$2,'RUB','2026-12-02',0), ($1,$2,'RUB','2026-12-10',8000)`, [pilot, partner]);
  const before = await getPlan(pilot);
  expect(before).toMatchObject({ confirmed_days: 2, missing_days: 7, forecast_minor: null });
  expect(before.days.slice(0, 3)).toMatchObject([
    { target_minor: '1000', fact_minor: '1000', confirmed: true },
    { target_minor: '1000', fact_minor: '0', confirmed: true },
    { target_minor: '1000', fact_minor: null, confirmed: false },
  ]);

  await db.admin(`insert into public.work_shift(location_id, partner_id, employee_id, day)
    values ($1,$2,$3,'2026-12-04')`, [pilot, partner, staffId]);
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-12-04',90000)`, [pilot, partner]);
  const unfinished = await getPlan(pilot);
  expect(unfinished).toMatchObject({ confirmed_days: 2, missing_days: 7, forecast_minor: null });
  expect(unfinished.days[3]).toMatchObject({ fact_minor: '90000', confirmed: false });
  await db.admin("delete from public.work_shift where employee_id=$1 and day='2026-12-04'", [staffId]);
  await db.admin("delete from public.daily_revenue where location_id=$1 and day='2026-12-04'", [pilot]);

  const [{ receipt }] = await db.as<{ receipt: { shift: { id: string; revision: number } } }>(STAFF,
    "select public.shift_submit($1,'2026-12-03',2000,0,$2) receipt", [pilot, crypto.randomUUID()]);
  expect(await getPlan(pilot)).toMatchObject({ confirmed_days: 3, missing_days: 6, forecast_minor: '31000', fact_minor: '11000' });
  await db.as(STAFF, 'select public.shift_close_versioned($1,5000,0,$2,$3,null)',
    [receipt.shift.id, receipt.shift.revision, crypto.randomUUID()]);
  expect(await getPlan(pilot)).toMatchObject({ confirmed_days: 3, forecast_minor: '62000', fact_minor: '14000' });
  expect(await staffPlans()).toEqual([{ location_id: pilot, location_name: 'PILOT', currency: 'RUB', day: '2026-12-10',
    working: true, target_minor: '1000', fact_minor: '8000', forecast_minor: '62000' }]);

  await db.expectError(OTHER_OWNER, REPORT, 'not-found', [[pilot], MONTH]);
  await db.expectError(STAFF, REPORT, 'forbidden', [[pilot], MONTH]);
  await db.expectError(STAFF, SAVE, 'forbidden', [MONTH, JSON.stringify([{ location_id: pilot, amount_minor: '31000' }])]);
  await expect(db.as(null, STAFF_REPORT)).rejects.toThrow('permission denied');
  await expect(db.as(STAFF, 'select app_private.plan_month_report(null::public.location, $1)', [MONTH]))
    .rejects.toThrow('permission denied');
  const user = await db.userId(STAFF);
  await expect(db.db.transaction(async tx => {
    const claims = { sub: user, role: 'authenticated', session_id: crypto.randomUUID() };
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    await tx.exec('set local role authenticated');
    await tx.query(STAFF_REPORT);
  })).rejects.toThrow('unauthenticated');
  await db.as(OWNER, 'select public.staff_set_active($1,false)', [staffId]);
  await db.expectError(STAFF, STAFF_REPORT, 'forbidden');
});

it('leaves every point unchanged if any row in a save fails', async () => {
  const [first, second] = [weighted, pilot].sort();
  const before = await getPlan(first);
  await db.expectError(MANAGER, SAVE, 'validation', [MONTH, JSON.stringify([
    { location_id: first, amount_minor: '12345' },
    { location_id: second, amount_minor: '12345', planned_days_off: ['2027-02-01'] },
  ])]);
  expect(await getPlan(first)).toEqual(before);
  await db.expectError(MANAGER, SAVE, 'validation', [MONTH, JSON.stringify([
    { location_id: weighted, amount_minor: '12345', work_weekdays: [] },
  ])]);
});
