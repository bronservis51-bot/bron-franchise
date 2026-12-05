import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const update = 'select public.location_pay_policy_update($1,$2,$3,$4)';
const move = 'select public.location_pay_policy_move_start($1,$2,$3,$4)';
const policy = { name: 'Текущая оплата точки', mode: 'legacy', fee_minor: 50000, rate_bp: 500 };
const replaced = { name: 'Оплата между датами', mode: 'legacy', fee_minor: 15000, rate_bp: 250 };
const future = { ...policy, fee_minor: 80000 };
type Dates = { before: string; target: string; intervening: string; paused: string; unreported: string; source: string; scheduled: string; later: string };
type Slot = { effective_from: string; revision: number; scheme_id: string | null; scheme_version: number | null; policy: unknown };
let db: TestDb, partner: string, point: string, foreign: string, dates: Dates;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: point }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-move-start','Начало оплаты','Город',$1,'RUB','2020-01-01','Pacific/Kiritimati') returning id`, [partner]);
  [{ id: foreign }] = await db.admin<{ id: string }>('select id from public.location where partner_id<>$1 limit 1', [partner]);
  [dates] = await db.admin<Dates>(`select (d-7)::text as before,(d-5)::text as target,(d-4)::text as intervening,(d-3)::text as paused,
    (d-2)::text as unreported,(d-1)::text as source,(d+1)::text as scheduled,(d+2)::text as later from app_private.local_today($1) d`, [point]);
});

afterAll(() => db?.db.close());

const timeline = () => db.admin<Slot>(`select effective_from::text,revision,scheme_id,scheme_version,policy
  from app_private.location_pay_policy_version where location_id=$1 order by effective_from`, [point]);

it('3.4 moves the active policy earlier and prices only awaiting shifts in the expanded interval', async () => {
  const login = 'move-pay-worker';
  await db.as(owner, `select public.staff_account_create($1,'Продавец',$2,
    'test-password',array[$3::uuid],false)`, [partner, login, point]);
  const submit = async (day: string) => (await db.as<{ id: string }>(login + '@access.bron.local',
    "select public.shift_submit($1,$2,10000,10000,gen_random_uuid())->'shift'->>'id' id", [point, day]))[0].id;
  const read = async (id: string) => (await db.admin('select earned_minor,pay_policy,revision from public.work_shift where id=$1', [id]))[0];

  await db.admin('insert into app_private.location_pay_policy_version(location_id,effective_from,revision) values($1,$2,1)', [point, dates.before]);
  const outside = await submit(dates.before);
  const waiting = await submit(dates.target);
  await db.as(owner, update, [point, replaced, dates.intervening, 1]);
  const paid = await submit(dates.intervening);
  const paidSnapshot = await read(paid);
  expect(paidSnapshot).toMatchObject({ earned_minor: 15500 });
  await db.admin('insert into app_private.location_pay_policy_version(location_id,effective_from,revision) values($1,$2,3)', [point, dates.paused]);
  const paused = await submit(dates.paused);

  const [{ id: scheme }] = await db.as<{ id: string }>(owner, 'select public.pay_scheme_save($1,null,0,$2,true) id', [partner, policy]);
  await db.as(owner, 'select public.location_pay_policy_set($1,$2,1,$3,3)', [point, scheme, dates.source]);
  const saved = await submit(dates.source);
  const savedSnapshot = await read(saved);
  await db.as(owner, update, [point, policy, dates.scheduled, 4]);
  await db.as(owner, update, [point, future, dates.later, 5]);
  const original = await timeline();
  const source = original.find(slot => slot.effective_from === dates.source)!;
  const preserved = original.filter(slot => slot.effective_from < dates.target || slot.effective_from > dates.source);

  await db.as(owner, move, [point, dates.source, dates.target, 6]);
  expect(await timeline()).toEqual([preserved[0], { ...source, effective_from: dates.target, revision: 7 }, ...preserved.slice(1)]);
  for (const id of [waiting, paused]) {
    expect(await read(id)).toMatchObject({ earned_minor: 51000, pay_policy: { ...policy,
      point_pay: { location_id: point, effective_from: dates.target, scheme_id: scheme, scheme_version: 1 } } });
  }
  expect(await read(outside)).toMatchObject({ earned_minor: null, pay_policy: { point_pay_error: 'missing_scheme' } });
  expect(await read(paid)).toEqual(paidSnapshot);
  expect(await read(saved)).toEqual(savedSnapshot);
  expect(await read(await submit(dates.unreported))).toMatchObject({ earned_minor: 51000, pay_policy: { ...policy,
    point_pay: { location_id: point, effective_from: dates.target, scheme_id: scheme, scheme_version: 1 } } });
  expect(await db.admin(`select diff from public.audit_event where entity_id=$1 and action='staff.location_pay_policy_move_start'`, [point]))
    .toMatchObject([{ diff: { from: dates.source, effective_from: dates.target, revision: 7, attached_shifts: 2,
      before: original.filter(slot => slot.effective_from >= dates.target && slot.effective_from <= dates.source) } }]);

  await db.expectError(owner, move, 'version-conflict', [point, dates.source, dates.target, 6]);
  await db.expectError(owner, move, 'version-conflict', [point, dates.scheduled, dates.source, 7]);
  expect(await timeline()).toHaveLength(4);
});

it('3.4 consolidates the identical earlier slot and the intervening slot without losing the audit history', async () => {
  const [{ id: other }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values ('qa-pay-move-duplicate','Перенос повторной схемы','Город',$1,'RUB','2020-01-01','Pacific/Kiritimati') returning id`, [partner]);
  await db.as(owner, update, [other, policy, dates.target, 0]);
  await db.as(owner, update, [other, replaced, dates.intervening, 1]);
  await db.as(owner, update, [other, policy, dates.source, 2]);
  const read = () => db.admin<Slot>(`select effective_from::text,revision,scheme_id,scheme_version,policy
    from app_private.location_pay_policy_version where location_id=$1 order by effective_from`, [other]);
  const original = await read();

  await db.as(owner, move, [other, dates.source, dates.target, 3]);
  expect(await read()).toEqual([{ effective_from: dates.target, revision: 4, scheme_id: null, scheme_version: null, policy }]);
  expect(await db.admin(`select diff from public.audit_event where entity_id=$1 and action='staff.location_pay_policy_move_start'`, [other]))
    .toMatchObject([{ diff: { before: original, attached_shifts: 0 } }]);
});

it('3.4 rejects unauthorized actors and invalid start dates without changing the schedule', async () => {
  const before = await timeline();
  await db.expectError(owner, move, 'forbidden', [foreign, dates.source, dates.target, 0]);
  await db.expectError('beta.owner@demo.example.com', move, 'forbidden', [point, dates.source, dates.target, 0]);
  await expect(db.as(null, move, [point, dates.source, dates.target, 0])).rejects.toThrow('permission denied');
  await db.expectError(owner, move, 'validation', [point, dates.source, 'infinity', 7]);
  await db.expectError(owner, move, 'validation', [point, dates.target, dates.source, 7]);
  expect(await timeline()).toEqual(before);
});
