import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const seller = 'fixed.additive.tiers@access.bron.local';
const policy = {
  name: 'Фикс и процент по ступеням', mode: 'legacy', fee_minor: 50000, rate_bp: 500,
  rate_tiers: [{ from_minor: 0, rate_bp: 500 }, { from_minor: 20000, rate_bp: 1250 }, { from_minor: 40000, rate_bp: 1750 }],
};
const saveScheme = 'select public.pay_scheme_save($1,$2,$3,$4,$5) id';

type Shift = { id: string; revision: number; earned_minor: number; rate_bp: number; counts_as_exit: boolean; pay_policy: unknown };

let db: TestDb, partner: string, first: string, second: string, employee: string, today: string, yesterday: string;

beforeAll(async () => {
  db = await createTestDb({ prePointPayroll: true });
  [{ id: partner }] = await db.admin<{ id: string }>("select id from partner where code='ALPHA'");
  [{ id: first }, { id: second }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-tier-add-one','Первая','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-tier-add-two','Вторая','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  [{ id: employee }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец','fixed.additive.tiers',
    'test-password',array[$2::uuid,$3::uuid],false) id`, [partner, first, second]);
  [{ today, yesterday }] = await db.admin<{ today: string; yesterday: string }>(
    'select day::text today,(day-1)::text yesterday from app_private.local_today($1) day', [first]);
}, 180000);

afterAll(() => db?.db.close());

async function submit(point: string, day: string, cash: number, card: number, operation = crypto.randomUUID()) {
  const [{ receipt }] = await db.as<{ receipt: { shift: Shift; month_shifts: number } }>(seller,
    'select public.shift_submit($1,$2,$3,$4,$5) receipt', [point, day, cash, card, operation]);
  return receipt;
}

it('3.4 applies the reached rate to all sales, pays the fixed amount once, and corrects against saved terms', async () => {
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, policy, true]);
  const [{ revision }] = await db.admin<{ revision: number }>('select pay_revision revision from public.staff_member where user_id=$1', [employee]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,300,12000,false,null,$3,$4,null)', [partner, employee, yesterday, revision]);
  await db.as(owner, 'select public.pay_scheme_apply($1,$2,1,$3,$4,$5,null)', [partner, scheme, employee, today, revision + 1]);

  const historical = await submit(first, yesterday, 20000, 0);
  expect(historical.shift).toMatchObject({ earned_minor: 12600, rate_bp: 300, counts_as_exit: true });
  const belowThreshold = await submit(first, today, 10000, 9999);
  expect(belowThreshold.shift).toMatchObject({ earned_minor: 51000, rate_bp: 500, counts_as_exit: true, pay_policy: policy });

  const operation = crypto.randomUUID();
  const atThreshold = await submit(second, today, 10000, 10000, operation);
  expect(atThreshold.shift).toMatchObject({ earned_minor: 2500, rate_bp: 1250, counts_as_exit: false,
    pay_policy: { ...policy, fee_minor: 0 } });
  expect(await submit(second, today, 10000, 10000, operation)).toEqual(atThreshold);

  await db.as(owner, saveScheme, [partner, scheme, 1, { name: policy.name, mode: 'legacy', fee_minor: 1, rate_bp: 0 }, false]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,0,700,false,null,$3,$4,null)', [partner, employee, today, revision + 2]);
  await db.as(owner, 'select public.staff_shift_correct($1,25000,15000,$2,$3,$4)',
    [belowThreshold.shift.id, belowThreshold.shift.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  const [corrected] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where id=$1', [belowThreshold.shift.id]);
  expect(corrected).toEqual({ earned_minor: 57000, rate_bp: 1750, pay_policy: policy });
});

it('3.4 rejects ambiguous, unordered, and out-of-range additive rate tiers', async () => {
  const firstRate = { from_minor: 0, rate_bp: 500 };
  const invalid = [
    null, {}, [], [firstRate],
    [{ from_minor: 1, rate_bp: 500 }, { from_minor: 20000, rate_bp: 600 }],
    [{ from_minor: 0, rate_bp: 501 }, { from_minor: 20000, rate_bp: 600 }],
    [firstRate, { from_minor: 0, rate_bp: 600 }],
    [firstRate, { from_minor: 20000, rate_bp: 600 }, { from_minor: 10000, rate_bp: 700 }],
    [firstRate, { from_minor: '20000', rate_bp: 600 }], [firstRate, { from_minor: 20000, rate_bp: 10001 }],
    [firstRate, { from_minor: 20000, rate_bp: 600, bonus_minor: 1000 }],
    Array.from({ length: 21 }, (_, from_minor) => ({ from_minor, rate_bp: 500 })),
  ];
  for (const rate_tiers of invalid) {
    await db.expectError(owner, saveScheme, 'validation', [partner, null, 0, { ...policy, name: 'Некорректная схема', rate_tiers }, true]);
  }
});

it('3.4 returns the same saved personal tiers for estimates and second-point settlement', async () => {
  const phone = '79995550390';
  const email = phone + '@staff.bron.local';
  await db.as(owner, `select public.staff_profile_save_phone(null,$1,'Личные условия', $2, 'test-password',
    array[$3::uuid,$4::uuid],0,50000,false,$5)`, [partner, phone, first, second, {
    employee_kind: 'employee', learning_enabled: true,
    custom_pay: { ...policy, rate_bp: 0, rate_tiers: [{ from_minor: 0, rate_bp: 0 }, { from_minor: 20000, rate_bp: 1250 }] },
  }]);

  await db.as(email, 'select public.shift_submit($1,$2,0,0,$3)', [first, today, crypto.randomUUID()]);
  const [{ data }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(email,
    'select public.staff_home(null) data');
  const secondPolicy = data.locations.find(location => location.location_id === second)?.pay_today;
  expect(secondPolicy).toEqual({ name: policy.name, mode: 'legacy', fee_minor: 0, rate_bp: 0, additional_point: true,
    rate_tiers: [{ from_minor: 0, rate_bp: 0 }, { from_minor: 20000, rate_bp: 1250 }] });

  const [{ receipt }] = await db.as<{ receipt: { shift: Shift } }>(email,
    'select public.shift_submit($1,$2,12000,8000,$3) receipt', [second, today, crypto.randomUUID()]);
  expect(receipt.shift).toMatchObject({ earned_minor: 2500, rate_bp: 1250, counts_as_exit: false });
});
