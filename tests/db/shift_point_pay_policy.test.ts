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
  await db.admin('insert into app_private.location_pay_policy_version(location_id,effective_from,revision) values($1,$2,2)', [right, tomorrow]);

  const [{ data }] = await db.as<{ data: { location_id: string }[] }>(owner, listPoints, [partner]);
  expect(data.find(point => point.location_id === right)).toMatchObject({ revision: 2, today, effective_from: today,
    policy: rightPolicy, scheduled: [{ effective_from: tomorrow, policy: null }] });
  expect(await submit(worker, left, yesterday, 20000)).toMatchObject({ earned_minor: null, rate_bp: null, counts_as_exit: true,
    pay_policy: { point_pay_error: 'missing_scheme' } });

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

  const updatedPolicy = { ...leftPolicy, name: 'Новые условия точки', fee_minor: 70000, rate_bp: 800 };
  const [{ id: updatedScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, updatedPolicy, true]);
  await db.as(owner, assignPoint, [left, updatedScheme, 1, today, 1]);
  const [{ data: updatedHome }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(worker,
    'select public.staff_home(null) data');
  expect(updatedHome.locations.find(point => point.location_id === left)?.pay_today).toMatchObject(updatedPolicy);
  await db.as(owner, 'select public.staff_shift_correct($1,40000,0,$2,$3,$4)',
    [first.id, first.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  const [corrected] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where id=$1', [first.id]);
  expect(corrected).toMatchObject({ earned_minor: 52000, rate_bp: 500, pay_policy: leftPolicy });
});

it('3.4 closes a previously opened shift with the saved point scheme after a schedule change', async () => {
  const login = 'point-pay-open-shift';
  const email = login + '@access.bron.local';
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, third]);
  await db.as(owner, assignPoint, [third, leftScheme, 1, today, 0]);
  const [{ id: shift }] = await db.as<{ id: string }>(email, 'select (public.shift_open($1)).id', [third]);

  const updatedPolicy = { ...leftPolicy, name: 'Новая схема открытой смены', fee_minor: 13000, rate_bp: 400 };
  const [{ id: updatedScheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, updatedPolicy, true]);
  await db.as(owner, assignPoint, [third, updatedScheme, 1, today, 1]);
  const [{ data }] = await db.as<{ data: { open_shift: Shift; locations: { pay_today: unknown }[] } }>(email, 'select public.staff_home(null) data');
  expect(data.open_shift.pay_policy).toMatchObject(leftPolicy);
  expect(data.locations[0].pay_today).toMatchObject(updatedPolicy);
  const [{ result }] = await db.as<{ result: { shift: Shift } }>(email, 'select public.shift_close($1,20000,0,null) result', [shift]);
  expect(result.shift).toMatchObject({ earned_minor: 51000, rate_bp: 500, pay_policy: leftPolicy });
});

it('3.4 enforces point administration scope and retires the individual activation contract', async () => {
  await db.expectError(otherOwner, listPoints, 'forbidden', [partner]);
  await db.expectError(supervisor, assignPoint, 'forbidden', [left, null, null, today, 0]);
  await db.expectError(otherOwner, assignPoint, 'forbidden', [left, null, null, today, 0]);
  await db.expectError(owner, assignPoint, 'version-conflict', [left, leftScheme, 1, today, 999]);
  await db.expectError(owner, assignPoint, 'validation', [left, leftScheme, 1, 'infinity', 999]);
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
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid,$4::uuid],false) id`, [partner, login, west, east]);
  await db.as(owner, assignPoint, [east, leftScheme, 1, null, 0]);
  await db.as(owner, assignPoint, [west, leftScheme, 1, eastDay, 0]);

  const [{ data }] = await db.as<{ data: { location_id: string }[] }>(owner, listPoints, [partner]);
  expect(data.find(point => point.location_id === east)).toMatchObject({ today: eastDay, effective_from: eastDay, policy: leftPolicy });
  expect(data.find(point => point.location_id === west)).toMatchObject({ today: westDay, effective_from: null, policy: null,
    scheduled: [{ effective_from: eastDay, policy: leftPolicy }] });
  const email = login + '@access.bron.local';
  const [{ data: home }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(email,
    'select public.staff_home(null) data');
  expect(home.locations.find(point => point.location_id === west)?.pay_today).toEqual({ point_pay_error: 'missing_scheme' });
  expect(home.locations.find(point => point.location_id === east)?.pay_today).toMatchObject({ ...leftPolicy,
    point_pay: { location_id: east, effective_from: eastDay, scheme_id: leftScheme, scheme_version: 1 },
  });
});

it('3.4 uses the same point scheme for a trainee with legacy personal terms', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-location-trainee','Стажировка','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const login = 'point-pay-trainee';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Стажёр',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, point]);
  await db.admin(`update public.staff_member set employee_kind='trainee',internship_from=$2,internship_until=$2,
    internship_floor_minor=30000 where user_id=$1`, [id, today]);
  await db.as(owner, assignPoint, [point, leftScheme, 1, today, 0]);
  expect(await submit(login + '@access.bron.local', point, today, 20000)).toMatchObject({ earned_minor: 51000, rate_bp: 500,
    pay_policy: leftPolicy,
  });
});

it('3.4 records revenue before resolving a point scheme and rejects an automatic template for another point', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-location-unconfigured','Без схемы','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const [{ quote }] = await db.as<{ quote: { policy: unknown } }>(owner,
    'select public.automatic_pay_preview($1) quote', [left]);
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, quote.policy, true]);
  await db.expectError(owner, assignPoint, 'validation', [point, scheme, 1, today, 0]);

  const login = 'point-pay-personal-auto';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid,$4::uuid],false) id`, [partner, login, left, point]);
  await db.admin('update public.staff_member set use_partner_motivation=false,custom_pay=$2 where user_id=$1', [id, quote.policy]);
  const email = login + '@access.bron.local';
  const [{ data: home }] = await db.as<{ data: { locations: { location_id: string; pay_today: unknown }[] } }>(email,
    'select public.staff_home(null) data');
  expect(home.locations.find(item => item.location_id === point)?.pay_today).toEqual({ point_pay_error: 'missing_scheme' });
  const operation = crypto.randomUUID();
  const pending = await submit(email, point, today, 20000, operation);
  expect(pending).toMatchObject({ earned_minor: null, pay_policy: { point_pay_error: 'missing_scheme' } });
  await db.as(owner, assignPoint, [point, leftScheme, 1, today, 0]);
  expect((await db.admin<Shift>('select * from public.work_shift where id=$1', [pending.id]))[0]).toMatchObject({ earned_minor: 51000, rate_bp: 500,
    pay_policy: { ...leftPolicy, point_pay: { location_id: point } },
  });
});

it('3.3 skips first-acceptance actions when a supervisor corrects a shift after its point switches to automatic', async () => {
  const [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-correct-old-plan','Сверка','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const login = 'point-pay-correct-old-plan';
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, point]);
  await db.as(owner, assignPoint, [point, leftScheme, 1, today, 0]);
  const saved = await submit(login + '@access.bron.local', point, today, 20000);
  expect(saved).toMatchObject({ earned_minor: 51000, rate_bp: 500 });

  const [{ quote }] = await db.as<{ quote: { policy: Record<string, unknown> } }>(owner,
    'select public.automatic_pay_preview($1) quote', [point]);
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, saveScheme, [partner, null, 0, { ...quote.policy, name: 'Авто для сверки' }, true]);
  await db.as(owner, assignPoint, [point, scheme, 1, today, 1]);
  await db.as(owner, 'select public.staff_shift_correct($1,40000,0,$2,$3,$4)',
    [saved.id, saved.revision, 'Уточнена касса смены', crypto.randomUUID()]);
  const [corrected] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where id=$1', [saved.id]);
  expect(corrected).toEqual({ earned_minor: 52000, rate_bp: 500, pay_policy: saved.pay_policy });
  expect(await db.admin('select total_minor from app_private.automatic_pay_basis where location_id=$1 and day=$2', [point, today])).toEqual([]);
});

it('3.4 uses the historical point scheme when a supervisor records a former assignment', async () => {
  const [{ id: former }, { id: current }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-previous-assignment','Прежняя','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-pay-current-assignment','Текущая','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  const login = 'point-pay-transferred';
  const [{ id }] = await db.as<{ id: string }>(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false) id`, [partner, login, former]);
  await db.as(owner, assignPoint, [former, leftScheme, 1, yesterday, 0]);
  await db.admin('update public.staff_member set location_ids=array[$2::uuid] where user_id=$1', [id, current]);

  await db.expectError(login + '@access.bron.local', 'select public.shift_submit($1,$2,20000,0,$3)', 'not-found', [former, yesterday, crypto.randomUUID()]);
  await db.as(owner, 'select public.revenue_save($1,$2,20000,0,null,$3)', [former, yesterday, id]);
  const [saved] = await db.admin('select earned_minor, rate_bp, pay_policy from public.work_shift where employee_id=$1 and location_id=$2', [id, former]);
  expect(saved).toMatchObject({ earned_minor: 51000, rate_bp: 500, pay_policy: { ...leftPolicy,
    point_pay: { location_id: former, effective_from: yesterday, scheme_id: leftScheme, scheme_version: 1 },
  } });
});
