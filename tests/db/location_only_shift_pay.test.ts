import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const saveScheme = 'select public.pay_scheme_save($1,null,0,$2,true) id';
const assign = 'select public.location_pay_policy_set($1,$2,$3,$4,$5)';
const missing = { point_pay_error: 'missing_scheme' };
const fixed = { name: 'Фикс и процент точки', mode: 'legacy', fee_minor: 50000, rate_bp: 500 };
const secondPolicy = { name: 'Другой фикс и процент', mode: 'legacy', fee_minor: 75000, rate_bp: 1250 };
type Shift = { id: string; revision: number; earned_minor: number | null; rate_bp: number | null; shift_fee_minor: number | null;
  counts_as_exit: boolean; pay_policy: unknown; cash_minor: number; card_minor: number };
let db: TestDb, partner: string, east: string, west: string, third: string, today: string, yesterday: string;
let fixedScheme: string, secondScheme: string;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: east }, { id: west }, { id: third }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-only-east','Восток','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-only-west','Запад','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-only-third','Третья','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  [{ today, yesterday }] = await db.admin<{ today: string; yesterday: string }>(
    'select day::text today,(day-1)::text yesterday from app_private.local_today($1) day', [east]);
  [{ id: fixedScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, fixed]);
  [{ id: secondScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, secondPolicy]);
}, 180000);

afterAll(() => db?.db.close());

async function worker(login: string, locations: string[]) {
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',$3,false) id`, [partner, login, locations]);
  return { id, email: login + '@access.bron.local' };
}

async function submit(email: string, point: string, day: string, operation = crypto.randomUUID()) {
  return (await db.as<{ result: { shift: Shift } }>(email,
    'select public.shift_submit($1,$2,12000,8000,$3) result', [point, day, operation]))[0].result.shift;
}

it('3.4 records unpriced shifts with no borrowed rates, then prices only the eligible point and dates once', async () => {
  const first = await worker('location-only-first', [east, west]);
  const second = await worker('location-only-second', [east, west]);
  await db.admin('update public.staff_member set use_partner_motivation=false,rate_bp=900,shift_fee_minor=17000 where user_id=$1', [first.id]);
  await db.as(owner, assign, [east, fixedScheme, 1, today, 0]);

  const [{ data }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(first.email,
    'select public.staff_home(null) data');
  for (const field of ['rate_bp','shift_fee_minor','use_partner_motivation','pay_policy','internship_floor_minor']) {
    expect(data).not.toHaveProperty(field);
  }
  expect(data.locations.find(point => point.location_id === west)?.pay_today).toEqual(missing);
  const operation = crypto.randomUUID();
  const pending = await submit(first.email, west, today, operation);
  expect(pending).toMatchObject({ cash_minor: 12000, card_minor: 8000, pay_policy: missing, rate_bp: null, shift_fee_minor: null,
    earned_minor: null, counts_as_exit: true });
  const earlier = await submit(first.email, west, yesterday);
  expect(earlier).toMatchObject({ pay_policy: missing, earned_minor: null });
  const eastAdditional = await submit(first.email, east, today);
  expect(eastAdditional).toMatchObject({ earned_minor: 1000, counts_as_exit: false, shift_fee_minor: 0 });
  const join = async (location: string) => (await db.as<{result: {shift: Shift}}>(second.email,
    'select public.shift_submit($1,$2,0,0,$3) result', [location, today, crypto.randomUUID()]))[0].result.shift;
  const eastFirst = await join(east);
  expect(eastFirst).toMatchObject({ earned_minor: 51000, counts_as_exit: true });
  const westAdditional = await join(west);
  expect(westAdditional).toMatchObject({ pay_policy: missing, earned_minor: null, counts_as_exit: false });
  expect(westAdditional.pay_policy).toEqual(missing);

  await db.as(owner, assign, [west, secondScheme, 1, today, 0]);
  const read = async (id: string) => (await db.admin<Shift>('select * from public.work_shift where id=$1', [id]))[0];
  expect(await read(pending.id)).toMatchObject({ earned_minor: 77500, rate_bp: 1250, shift_fee_minor: 75000, revision: pending.revision + 1,
    pay_policy: { ...secondPolicy, point_pay: { location_id: west, effective_from: today } },
  });
  expect(await read(westAdditional.id)).toMatchObject({ earned_minor: 2500, rate_bp: 1250, counts_as_exit: false, shift_fee_minor: 0 });
  expect(await read(earlier.id)).toMatchObject({ earned_minor: null, rate_bp: null, pay_policy: missing, revision: earlier.revision });
  expect(await read(eastFirst.id)).toMatchObject({ earned_minor: 51000, pay_policy: eastFirst.pay_policy, revision: eastFirst.revision });
  expect(await submit(first.email, west, today, operation)).toEqual(pending);
  expect(await db.admin('select total_minor from public.daily_revenue where location_id=$1 and day=$2 and employee_id=$3', [west, today, first.id]))
    .toEqual([{ total_minor: 20000 }]);
  await db.expectError(owner, assign, 'validation', [west, null, null, today, 1]);
  await db.expectError(owner, assign, 'version-conflict', [west, secondScheme, 1, today, 0]);
});

it('3.4 preserves a legacy open snapshot when closing or correcting after a point is configured', async () => {
  const { id, email } = await worker('location-only-legacy-open', [third]);
  const legacy = { name: 'Прежние условия', mode: 'legacy', rate_bp: 300, fee_minor: 12000 };
  const shift = await db.db.transaction(async transaction => {
    await transaction.exec('alter table public.work_shift disable trigger shift_motivation');
    const [{ id: saved }] = (await transaction.query<{ id: string }>(`insert into public.work_shift(partner_id,location_id,employee_id,day,pay_policy)
      values($1,$2,$3,$4,$5) returning id`, [partner, third, id, today, legacy])).rows;
    await transaction.exec('alter table public.work_shift enable trigger shift_motivation');
    return saved;
  });
  await db.as(owner, assign, [third, fixedScheme, 1, today, 0]);
  const [{ result }] = await db.as<{ result: { shift: Shift } }>(email, 'select public.shift_close($1,20000,0,null) result', [shift]);
  expect(result.shift).toMatchObject({ earned_minor: 12600, pay_policy: legacy });
  await db.as(owner, 'select public.staff_shift_correct($1,40000,0,$2,$3,$4)',
    [shift, result.shift.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  expect(await db.admin('select earned_minor,pay_policy from public.work_shift where id=$1', [shift]))
    .toEqual([{ earned_minor: 13200, pay_policy: legacy }]);
});

it('3.4 leaves missing shifts on dates covered by a later historical deactivation', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-only-scheduled','По датам','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const { email } = await worker('location-only-bounded', [point]);
  const before = await submit(email, point, yesterday);
  const after = await submit(email, point, today);
  await db.admin('insert into app_private.location_pay_policy_version(location_id,effective_from,revision) values($1,$2,1)', [point, today]);

  await db.as(owner, assign, [point, fixedScheme, 1, yesterday, 1]);
  const read = async (id: string) => (await db.admin<Shift>('select * from public.work_shift where id=$1', [id]))[0];
  expect(await read(before.id)).toMatchObject({ earned_minor: 51000, pay_policy: fixed });
  expect(await read(after.id)).toMatchObject({ earned_minor: null, pay_policy: missing, revision: after.revision });
});

it('3.4 attaches a point automatic policy to a pending shift for normal settlement', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-only-automatic','Авто','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const { id, email } = await worker('location-only-auto', [point]);
  const saved = await submit(email, point, today);
  expect(saved).toMatchObject({ earned_minor: null, pay_policy: missing });
  const [{ quote }] = await db.as<{ quote: { policy: Record<string, unknown> } }>(owner,
    'select public.automatic_pay_preview($1) quote', [point]);
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, { ...quote.policy, name: 'Авто для отложенной смены' }]);
  await db.as(owner, assign, [point, scheme, 1, today, 0]);
  const read = async () => (await db.admin<Shift>('select * from public.work_shift where id=$1', [saved.id]))[0];
  const attached = await read();
  expect(attached).toMatchObject({ earned_minor: null, pay_policy: { automatic: { location_id: point }, point_pay: { location_id: point } } });

  const [{ version }] = await db.admin<{ version: string }>('select app_private.revenue_day_version($1,$2) version', [point, today]);
  await db.as(owner, 'select public.automatic_pay_confirm($1,$2,$3,$4,$5)', [point, today, version, [id], 'Касса и состав сверены']);
  expect(await read()).toMatchObject({ earned_minor: 100000, rate_bp: 1400, pay_policy: attached.pay_policy });
});
