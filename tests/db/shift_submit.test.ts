import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const OWNER = 'alpha.owner@demo.example.com';
const SUBMIT = 'select public.shift_submit($1, $2, $3, $4, $5, $6) as receipt';
const ASSIGN = 'select public.location_pay_policy_set($1,$2,1,$3,$4)';
type Receipt = {
  shift: { id: string; employee_id: string; day: string; status: string; revision: number; earned_minor: number; pay_policy: unknown };
  month_earned_minor: number; month_shifts: number; currency: string;
};
let db: TestDb, partner: string, point: string, worker: string, email: string;
let days: { today: string; yesterday: string; earlier: string; future: string; locked: string };
let regularScheme: string, reducedScheme: string;

beforeAll(async () => {
  db = await createTestDb();
  partner = (await db.admin<{ id: string }>("select id from public.partner where code = 'ALPHA'"))[0].id;
  const save = 'select public.pay_scheme_save($1,null,0,$2,true) id';
  [{ id: regularScheme }] = await db.as<{ id: string }>(OWNER, save,
    [partner, { name: 'Ставка точки', mode: 'legacy', fee_minor: 100000, rate_bp: 0 }]);
  [{ id: reducedScheme }] = await db.as<{ id: string }>(OWNER, save,
    [partner, { name: 'Новая ставка точки', mode: 'legacy', fee_minor: 70000, rate_bp: 0 }]);
}, 180_000);
afterAll(async () => db?.db.close());

beforeEach(async () => {
  const code = crypto.randomUUID().slice(0, 8);
  email = `submit.${code}@access.bron.local`;
  point = (await db.admin<{ id: string }>(`
    insert into public.location(code, name, partner_id, city, timezone, currency)
    values ($1, 'Тест', $2, 'Тест', 'Pacific/Kiritimati', 'RUB') returning id
  `, [code, partner]))[0].id;
  worker = (await db.as<{ id: string }>(OWNER,
    "select staff_account_create($1, 'Проверка смены', $2, 'test-only-password', array[$3::uuid], false) id",
    [partner, `submit.${code}`, point]))[0].id;
  days = (await db.admin<typeof days>(`
    select d::text today, (d - 1)::text yesterday, (d - 2)::text earlier, (d + 1)::text future,
      (date_trunc('month', d) - interval '2 months')::date::text locked
    from (select (now() at time zone 'Pacific/Kiritimati')::date d) local
  `))[0];
  await db.as(OWNER, ASSIGN, [point, regularScheme, days.locked, 0]);
});

function args(day = days.today, cash: number | null = 200_000, card = 100_000, operation = crypto.randomUUID()) {
  return [point, day, cash, card, operation, 'Касса сверена'];
}

async function submit(params: unknown[]) {
  return (await db.as<{ receipt: Receipt }>(email, SUBMIT, params))[0].receipt;
}

it('posts revenue and payroll together; exact replay returns the receipt and a second submission cannot edit it', async () => {
  const params = args();
  const receipt = await submit(params);
  expect(receipt).toMatchObject({
    shift: { employee_id: worker, day: days.today, status: 'closed', earned_minor: 100_000, revision: 1 },
    month_shifts: 1, month_earned_minor: 100_000, currency: 'RUB',
  });
  expect(await submit(params)).toEqual(receipt);
  await db.expectError(email, SUBMIT, 'idempotency-conflict', [...params.slice(0, 5), 'Другая сумма']);
  await db.expectError(email, SUBMIT, 'version-conflict', args(days.today, 1, 2));
  expect(await db.admin('select cash_minor, card_minor from daily_revenue where employee_id=$1', [worker]))
    .toEqual([{ cash_minor: 200_000, card_minor: 100_000 }]);
  expect(await db.admin('select action from audit_event where entity_id=$1', [receipt.shift.id])).toEqual([{ action: 'shift.close' }]);
  await db.expectError(email, 'select shift_open($1)', 'validation', [point]);
});

it('accepts yesterday in the point timezone, rejects future new days and rolls back an invalid close', async () => {
  await db.expectError(email, SUBMIT, 'validation', args(days.future));
  await db.expectError(email, SUBMIT, 'validation', args(days.today, -1));
  await db.expectError(email, SUBMIT, 'validation', args(days.today, null));
  expect(await db.admin('select id from work_shift where employee_id=$1', [worker])).toEqual([]);
  expect(await db.admin('select id from daily_revenue where employee_id=$1', [worker])).toEqual([]);
  const receipt = await submit(args(days.yesterday, 0, 0));
  expect(receipt.shift).toMatchObject({ day: days.yesterday, earned_minor: 100_000 });
});

it('blocks new shifts before the point opens across current and legacy client commands', async () => {
  await db.admin('update location set opened_on=$2 where id=$1', [point, days.future]);
  await db.expectError(email, SUBMIT, 'validation', args());
  await db.expectError(email, 'select shift_open($1)', 'validation', [point]);
  expect(await db.admin('select id from work_shift where employee_id=$1', [worker])).toEqual([]);
  expect(await db.admin('select id from daily_revenue where employee_id=$1', [worker])).toEqual([]);
  const [other] = await db.admin<{ id: string }>(`
    insert into location(code, name, partner_id, city, timezone, currency, opened_on)
    values ($1, 'Работающая точка', $2, 'Тест', 'Pacific/Kiritimati', 'RUB', $3) returning id
  `, [crypto.randomUUID(), partner, days.yesterday]);
  await db.admin('update staff_member set location_ids=array_append(location_ids,$2) where user_id=$1', [worker, other.id]);
  expect((await submit([other.id, ...args(days.yesterday).slice(1)])).shift).toMatchObject({ day: days.yesterday });
  await db.admin('update location set opened_on=$2 where id=$1', [point, days.today]);
  await db.expectError(email, SUBMIT, 'validation', args(days.yesterday));
  expect((await submit(args())).shift).toMatchObject({ day: days.today, submitted_without_open: true });
});

it('distinguishes undated preparation from existing shifts and marked days off', async () => {
  await db.admin("update partner set preparation_stage='opening_preparation' where id=$1", [partner]);
  try {
    await db.expectError(email, SUBMIT, 'validation', args());
    await db.expectError(email, 'select shift_open($1)', 'validation', [point]);
    await db.admin('update location set opened_on=$2 where id=$1', [point, days.yesterday]);
    await db.as(OWNER, 'select revenue_day_off_set($1,$2,true)', [point, days.yesterday]);
    const [home] = await db.as<{ data: { locations: unknown[] } }>(email, 'select staff_home() data');
    expect(home.data.locations).toContainEqual(expect.objectContaining({
      location_id: point, opened_on: days.yesterday, awaiting_opening_date: false,
      days_off: [days.yesterday],
    }));
    const [old] = await db.admin<{ id: string }>(
      'insert into work_shift(partner_id, location_id, employee_id, day) values ($1,$2,$3,$4) returning id',
      [partner, point, worker, days.today]);
    await db.admin('update location set opened_on=$2 where id=$1', [point, days.future]);
    expect((await submit(args())).shift).toMatchObject({ id: old.id, submitted_without_open: false });
  } finally {
    await db.admin('update partner set preparation_stage=null where id=$1', [partner]);
  }
});

it('requires resolving an outstanding shift and retains the original historical pay snapshot on close', async () => {
  const [old] = await db.admin<{ id: string; pay_policy: unknown }>(`
    insert into work_shift(partner_id, location_id, employee_id, day) values ($1,$2,$3,$4)
    returning id, pay_policy
  `, [partner, point, worker, days.earlier]);
  await db.as(OWNER, ASSIGN, [point, reducedScheme, days.earlier, 1]);
  await db.expectError(email, SUBMIT, 'version-conflict', args());
  const receipt = await submit(args(days.earlier, 0, 0));
  expect(receipt.shift).toMatchObject({ id: old.id, day: days.earlier, status: 'closed', pay_policy: old.pay_policy, earned_minor: 100_000 });
  expect((await submit(args(days.today, 0, 0))).shift.earned_minor).toBe(70000);
});

it('protects days off and lets the employee finish an old open shift', async () => {
  await db.as(OWNER, 'select revenue_day_off_set($1,$2,true)', [point, days.today]);
  await db.expectError(email, SUBMIT, 'validation', args());
  expect(await db.admin('select id from work_shift where employee_id=$1', [worker])).toEqual([]);
  await db.as(OWNER, 'select revenue_day_off_set($1,$2,false)', [point, days.today]);
  await submit(args());
  await db.expectError(OWNER, 'select revenue_day_off_set($1,$2,true)', 'validation', [point, days.today]);
  await db.admin('insert into work_shift(partner_id,location_id,employee_id,day) values ($1,$2,$3,$4)', [partner, point, worker, days.locked]);
  expect((await submit(args(days.locked))).shift.day).toBe(days.locked);
});

it('requires an active worker and an assigned active point for a new shift', async () => {
  const foreign = (await db.admin<{ id: string }>("select id from location where partner_id<>$1 limit 1", [partner]))[0].id;
  await db.expectError(email, SUBMIT, 'not-found', [foreign, ...args().slice(1)]);
  await db.expectError(OWNER, SUBMIT, 'forbidden', args());
  await expect(db.as(null, SUBMIT, args())).rejects.toThrow(/permission denied/);
  await db.admin("update location set status='closed' where id=$1", [point]);
  await db.expectError(email, SUBMIT, 'validation', args());
});

it('keeps the checked close receipt for old clients and rejects a stale checked close after current submission', async () => {
  const checked = 'select public.shift_close_checked($1,$2,$3,$4,$5,$6) receipt';
  const old = (await db.as<{ id: string }>(email, 'select (shift_open($1)).id', [point]))[0];
  const params = [old.id, 250_000, 0, null, crypto.randomUUID(), null];
  const receipt = (await db.as<{ receipt: Receipt }>(email, checked, params))[0].receipt;
  expect(receipt.shift).toMatchObject({ id: old.id, status: 'closed', revision: 1 });
  expect((await db.as<{ receipt: Receipt }>(email, checked, params))[0].receipt).toEqual(receipt);
  await db.expectError(email, SUBMIT, 'version-conflict', args());

  const yesterday = (await db.admin<{ id: string }>(
    'insert into work_shift(partner_id,location_id,employee_id,day) values($1,$2,$3,$4) returning id',
    [partner, point, worker, days.yesterday]))[0];
  await submit(args(days.yesterday));
  await db.expectError(email, checked, 'version-conflict', [yesterday.id, 900_000, 0, null, crypto.randomUUID(), null]);
});

it('shows the employee’s yesterday shift per point even when the requested history month excludes it', async () => {
  const receipt = await submit(args(days.yesterday));
  const [home] = await db.as<{ data: {
    locations: { location_id: string; my_today: unknown; my_yesterday: Receipt['shift'] }[]; shifts: unknown[];
  } }>(email, 'select public.staff_home($1) data', [days.locked]);
  expect(home.data.shifts).toEqual([]);
  expect(home.data.locations.find(location => location.location_id === point)).toMatchObject({
    my_today: null, my_yesterday: receipt.shift,
  });
});

it('edits an archived own shift in place, preserving its original terms, date and first close', async () => {
  await db.admin('update location set opened_on=$2 where id=$1', [point, days.locked]);
  await db.as(OWNER, 'select location_pay_policy_update($1,$2,$3,1)',
    [point, { name: 'Историческая схема точки', mode: 'legacy', fee_minor: 100_000, rate_bp: 1000 }, days.locked]);
  const first = await submit(args(days.locked));
  await db.admin('update work_shift set closed_at=day::timestamp at time zone \'Pacific/Kiritimati\' where id=$1', [first.shift.id]);
  await db.as(OWNER, ASSIGN, [point, reducedScheme, days.locked, 2]);
  type ArchivedShift = Receipt['shift'] & { closed_at: string };
  const [{ data: history }] = await db.as<{ data: { shifts: ArchivedShift[] } }>(email, 'select staff_home($1) data', [days.locked]);
  const previous = history.shifts.find(row => row.id === first.shift.id)!;
  expect(previous).toMatchObject({ day: days.locked, earned_minor: 130_000 });

  const edit = 'select shift_close_versioned($1,$2,$3,$4,$5) receipt';
  const params = [previous.id, 250_000, 150_000, previous.revision, crypto.randomUUID()];
  const [saved] = await db.as<{ receipt: Receipt }>(email, edit, params);
  expect(saved.receipt).toMatchObject({ shift: {
    id: previous.id, day: days.locked, closed_at: previous.closed_at, pay_policy: first.shift.pay_policy,
    earned_minor: 140_000, revision: previous.revision + 1,
  }, month_shifts: 1, month_earned_minor: 140_000 });
  expect(await db.as(email, edit, params)).toEqual([saved]);
  await db.expectError(email, edit, 'version-conflict', [...params.slice(0, 4), crypto.randomUUID()]);
  await db.expectError(email, 'select shift_close($1,1,1)', 'version-conflict', [previous.id]);
  expect(await db.admin('select cash_minor,card_minor from daily_revenue where employee_id=$1 and day=$2', [worker, days.locked]))
    .toEqual([{ cash_minor: 250_000, card_minor: 150_000 }]);
  expect(await db.admin("select diff from audit_event where action='shift.correct' and entity_id=$1", [previous.id]))
    .toMatchObject([{ diff: { before: { earned: 130_000, cash: 200_000 }, after: { earned: 140_000, cash: 250_000 } } }]);
});

it('uses the pay policy effective on the selected date for display and submission', async () => {
  await db.as(OWNER, ASSIGN, [point, reducedScheme, days.today, 1]);
  const [home] = await db.as<{ data: { locations: {
    location_id: string; pay_today: unknown; pay_yesterday: unknown;
  }[] } }>(email, 'select public.staff_home() data');
  expect(home.data.locations.find(location => location.location_id === point)).toMatchObject({
    pay_today: { fee_minor: 70000, point_pay: { effective_from: days.today } },
    pay_yesterday: { fee_minor: 100000, point_pay: { effective_from: days.locked } },
  });
  expect((await submit(args(days.yesterday, 0, 0))).shift.earned_minor).toBe(100000);
  expect((await submit(args(days.today, 0, 0))).shift.earned_minor).toBe(70000);
});

it('shows the same outstanding dates to every assigned employee and clears a historical gap on a zero report', async () => {
  const secondLogin = 'missing.' + crypto.randomUUID().slice(0, 8);
  await db.as(OWNER, "select staff_account_create($1,'Вторая смена',$2,'test-only-password',array[$3::uuid],false)", [partner, secondLogin, point]);
  await db.admin('update location set opened_on=$2 where id=$1', [point, days.locked]);
  await db.as(OWNER, 'select revenue_day_off_set($1,$2,true)', [point, days.yesterday]);
  const [foreign] = await db.admin<{ id: string }>('select id from location where partner_id<>$1 limit 1', [partner]);
  // Historical installations may still contain an obsolete foreign ID in the assignment array.
  await db.admin('update staff_member set location_ids=array_append(location_ids,$2) where user_id=$1', [worker, foreign.id]);
  const home = async (actor: string) => (await db.as<{ data: {
    locations: {location_id: string; missing_count: number; missing_periods: { from: string; until: string }[]; recent_corrections: Receipt['shift'][]}[];
  }}>(actor, 'select staff_home() data'))[0].data.locations;
  const first = await home(email);
  const second = secondLogin + '@access.bron.local';
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ location_id: point, missing_periods: [{ from: days.locked, until: days.earlier }] });
  expect((await home(second))[0].missing_count).toBe(first[0].missing_count);
  const params = args(days.locked, 0, 0);
  const saved = await submit(params);
  expect(await submit(params)).toEqual(saved);
  expect((await home(email))[0].recent_corrections.map(shift => shift.id)).toContain(saved.shift.id);
  const other = (await home(second))[0];
  expect(other.recent_corrections).toEqual([]);
  expect(other.missing_periods[0].from > days.locked).toBe(true);
  expect(other.missing_count).toBe(first[0].missing_count - 1);
  await db.expectError(email, SUBMIT, 'version-conflict', args(days.locked));
});

it('lets the owner fill and revise an old point total using the version read from the selected month', async () => {
  await db.admin('update location set opened_on=$2 where id=$1', [point, days.locked]);
  const read = async () => (await db.as<{ data: { editable_from: string; days: { day_version: string }[] } }>(
    OWNER, 'select revenue_month($1,$2) data', [point, days.locked]))[0].data;
  expect((await read()).editable_from).toBe(days.locked);
  const write = "select revenue_total_set($1,$2,$3,$4,$5,null)";
  const params = [point, days.locked, 10000, 'empty', crypto.randomUUID()];
  const first = await db.as(OWNER, write, params);
  expect(await db.as(OWNER, write, params)).toEqual(first);
  await db.expectError(OWNER, write, 'version-conflict', [point, days.locked, 20000, 'empty', crypto.randomUUID()]);
  await db.as(OWNER, write, [point, days.locked, 20000, (await read()).days[0].day_version, crypto.randomUUID()]);
  await db.expectError('beta.owner@demo.example.com', write, 'not-found', params);
  await db.expectError(OWNER, write, 'validation', [point, days.future, 1, 'empty', crypto.randomUUID()]);
});
