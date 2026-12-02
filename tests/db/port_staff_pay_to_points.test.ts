import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const migration = readFileSync(new URL('../../supabase/migrations/20261202130005_port_staff_pay_to_points.sql', import.meta.url), 'utf8');
const tier = { from_minor: 0, rate_bp: 1375, bonus_minor: 2000 };
const team = { floor_minor: 76543, tiers: [tier] };
const fixed = { mode: 'legacy', fee_minor: 43210, rate_bp: 1375 };
const otherFixed = { mode: 'legacy', fee_minor: 33300, rate_bp: 900 };
const futureFixed = { mode: 'legacy', fee_minor: 87654, rate_bp: 1800 };
let db: TestDb;
let partner: string;
let consistent: string, competing: string, binding: string, otherPoint: string, scheduled: string, empty: string, trainee: string, upcoming: string;
let sharedA: string, sharedB: string;
let knownScheme: string, today: string, nextDay: string;
let boundPolicy: object;
let acceptedBefore: object[];

async function addPoint(code: string) {
  return (await db.admin<{ id: string }>(`insert into public.location(code, name, city, partner_id, currency, timezone, opened_on)
    values($1, $1, 'Тестовый город', $2, 'RUB', 'Asia/Yekaterinburg', '2020-01-01') returning id`, [`qa-port-${code}`, partner]))[0].id;
}

async function addEmployee(locations: string[], policy: object | null, kind = 'employee', active = true) {
  const login = 'migration.' + crypto.randomUUID();
  const [{ id }] = await db.admin<{ id: string }>('insert into auth.users(email) values($1) returning id', [`${login}@example.invalid`]);
  await db.admin(`insert into public.staff_member(user_id,partner_id,phone,location_ids,use_partner_motivation,rate_bp,shift_fee_minor,
      custom_pay,employee_kind,internship_from,internship_until,internship_floor_minor,active)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,13579,$12)`, [id, partner, login, locations, policy === null,
    policy && 'rate_bp' in policy ? policy.rate_bp : 0, policy && 'fee_minor' in policy ? policy.fee_minor : 0,
    policy && JSON.stringify(policy), kind, kind === 'trainee' ? today : null, kind === 'trainee' ? nextDay : null, active]);
  return id;
}

const assignments = (point: string) => db.admin<{ policy: object; effective_from: string; scheme_id: string; scheme_version: number }>(`
  select policy,effective_from::text,scheme_id,scheme_version from app_private.location_pay_policy_version
  where location_id=$1 order by effective_from`, [point]);

const catalogue = () => db.admin<{ policy: object }>(`
  select policy - 'name' policy from app_private.pay_scheme where partner_id=$1 and active`, [partner]);

const acceptedShifts = () => db.admin(`select id,pay_policy,earned_minor,rate_bp,shift_fee_minor
  from public.work_shift where status='closed' order by id`);

beforeAll(async () => {
  db = await createTestDb({ prePointPayroll: true });
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [consistent, competing, binding, otherPoint, scheduled, empty, trainee, upcoming, sharedA, sharedB] = await Promise.all([
    'consistent', 'competing', 'binding', 'other', 'scheduled', 'empty', 'trainee', 'upcoming', 'shared-a', 'shared-b',
  ].map(addPoint));
  [{ today, nextDay }] = await db.admin<{ today: string; nextDay: string }>(`
    select app_private.local_today($1)::text today,(app_private.local_today($1)+1)::text "nextDay"`, [consistent]);
  [{ id: knownScheme }] = await db.admin<{ id: string }>(`
    insert into app_private.pay_scheme(partner_id, policy, version) values($1,$2,7) returning id`,
  [partner, JSON.stringify({ ...fixed, name: 'Настроенная схема' })]);
  await addEmployee([consistent], { ...fixed, name: 'Данные сотрудника А' });
  await addEmployee([consistent], { ...fixed, name: 'Данные сотрудника Б' });
  await addEmployee([consistent, empty], { ...otherFixed, name: 'Доступ закрыт' }, 'employee', false);
  await addEmployee([competing], { ...fixed, name: 'Основной фикс' });
  await addEmployee([competing], { ...otherFixed, name: 'Другой фикс' });
  boundPolicy = { ...team, automatic: { currency: 'RUB', location_id: binding, staffing: {}, source: 'starter' } };
  await addEmployee([binding, otherPoint], { ...boundPolicy, name: 'Авто расчёт' });
  await addEmployee([scheduled], { ...fixed, name: 'Текущая оплата' });
  await db.admin(`insert into app_private.location_pay_policy_version(location_id,effective_from,revision,scheme_id,scheme_version,policy)
    values($1,$2,1,$3,7,$4)`, [scheduled, nextDay, knownScheme, JSON.stringify({ ...fixed, name: 'Настроенная схема' })]);
  await db.admin(`insert into app_private.team_pay_version(partner_id,effective_from,policy) values($1,$2,$3)
    on conflict (partner_id,effective_from) do update set policy=excluded.policy`, [partner, today, JSON.stringify(team)]);
  await addEmployee([sharedA, sharedB], null);
  await addEmployee([trainee], null, 'trainee');
  const futureEmployee = await addEmployee([upcoming], { ...fixed, name: 'Сейчас' });
  await db.admin(`insert into app_private.employee_pay_version(employee_id,effective_from,terms)
    select employee_id,$2,jsonb_set(terms,'{custom}',$3::jsonb) from app_private.employee_pay_version where employee_id=$1`,
  [futureEmployee, nextDay, JSON.stringify({ ...futureFixed, name: 'Завтра' })]);
  acceptedBefore = await acceptedShifts();
  await db.db.exec(migration);
});

afterAll(async () => db?.db.close());

it('reuses the established catalogue version when all effective formulas agree', async () => {
  expect(await assignments(consistent)).toEqual([
    { policy: { ...fixed, name: 'Настроенная схема' }, effective_from: today, scheme_id: knownScheme, scheme_version: 7 },
  ]);
  expect(await assignments(empty)).toEqual([]);
});

it('uses one catalogue entry for the effective shared formula across points and preserves accepted shifts', async () => {
  const [left, right] = await Promise.all([assignments(sharedA), assignments(sharedB)]);
  expect(left).toMatchObject([{ policy: team, effective_from: today }]);
  expect(right).toEqual(left);
  expect(acceptedBefore.length).toBeGreaterThan(0);
  expect(await acceptedShifts()).toEqual(acceptedBefore);
});

it('keeps competing cash formulas available without assigning either to the point', async () => {
  expect(await assignments(competing)).toEqual([]);
  const entries = await catalogue();
  expect(entries.filter(({ policy }) => 'fee_minor' in policy && policy.fee_minor === otherFixed.fee_minor)).toHaveLength(1);
  expect(entries).toContainEqual({ policy: otherFixed });
});

it('ports a bound automatic scheme only to its own point and keeps its metadata', async () => {
  expect(await assignments(binding)).toMatchObject([{ effective_from: today, policy: boundPolicy }]);
  expect(await assignments(otherPoint)).toEqual([]);
  expect((await catalogue()).filter(entry => 'automatic' in entry.policy)).toEqual([{ policy: boundPolicy }]);
});

it('preserves planned point versions and excludes ambiguous personal terms', async () => {
  expect(await assignments(scheduled)).toMatchObject([{ effective_from: nextDay, scheme_id: knownScheme, scheme_version: 7 }]);
  expect(await assignments(trainee)).toEqual([]);
  expect(await assignments(upcoming)).toEqual([]);
  expect(await catalogue()).toContainEqual({ policy: team });
  expect(await catalogue()).not.toContainEqual({ policy: { ...team, floor_minor: 13579 } });
  expect(await catalogue()).not.toContainEqual({ policy: futureFixed });
});

it('keeps point assignments, named schemes, and migration audit idempotent', async () => {
  const before = await db.admin(`select action,entity_id,diff from public.audit_event
    where action='staff.point_pay_migrated' order by id`);
  const count = (await catalogue()).length;
  expect(before).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity_id: consistent, diff: expect.objectContaining({ status: 'assigned' }) }),
    expect.objectContaining({ entity_id: competing, diff: expect.objectContaining({ status: 'conflicting-formulas' }) }),
    expect.objectContaining({ entity_id: otherPoint, diff: expect.objectContaining({ status: 'incompatible-formula' }) }),
  ]));
  await db.db.exec(migration);
  expect(await assignments(consistent)).toHaveLength(1);
  expect(await catalogue()).toHaveLength(count);
  expect(await db.admin(`select action,entity_id,diff from public.audit_event
    where action='staff.point_pay_migrated' order by id`)).toEqual(before);
});
