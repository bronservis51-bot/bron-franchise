import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const update = 'select public.location_pay_policy_update($1,$2,$3,$4)';
const policy = { name: 'Фикс и процент', mode: 'legacy', fee_minor: 50000, rate_bp: 500,
  rate_tiers: [{ from_minor: 0, rate_bp: 500 }, { from_minor: 20000, rate_bp: 1250 }] };
let db: TestDb, partner: string, east: string, west: string, autoPoint: string, target: string, foreign: string;
let today: string, yesterday: string;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: east }, { id: west }, { id: autoPoint }, { id: target }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-direct-pay-east','Восток','Город',$1,'RUB','2020-01-01','Pacific/Kiritimati'),
      ('qa-direct-pay-west','Запад','Город',$1,'RUB','2020-01-01','Pacific/Pago_Pago'),
      ('qa-direct-pay-auto','Авто','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-direct-pay-target','Другая','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  [{ id: foreign }] = await db.admin<{ id: string }>('select id from public.location where partner_id<>$1 limit 1', [partner]);
  [{ today, yesterday }] = await db.admin<{ today: string; yesterday: string }>(
    'select day::text today,(day-1)::text yesterday from app_private.local_today($1) day', [east]);
});

afterAll(() => db?.db.close());

const assignments = (point: string) => db.admin(`select effective_from::text,revision,scheme_id,scheme_version,policy
  from app_private.location_pay_policy_version where location_id=$1 order by effective_from`, [point]);

const catalogueRows = (name: string) => db.admin("select id from app_private.pay_scheme where partner_id=$1 and policy->>'name'=$2", [partner, name]);

it('3.4 saves identical display names independently at two points and prices only eligible pending shifts', async () => {
  const login = 'direct-pay-worker';
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false)`, [partner, login, east]);
  const submit = async (day: string) => (await db.as<{ id: string }>(login + '@access.bron.local',
    "select public.shift_submit($1,$2,10000,10000,gen_random_uuid())->'shift'->>'id' id", [east, day]))[0].id;
  const previous = await submit(yesterday);
  const current = await submit(today);

  await db.as(owner, update, [east, policy, null, 0]);
  await db.as(owner, update, [west, policy, null, 0]);
  expect(await catalogueRows(policy.name)).toEqual([]);
  expect(await assignments(east)).toEqual([{ effective_from: today, revision: 1, scheme_id: null, scheme_version: null, policy }]);
  const [{ local }] = await db.admin<{ local: string }>('select app_private.local_today($1)::text local', [west]);
  expect(await assignments(west)).toEqual([{ effective_from: local, revision: 1, scheme_id: null, scheme_version: null, policy }]);
  const [{ data }] = await db.as<{ data: { location_id: string }[] }>(owner, 'select public.location_pay_policy_list($1) data', [partner]);
  expect(data.find(point => point.location_id === east)).toMatchObject({ scheme_id: null, scheme_version: null, policy });
  const read = async (id: string) => (await db.admin('select earned_minor,pay_policy,revision from public.work_shift where id=$1', [id]))[0];
  const priced = await read(current);
  expect(priced).toMatchObject({ earned_minor: 52500, pay_policy: { ...policy,
    point_pay: { location_id: east, effective_from: today, scheme_id: null, scheme_version: null } } });
  expect(await read(previous)).toMatchObject({ earned_minor: null, pay_policy: { point_pay_error: 'missing_scheme' } });

  const changed = { ...policy, fee_minor: 70000 };
  const scheduled = { ...policy, fee_minor: 80000 };
  const [{ tomorrow }] = await db.admin<{ tomorrow: string }>('select (app_private.local_today($1)+1)::text tomorrow', [east]);
  await db.as(owner, update, [east, scheduled, tomorrow, 1]);
  await db.expectError(owner, update, 'version-conflict', [east, changed, today, 0]);
  await db.as(owner, update, [east, changed, today, 2]);
  expect(await assignments(east)).toMatchObject([
    { effective_from: today, policy: changed, revision: 3 },
    { effective_from: tomorrow, policy: scheduled, revision: 2 },
  ]);
  expect(await read(current)).toEqual(priced);
  expect(await catalogueRows(policy.name)).toEqual([]);
});

it('3.4 accepts a matching automatic policy and leaves the other point untouched on mismatch', async () => {
  const [{ quote }] = await db.as<{ quote: { policy: Record<string, unknown> } }>(owner,
    'select public.automatic_pay_preview($1) quote', [autoPoint]);
  const automatic = { ...quote.policy, name: 'Автоматический расчёт точки' };
  const detail = await db.expectError(owner, update, 'validation', [target, automatic, null, 0]);
  expect(detail).toContain('другой точки или валюты');
  expect(await assignments(target)).toEqual([]);
  await db.as(owner, update, [autoPoint, automatic, null, 0]);
  expect(await assignments(autoPoint)).toMatchObject([{ policy: automatic, revision: 1, scheme_id: null, scheme_version: null }]);
  expect(await catalogueRows(automatic.name)).toEqual([]);
});

it('3.4 denies changes outside the partner and refuses invalid direct policies or dates', async () => {
  await db.expectError(owner, update, 'forbidden', [foreign, policy, null, 0]);
  await db.expectError('beta.owner@demo.example.com', update, 'forbidden', [target, policy, null, 0]);
  await expect(db.as(null, update, [target, policy, null, 0])).rejects.toThrow('permission denied');
  await db.expectError(owner, update, 'validation', [target, { ...policy, rate_bp: 10001 }, null, 0]);
  await db.expectError(owner, update, 'validation', [target, null, null, 0]);
  await db.expectError(owner, update, 'validation', [target, policy, 'infinity', 0]);
  expect(await assignments(target)).toEqual([]);
});
