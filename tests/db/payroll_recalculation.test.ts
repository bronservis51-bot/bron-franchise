import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const login = 'payroll-audit-worker';
const employee = `${login}@access.bron.local`;
const update = 'select public.location_pay_policy_update($1,$2,$3,$4)';
const preview = 'select public.staff_payroll_recalculation_preview($1,$2,$3,$4,$5,$6) plan';
const apply = 'select public.staff_payroll_recalculation_apply($1,$2,$3,$4,$5,$6,$7) result';
const oldPolicy = { name: 'Процент', floor_minor: 100000, tiers: [{ from_minor: 0, rate_bp: 1800, bonus_minor: 0 }] };
const pointPolicy = { name: 'Точка', floor_minor: 100000, tiers: [{ from_minor: 0, rate_bp: 2300, bonus_minor: 20000 }] };
let db: TestDb, partner: string, point: string, foreign: string;
let dates: { first: string; second: string; third: string; fourth: string; today: string };

type Plan = { from: string; through: string; version: string;
  rows: { shift_id: string; before_minor: number | null; after_minor: number | null; blocked: string | null }[] };

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-payroll-recalc','Перерасчёт','Город',$1,'RUB','2020-01-01','Europe/Moscow') returning id`, [partner]);
  [{ id: foreign }] = await db.admin<{ id: string }>('select id from public.location where partner_id<>$1 limit 1', [partner]);
  [dates] = await db.admin<typeof dates>(`select (d-4)::text as "first",(d-3)::text as "second",(d-2)::text as "third",
    (d-1)::text as "fourth",d::text as today from app_private.local_today($1) d`, [point]);
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,'test-password',array[$3::uuid],false)`, [partner, login, point]);
});
afterAll(() => db?.db.close());

const submit = async (day: string) => (await db.as<{ id: string }>(employee,
  "select public.shift_submit($1,$2,470000,580000,gen_random_uuid())->'shift'->>'id' id", [point, day]))[0].id;
const read = async (id: string) => (await db.admin('select earned_minor,cash_minor,revision from public.work_shift where id=$1', [id]))[0];
const plan = async (args: unknown[]) => (await db.as<{ plan: Plan }>(owner, preview, args))[0].plan;

it('3.4 previews historical changes, preserves waiting and paid shift semantics and posts each correction once', async () => {
  await db.as(owner, update, [point, oldPolicy, dates.second, 0]);
  const pending = await submit(dates.first);
  const alreadyCalculated = await submit(dates.second);
  const original = await read(alreadyCalculated);
  expect(original).toMatchObject({ earned_minor: 189000 });
  await db.as(owner, update, [point, pointPolicy, dates.fourth, 1]);

  const edit = await plan([point, dates.first, null, null, dates.fourth, 2]);
  expect(edit).toMatchObject({ through: dates.third, rows: [
    { shift_id: pending, before_minor: null, after_minor: 261500 },
    { shift_id: alreadyCalculated, before_minor: 189000, after_minor: 261500 },
  ] });
  expect(await read(alreadyCalculated)).toEqual(original);

  await db.as(owner, 'select public.location_pay_policy_move_start($1,$2,$3,$4)', [point, dates.fourth, dates.first, 2]);
  expect(await read(pending)).toMatchObject({ earned_minor: 261500 });
  expect(await read(alreadyCalculated)).toEqual(original);
  const latest = await plan([point, dates.first, dates.third, null, null, null]);
  expect(latest.rows.map(row => row.shift_id)).toEqual([alreadyCalculated]);
  await db.expectError(employee, preview, 'not-found', [point, dates.first, dates.third, null, null, null]);
  await expect(plan([foreign, dates.first, dates.third, null, null, null])).rejects.toThrow();
  await db.expectError(owner, apply, 'version-conflict', [point, dates.first, dates.third, edit.version, [], 'Уточнили схему с начала периода', crypto.randomUUID()]);
  await db.expectError(owner, apply, 'validation', [point, dates.first, dates.third, latest.version, [pending], 'Проверили оплату', crypto.randomUUID()]);
  const args = [point, dates.first, dates.third, latest.version, [alreadyCalculated], 'Уточнили схему с начала периода', crypto.randomUUID()];
  expect(await db.as(owner, apply, args)).toEqual([{ result: { updated: 1 } }]);
  expect(await db.as(owner, apply, args)).toEqual([{ result: { updated: 1 } }]);
  expect(await read(alreadyCalculated)).toMatchObject({ earned_minor: 261500, cash_minor: 470000 });
  expect(await db.admin('select before_minor,after_minor,prior_payment,reason from app_private.shift_pay_correction where shift_id=$1', [alreadyCalculated]))
    .toEqual([{ before_minor: 189000, after_minor: 261500, prior_payment: true, reason: 'Уточнили схему с начала периода' }]);
  expect((await plan([point, dates.first, dates.third, null, null, null])).rows).toEqual([]);
  expect(await db.as(owner, `select x->'pay_statement' statement from jsonb_array_elements(public.staff_list($1,date_trunc('month',$2::date)::date)) s
    cross join lateral jsonb_array_elements(s->'shifts') x where x->>'id'=$3`, [partner, dates.second, alreadyCalculated])).toMatchObject([
    { statement: { effective_from: dates.first, rate_bp: 2300, bonus_minor: 20000, base_pay_minor: 100000,
      corrections: [{ before_minor: 189000, after_minor: 261500, prior_payment: true }] } },
  ]);
  await expect(db.as(null, preview, [point, dates.first, dates.third, null, null, null])).rejects.toThrow('permission denied');
  const sub = await db.userId(owner);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub, role: 'authenticated', session_id: crypto.randomUUID() })]);
    await tx.exec('set local role authenticated');
    await tx.query(preview, [point, dates.first, dates.third, null, null, null]);
  })).rejects.toThrow('unauthenticated');
});

it('3.4 applies automatic pay on confirmation of the displayed point turnover and resolved roster', async () => {
  const [{ revision }] = await db.admin<{ revision: number }>('select coalesce(max(revision),0)::int revision from app_private.location_pay_policy_version where location_id=$1', [point]);
  await db.as(owner, update, [point, pointPolicy, dates.fourth, revision]);
  const id = await submit(dates.fourth);
  const automatic = { ...pointPolicy, name: 'Авто', automatic: { currency: 'RUB', location_id: point, staffing: {} },
    tiers: [{ from_minor: 0, rate_bp: 2500, bonus_minor: 10000 }] };
  const proposed = await plan([point, dates.fourth, null, automatic, null, revision + 1]);
  expect(proposed.rows).toMatchObject([{ shift_id: id, before_minor: 261500, after_minor: 272500, staff_count: 1, basis_minor: 1050000 }]);
  await db.as(owner, update, [point, automatic, dates.fourth, revision + 1]);
  const fresh = await plan([point, dates.fourth, dates.fourth, null, null, null]);
  expect(await db.as(owner, apply, [point, dates.fourth, dates.fourth, fresh.version, [], 'Подтверждена касса и состав', crypto.randomUUID()]))
    .toEqual([{ result: { updated: 1 } }]);
  expect(await read(id)).toMatchObject({ earned_minor: 272500 });
  expect(await db.admin('select total_minor,staff_count from app_private.automatic_pay_basis where location_id=$1 and day=$2', [point, dates.fourth]))
    .toEqual([{ total_minor: 1050000, staff_count: 1 }]);
});
