import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const worker = 'point-pay-worker@access.bron.local';
const supervisor = 'point-pay-supervisor@access.bron.local';
const assignPoint = 'select public.location_pay_policy_set($1,$2,$3,$4,$5)';
const listPoints = 'select public.location_pay_policy_list($1) data';
const saveScheme = 'select public.pay_scheme_save($1,$2,$3,$4,$5) id';

let db: TestDb, partner: string, left: string, right: string, third: string, employee: string;
let today: string, yesterday: string, tomorrow: string;
let leftScheme: string, rightScheme: string;

const leftPolicy = { name: 'Первая точка', mode: 'legacy', fee_minor: 50000, rate_bp: 500 };
const rightPolicy = { name: 'Вторая точка', mode: 'legacy', fee_minor: 75000, rate_bp: 700,
  rate_tiers: [{ from_minor: 0, rate_bp: 700 }, { from_minor: 20000, rate_bp: 1250 }] };

type Shift = { id: string; revision: number; earned_minor: number | null; rate_bp: number | null; counts_as_exit: boolean; pay_policy: unknown };

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: left }, { id: right }, { id: third }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-location-left','Первая','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-location-right','Вторая','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-location-third','Третья','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  [{ today, yesterday, tomorrow }] = await db.admin<{ today: string; yesterday: string; tomorrow: string }>(
    'select day::text today,(day-1)::text yesterday,(day+1)::text tomorrow from app_private.local_today($1) day', [left]);
  [{ id: employee }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец','point-pay-worker',
    'test-password',array[$2::uuid,$3::uuid],false) id`, [partner, left, right]);
  const [{ id: manager }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Управляющий','point-pay-supervisor',
    'test-password',array[$2::uuid],true) id`, [partner, left]);
  await db.admin(`update public.staff_member set checked_access='{"view_staff":false,"create_staff":false,"procurement":false,"manage_pay":true}' where user_id=$1`, [manager]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,300,12000,false,null,$3,0,null)', [partner, employee, yesterday]);
  [{ id: leftScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, leftPolicy, true]);
  [{ id: rightScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, rightPolicy, true]);
}, 180000);

afterAll(() => db?.db.close());

async function submit(email: string, location: string, day: string, sales: number, operation = crypto.randomUUID()) {
  const [{ result }] = await db.as<{ result: { shift: Shift } }>(email,
    'select public.shift_submit($1,$2,$3,0,$4) result', [location, day, sales, operation]);
  return result.shift;
}

it('3.4 applies dated terms automatically at both actual points and pays one exit', async () => {
  await db.as(owner, assignPoint, [left, leftScheme, 1, today, 0]);
  await db.as(owner, assignPoint, [right, rightScheme, 1, today, 0]);
  await db.as(owner, assignPoint, [right, null, null, tomorrow, 1]);

  const [{ data }] = await db.as<{ data: { location_id: string }[] }>(owner, listPoints, [partner]);
  expect(data.find(point => point.location_id === right)).toMatchObject({ revision: 2, today, effective_from: today,
    policy: rightPolicy, scheduled: [{ effective_from: tomorrow, policy: null }] });
  expect(await submit(worker, left, yesterday, 20000)).toMatchObject({ earned_minor: 12600, rate_bp: 300, counts_as_exit: true });

  await db.as(owner, saveScheme, [partner, rightScheme, 1, { ...rightPolicy, fee_minor: 1 }, false]);
  const first = await submit(worker, left, today, 20000);
  expect(first).toMatchObject({ earned_minor: 51000, rate_bp: 500, counts_as_exit: true });
  const [{ data: home }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(worker,
    'select public.staff_home(null) data');
  expect(home.locations.find(point => point.location_id === right)?.pay_today).toMatchObject({
    name: rightPolicy.name, fee_minor: 0, rate_tiers: rightPolicy.rate_tiers, additional_point: true,
  });
  const operation = crypto.randomUUID();
  const second = await submit(worker, right, today, 20000, operation);
  expect(second).toMatchObject({ earned_minor: 2500, rate_bp: 1250, counts_as_exit: false });
  expect(await submit(worker, right, today, 20000, operation)).toEqual(second);

  const login = 'point-pay-second-worker';
  const [{ id: otherEmployee }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, right]);
  await db.admin('insert into app_private.staff_location_pay_version(employee_id,effective_from,revision,enabled) values($1,$2,1,false)', [otherEmployee, today]);
  expect(await submit(login + '@access.bron.local', right, today, 20000)).toMatchObject({
    earned_minor: 77500, rate_bp: 1250, counts_as_exit: true,
  });

  await db.as(owner, assignPoint, [left, null, null, today, 1]);
  const [{ data: fallbackHome }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(worker,
    'select public.staff_home(null) data');
  expect(fallbackHome.locations.find(point => point.location_id === left)?.pay_today).toEqual({ mode: 'legacy', fee_minor: 12000, rate_bp: 300 });
  await db.as(owner, 'select public.staff_shift_correct($1,40000,0,$2,$3,$4)',
    [first.id, first.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  const [corrected] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where id=$1', [first.id]);
  expect(corrected).toMatchObject({ earned_minor: 52000, rate_bp: 500, pay_policy: leftPolicy });
});

it('3.4 closes a previously opened shift with its saved terms when the new fallback is incompatible', async () => {
  const login = 'point-pay-open-shift';
  const email = login + '@access.bron.local';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, third]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,400,13000,false,null,$3,0,null)', [partner, id, today]);
  const [{ id: shift }] = await db.as<{ id: string }>(email, 'select (public.shift_open($1)).id', [third]);

  const [{ quote }] = await db.as<{ quote: { policy: unknown } }>(owner,
    'select public.automatic_pay_preview($1) quote', [left]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,0,0,false,$3,$4,1,null)', [partner, id, quote.policy, today]);
  const [{ data }] = await db.as<{ data: { open_shift: Shift; locations: { pay_today: unknown }[] } }>(email, 'select public.staff_home(null) data');
  const openedPolicy = { mode: 'legacy', rate_bp: 400, fee_minor: 13000 };
  expect(data.open_shift.pay_policy).toEqual(openedPolicy);
  expect(data.locations[0].pay_today).toMatchObject({ point_pay_error: 'automatic_fallback_mismatch' });
  const [{ result }] = await db.as<{ result: { shift: Shift } }>(email, 'select public.shift_close($1,20000,0,null) result', [shift]);
  expect(result.shift).toMatchObject({ earned_minor: 13800, rate_bp: 400, pay_policy: openedPolicy });
});

it('3.4 enforces point administration scope and retires the individual activation contract', async () => {
  await db.expectError(otherOwner, listPoints, 'forbidden', [partner]);
  await db.expectError(supervisor, assignPoint, 'forbidden', [left, null, null, today, 0]);
  await db.expectError(otherOwner, assignPoint, 'forbidden', [left, null, null, today, 0]);
  await db.expectError(owner, assignPoint, 'version-conflict', [left, null, null, today, 999]);
  await db.expectError(owner, assignPoint, 'validation', [left, null, null, 'infinity', 999]);
  await expect(db.as(null, listPoints, [partner])).rejects.toThrow('permission denied');

  const [retired] = await db.admin(`select to_regprocedure('public.staff_location_pay_set(uuid,uuid,boolean,date,int)') as command`);
  expect(retired.command).toBeNull();
  const [{ row }] = await db.as<{ row: object }>(owner,
    `select row from jsonb_array_elements(public.staff_list($1,$2)) row where row->>'user_id'=$3`, [partner, today, employee]);
  expect(row).not.toHaveProperty('location_pay');

  const sub = await db.userId(owner);
  await expect(db.db.transaction(async transaction => {
    await transaction.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub, role: 'authenticated', session_id: crypto.randomUUID() })]);
    await transaction.exec('set local role authenticated');
    await transaction.query(listPoints, [partner]);
  })).rejects.toThrow('unauthenticated');
});

it('3.4 resolves current and scheduled policies using the local date of each point', async () => {
  const [{ id: west, day: westDay }, { id: east, day: eastDay }] = await db.admin<{ id: string; day: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-to-west','Запад','Город',$1,'RUB','2020-01-01','Pacific/Pago_Pago'),
      ('qa-pay-to-east','Восток','Город',$1,'RUB','2020-01-01','Pacific/Kiritimati')
    returning id,(now() at time zone timezone)::date::text as day`, [partner]);
  expect(eastDay > westDay).toBe(true);
  const login = 'point-pay-local-day';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid,$4::uuid],false) id`, [partner, login, west, east]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,300,12000,false,null,$3,0,null)', [partner, id, westDay]);
  await db.as(owner, assignPoint, [east, leftScheme, 1, null, 0]);
  await db.as(owner, assignPoint, [west, leftScheme, 1, eastDay, 0]);

  const [{ data }] = await db.as<{ data: { location_id: string }[] }>(owner, listPoints, [partner]);
  expect(data.find(point => point.location_id === east)).toMatchObject({ today: eastDay, effective_from: eastDay, policy: leftPolicy });
  expect(data.find(point => point.location_id === west)).toMatchObject({ today: westDay, effective_from: null, policy: null,
    scheduled: [{ effective_from: eastDay, policy: leftPolicy }] });
  const email = login + '@access.bron.local';
  const [{ data: home }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(email,
    'select public.staff_home(null) data');
  expect(home.locations.find(point => point.location_id === west)?.pay_today).toMatchObject({ fee_minor: 12000, rate_bp: 300 });
  expect(home.locations.find(point => point.location_id === east)?.pay_today).toMatchObject({ ...leftPolicy,
    point_pay: { location_id: east, effective_from: eastDay, scheme_id: leftScheme, scheme_version: 1 },
  });
});

it('3.4 retains the trainee fixed amount while using the point percentage', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-location-trainee','Стажировка','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const phone = '79995550443';
  await db.as(owner, `select public.staff_profile_save_phone(null,$1,'Стажёр',$2,'test-password',
    array[$3::uuid],0,0,false,$4) id`, [partner, phone, point, {
    employee_kind: 'trainee', learning_enabled: true, internship_from: today, internship_until: today, internship_floor_minor: 30000,
  }]);
  await db.as(owner, assignPoint, [point, leftScheme, 1, today, 0]);
  expect(await submit(phone + '@staff.bron.local', point, today, 20000)).toMatchObject({ earned_minor: 31000, rate_bp: 500,
    pay_policy: { ...leftPolicy, fee_minor: 30000 },
  });
});

it('3.4 requires usable automatic fallback or configured point terms before accepting a new shift', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-location-unconfigured','Без схемы','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const [{ quote }] = await db.as<{ quote: { policy: unknown } }>(owner,
    'select public.automatic_pay_preview($1) quote', [left]);
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, quote.policy, true]);
  await db.expectError(owner, assignPoint, 'validation', [point, scheme, 1, today, 0]);

  const login = 'point-pay-personal-auto';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid,$4::uuid],false) id`, [partner, login, left, point]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,0,0,false,$3,$4,0,null)', [partner, id, quote.policy, today]);
  const email = login + '@access.bron.local';
  const [{ data: home }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(email,
    'select public.staff_home(null) data');
  expect(home.locations.find(item => item.location_id === left)?.pay_today).toEqual(quote.policy);
  expect(home.locations.find(item => item.location_id === point)?.pay_today).toMatchObject({ point_pay_error: 'automatic_fallback_mismatch' });
  const operation = crypto.randomUUID();
  const detail = await db.expectError(email, 'select public.shift_submit($1,$2,20000,0,$3)', 'validation', [point, today, operation]);
  expect(detail).toContain('личный автоматический расчёт настроен для другой точки');
  expect(await db.admin('select id from public.work_shift where employee_id=$1 and location_id=$2', [id, point])).toEqual([]);
  await db.as(owner, assignPoint, [point, leftScheme, 1, today, 0]);
  expect(await submit(email, point, today, 20000, operation)).toMatchObject({ earned_minor: 51000, rate_bp: 500,
    pay_policy: { ...leftPolicy, point_pay: { location_id: point } },
  });
});

it('3.3 skips first-acceptance actions when a supervisor corrects a shift after its point switches to automatic', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-correct-old-plan','Сверка','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const login = 'point-pay-correct-old-plan';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, point]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,300,12000,false,null,$3,0,null)', [partner, id, today]);
  const saved = await submit(login + '@access.bron.local', point, today, 20000);
  expect(saved).toMatchObject({ earned_minor: 12600, rate_bp: 300 });

  const [{ quote }] = await db.as<{ quote: { policy: Record<string, unknown> } }>(owner,
    'select public.automatic_pay_preview($1) quote', [point]);
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, { ...quote.policy, name: 'Авто для сверки' }, true]);
  await db.as(owner, assignPoint, [point, scheme, 1, today, 0]);
  await db.as(owner, 'select public.staff_shift_correct($1,40000,0,$2,$3,$4)',
    [saved.id, saved.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  const [corrected] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where id=$1', [saved.id]);
  expect(corrected).toEqual({ earned_minor: 13200, rate_bp: 300, pay_policy: saved.pay_policy });
  expect(await db.admin('select total_minor from app_private.automatic_pay_basis where location_id=$1 and day=$2', [point, today])).toEqual([]);
});

it('3.4 uses the historical point scheme when a supervisor records a former assignment', async () => {
  const [{ id: former }, { id: current }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-previous-assignment','Прежняя','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-current-assignment','Текущая','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const login = 'point-pay-transferred';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, former]);
  await db.as(owner, 'select public.staff_pay_save($1,$2,300,12000,false,null,$3,0,null)', [partner, id, yesterday]);
  await db.as(owner, assignPoint, [former, leftScheme, 1, yesterday, 0]);
  await db.as(owner, "select public.staff_terms_set($1,'Продавец',array[$2::uuid],300,12000,false)", [id, current]);

  await db.expectError(login + '@access.bron.local', 'select public.shift_submit($1,$2,20000,0,$3)', 'not-found', [former, yesterday, crypto.randomUUID()]);
  await db.as(owner, 'select public.revenue_save($1,$2,20000,0,null,$3)', [former, yesterday, id]);
  const [saved] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where employee_id=$1 and location_id=$2', [id, former]);
  expect(saved).toMatchObject({ earned_minor: 51000, rate_bp: 500, pay_policy: { ...leftPolicy,
    point_pay: { location_id: former, effective_from: yesterday, scheme_id: leftScheme, scheme_version: 1 },
  } });
});

it('3.4 checks current point coverage for scoped profile creators and keeps partner terms as a reserve', async () => {
  const [{ id: covered }, { id: future }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-coverage-current','Настроена','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-coverage-future','Запланирована','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const coverage = 'select public.staff_location_pay_covered($1,$2) covered';
  expect(await db.as(owner, coverage, [partner, [covered]])).toEqual([{ covered: false }]);
  await db.as(owner, assignPoint, [covered, leftScheme, 1, today, 0]);
  await db.as(owner, assignPoint, [future, leftScheme, 1, tomorrow, 0]);
  expect(await db.as(owner, coverage, [partner, [covered]])).toEqual([{ covered: true }]);
  expect(await db.as(owner, coverage, [partner, [covered, future]])).toEqual([{ covered: false }]);

  const login = 'point-pay-coverage-supervisor';
  const [{ id: delegate }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Управляющий',$2,
    'test-password',array[$3::uuid],true) id`, [partner, login, covered]);
  await db.admin(`update public.staff_member set checked_access='{"view_staff":false,"create_staff":true,"procurement":false,"manage_pay":false}' where user_id=$1`, [delegate]);
  const delegateEmail = login + '@access.bron.local';
  expect(await db.as(delegateEmail, coverage, [partner, [covered]])).toEqual([{ covered: true }]);
  await db.expectError(delegateEmail, coverage, 'forbidden', [partner, [covered, future]]);
  await db.expectError(supervisor, coverage, 'forbidden', [partner, [left]]);
  await db.expectError(otherOwner, coverage, 'forbidden', [partner, [covered]]);
  await db.expectError(owner, coverage, 'validation', [partner, []]);
  await expect(db.as(null, coverage, [partner, [covered]])).rejects.toThrow('permission denied');

  const phone = '79995550441';
  const [{ id }] = await db.as<{ id: string }>(delegateEmail, `select public.staff_profile_save_phone(null,$1,'Продавец',$2,'test-password',
    array[$3::uuid],0,0,true,'{"employee_kind":"employee","learning_enabled":true}') id`, [partner, phone, covered]);
  const saved = await submit(phone + '@staff.bron.local', covered, today, 20000);
  expect(saved).toMatchObject({ earned_minor: 51000, rate_bp: 500 });

  await db.as(owner, assignPoint, [covered, null, null, today, 1]);
  expect(await db.as(owner, coverage, [partner, [covered]])).toEqual([{ covered: false }]);
  expect(await db.admin('select app_private.staff_pay_policy_at_point($1,$2,$3)=app_private.team_pay_on($4,$3) reserve',
    [id, covered, today, partner])).toEqual([{ reserve: true }]);
});
