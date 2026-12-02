import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const create = 'select public.location_pay_policy_create($1,$2,$3,$4)';
const fixedTiers = { name: 'Фикс и ступени точки', mode: 'legacy', fee_minor: 50000, rate_bp: 500,
  rate_tiers: [{ from_minor: 0, rate_bp: 500 }, { from_minor: 20000, rate_bp: 1250 }] };
let db: TestDb, partner: string, manualPoint: string, autoPoint: string, otherPoint: string, foreign: string, today: string;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: manualPoint }, { id: autoPoint }, { id: otherPoint }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-inline-pay-manual','Ручная','Город',$1,'RUB','2020-01-01','Pacific/Kiritimati'),
      ('qa-inline-pay-automatic','Авто','Город',$1,'RUB','2020-01-01','UTC'),
      ('qa-inline-pay-other','Другая','Город',$1,'RUB','2020-01-01','UTC') returning id`, [partner]);
  [{ id: foreign }] = await db.admin<{ id: string }>('select id from public.location where partner_id<>$1 limit 1', [partner]);
  [{ today }] = await db.admin<{ today: string }>('select app_private.local_today($1)::text today', [manualPoint]);
});

afterAll(() => db?.db.close());

async function schemeNamed(name: string) {
  return db.admin<{ id: string; version: number; active: boolean; policy: unknown }>(
    "select id,version,active,policy from app_private.pay_scheme where partner_id=$1 and policy->>'name'=$2", [partner, name]);
}

async function assignments(point: string) {
  return db.admin(`select effective_from::text,revision,scheme_id,scheme_version,policy
    from app_private.location_pay_policy_version where location_id=$1 order by effective_from`, [point]);
}

it('3.4 creates a fixed tier scheme and attaches it to its point in one save, using the local date', async () => {
  const login = 'inline-pay-worker';
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false)`, [partner, login, manualPoint]);
  const [{ id: shift }] = await db.as<{ id: string }>(login + '@access.bron.local',
    "select public.shift_submit($1,$2,10000,10000,gen_random_uuid())->'shift'->>'id' id", [manualPoint, today]);
  expect(await db.admin('select earned_minor from public.work_shift where id=$1', [shift])).toEqual([{ earned_minor: null }]);

  await db.as(owner, create, [manualPoint, fixedTiers, null, 0]);
  const catalogue = await schemeNamed(fixedTiers.name);
  expect(catalogue).toEqual([{ id: expect.any(String), version: 1, active: true, policy: fixedTiers }]);
  expect(await assignments(manualPoint)).toEqual([{ effective_from: today, revision: 1, scheme_id: catalogue[0].id,
    scheme_version: 1, policy: fixedTiers }]);
  expect(await db.admin('select earned_minor,rate_bp from public.work_shift where id=$1', [shift]))
    .toEqual([{ earned_minor: 52500, rate_bp: 1250 }]);

  await db.expectError(owner, create, 'version-conflict', [manualPoint, fixedTiers, null, 0]);
  expect(await schemeNamed(fixedTiers.name)).toEqual(catalogue);
  expect(await assignments(manualPoint)).toHaveLength(1);
});

it('3.4 rolls back an automatic template for another point and allows saving it at its own point', async () => {
  const [{ quote }] = await db.as<{ quote: { policy: Record<string, unknown> } }>(owner,
    'select public.automatic_pay_preview($1) quote', [autoPoint]);
  const policy = { ...quote.policy, name: 'Авто из формы точки' };
  const detail = await db.expectError(owner, create, 'validation', [otherPoint, policy, null, 0]);
  expect(detail).toContain('другой точки или валюты');
  expect(await schemeNamed(policy.name)).toEqual([]);
  expect(await assignments(otherPoint)).toEqual([]);

  await db.as(owner, create, [autoPoint, policy, null, 0]);
  expect(await schemeNamed(policy.name)).toHaveLength(1);
  expect(await assignments(autoPoint)).toMatchObject([{ policy }]);
});

it('3.4 denies outside scope and leaves both timelines untouched on invalid saves', async () => {
  const invalid = { ...fixedTiers, name: 'Некорректная схема', rate_bp: 10001 };
  const valid = { ...fixedTiers, name: 'Схема для проверки дат' };
  await db.expectError(owner, create, 'forbidden', [foreign, valid, null, 0]);
  await db.expectError('beta.owner@demo.example.com', create, 'forbidden', [otherPoint, valid, null, 0]);
  await expect(db.as(null, create, [otherPoint, valid, null, 0])).rejects.toThrow('permission denied');
  await db.expectError(owner, create, 'validation', [otherPoint, valid, 'infinity', 0]);
  await db.expectError(owner, create, 'validation', [otherPoint, invalid, null, 0]);
  expect(await schemeNamed(valid.name)).toEqual([]);
  expect(await schemeNamed(invalid.name)).toEqual([]);
  expect(await assignments(otherPoint)).toEqual([]);
});
