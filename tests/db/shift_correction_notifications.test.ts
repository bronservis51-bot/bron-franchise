import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const OWNER = 'alpha.owner@demo.example.com';
const OTHER_OWNER = 'beta.owner@demo.example.com';
const NETWORK_MANAGER = 'fm@demo.example.com';
const manager = 'notice-manager@access.bron.local';
const secondManager = 'notice-second-manager@access.bron.local';
const LIST = 'select public.notifications_list() inbox';
const READ = 'select public.notifications_read($1)';
const EDIT = 'select public.shift_close_versioned($1,$2,$3,$4,$5,$6) receipt';
const RETURN = 'select public.shift_record_with_return($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) receipt';

type Point = { id: string; name: string; day: string; partner_id: string };
type Shift = { id: string; revision: number; closed_at: string | null };
type Inbox = { unread_count: number; items: { id: string; read_at: string | null }[] };
let db: TestDb;
let primary: Point;
let secondary: string;
let managerId: string;

async function createEmployee(login: string, name: string, locations: string[], isManager = false) {
  return (await db.as<{ id: string }>(OWNER, 'select public.staff_account_create($1,$2,$3,$4,$5,$6) id',
    [primary.partner_id, name, login, 'test-only-password', locations, isManager]))[0].id;
}

async function submit(email: string, location = primary.id, day = primary.day) {
  return (await db.as<{ receipt: { shift: Shift } }>(email, 'select public.shift_submit($1,$2,10000,20000,$3) receipt',
    [location, day, crypto.randomUUID()]))[0].receipt.shift;
}

function correction(shift: Shift, cash: number, card: number, comment: string | null = null) {
  return [shift.id, cash, card, shift.revision, crypto.randomUUID(), comment];
}

async function correct(email: string, args: unknown[]) {
  return (await db.as<{ receipt: { shift: Shift } }>(email, EDIT, args))[0].receipt.shift;
}

async function notifications(email: string) {
  return (await db.as<{ inbox: Inbox }>(email, LIST))[0].inbox;
}

// Each scenario posts its own primary till for today.
beforeEach(async () => {
  db = await createTestDb();
  [primary] = await db.admin<Point>(`select id, name, partner_id, app_private.local_today(id)::text as day
    from public.location where code = 'ALPHA-1'`);
  [{ id: secondary }] = await db.admin<{ id: string }>(`insert into public.location
    (partner_id, code, name, city, currency, timezone, status, opened_on)
    values ($1,'CORRECTION-NOTICES-2','Вторая точка','Москва','RUB','Europe/Moscow','active',$2::date-30) returning id`,
  [primary.partner_id, primary.day]);
  managerId = await createEmployee('notice-manager', 'Тестовый управляющий', [primary.id], true);
  await createEmployee('notice-second-manager', 'Управляющий второй точки', [secondary], true);
}, 180_000);

beforeEach(async () => {
  await db.admin('delete from app_private.shift_correction_notification');
});

afterEach(async () => db?.db.close());

it('notifies the franchisee and assigned point manager once for an archived split change with the same total', async () => {
  const worker = 'notice-worker@access.bron.local';
  const workerId = await createEmployee('notice-worker', 'Сотрудник двух точек', [primary.id, secondary]);
  const [{ day }] = await db.admin<{ day: string }>("select ($1::date - interval '2 months')::date::text as day", [primary.day]);
  const archived = await submit(worker, primary.id, day);
  const [first] = await db.admin<Shift>(`update work_shift set closed_at=day::timestamp at time zone 'UTC' where id=$1
    returning id,revision,to_jsonb(closed_at)#>>'{}' closed_at`, [archived.id]);
  const otherPoint = await submit(worker, secondary);
  expect(await notifications(OWNER)).toEqual({ unread_count: 0, items: [] });
  expect(await notifications(manager)).toEqual({ unread_count: 0, items: [] });

  const args = correction(first, 15000, 15000, 'Сверка с чеками');
  const saved = await correct(worker, args);
  expect(saved).toMatchObject({ id: first.id, revision: first.revision + 1, closed_at: first.closed_at });
  expect(await correct(worker, args)).toEqual(saved);
  await db.expectError(worker, EDIT, 'version-conflict', correction(first, 11000, 19000));
  await db.expectError(secondManager, EDIT, 'not-found', correction(saved, 11000, 19000));
  const commentOnly = await correct(worker, correction(saved, 15000, 15000, 'Изменён только комментарий'));

  const payload = {
    id: expect.stringMatching(/^[0-9a-f-]{36}$/), created_at: expect.any(String),
    employee_name: 'Сотрудник двух точек', actor_name: null, location_name: primary.name, shift_day: day, currency: 'RUB',
    before_minor: 30000, after_minor: 30000, before_cash_minor: 10000, before_card_minor: 20000,
    after_cash_minor: 15000, after_card_minor: 15000, read_at: null,
  };
  const ownerFirst = await notifications(OWNER);
  const managerFirst = await notifications(manager);
  expect(ownerFirst).toEqual({ unread_count: 1, items: [payload] });
  expect(managerFirst).toEqual({ unread_count: 1, items: [payload] });
  expect(ownerFirst.items[0].id).not.toBe(managerFirst.items[0].id);
  for (const recipient of [secondManager, worker, OTHER_OWNER, NETWORK_MANAGER]) {
    expect(await notifications(recipient)).toEqual({ unread_count: 0, items: [] });
  }

  await correct(worker, correction(otherPoint, 31000, 0));
  expect((await notifications(OWNER)).unread_count).toBe(2);
  expect((await notifications(secondManager)).unread_count).toBe(1);
  expect(await notifications(manager)).toEqual(managerFirst);

  await db.as(OWNER, 'select public.staff_access_set($1,$2,false,array[$3::uuid])', [primary.partner_id, workerId, secondary]);
  await db.expectError(worker, EDIT, 'forbidden', correction(commentOnly, 31000, 0));
  expect(await correct(worker, args)).toEqual(saved);
  expect((await notifications(OWNER)).unread_count).toBe(2);
});

it('notifies the owner about the manager’s old shift with no recorded close time and excludes return-only and supervisory writes', async () => {
  const [{ day }] = await db.admin<{ day: string }>("select ($1::date - interval '1 month')::date::text as day", [primary.day]);
  const archived = await submit(manager, primary.id, day);
  const [shift] = await db.admin<Shift>('update work_shift set closed_at=null where id=$1 returning id,revision,closed_at', [archived.id]);
  const returns = [10000, 20000, 1000, crypto.randomUUID(), null, null, null, shift.id, shift.revision, null];
  const [{ receipt }] = await db.as<{ receipt: { shift: Shift } }>(manager, RETURN, returns);
  expect(receipt.shift.closed_at).toBeNull();
  expect(await notifications(OWNER)).toEqual({ unread_count: 0, items: [] });

  const args = returns.with(0, 17000).with(3, crypto.randomUUID()).with(8, receipt.shift.revision);
  const [accepted] = await db.as<{ receipt: { shift: Shift } }>(manager, RETURN, args);
  expect(accepted.receipt.shift.closed_at).toBeNull();
  expect(await db.as(manager, RETURN, args)).toEqual([accepted]);
  expect(await db.admin("select diff->'first_closed_at' first_closed_at from audit_event where action='shift.correct' and entity_id=$1", [shift.id]))
    .toEqual([{ first_closed_at: null }, { first_closed_at: null }]);
  expect(await notifications(OWNER)).toMatchObject({ unread_count: 1, items: [
    { employee_name: 'Тестовый управляющий', location_name: primary.name, shift_day: day, before_minor: 30000, after_minor: 37000 },
  ] });
  expect(await notifications(manager)).toEqual({ unread_count: 0, items: [] });

  await db.as(OWNER, 'select public.staff_shift_correct($1,90000,0,$2,$3,$4)',
    [shift.id, accepted.receipt.shift.revision, 'Сверили с отчётом', crypto.randomUUID()]);
  expect((await notifications(OWNER)).unread_count).toBe(1);
});

it('notifies the owner and the other point manager when an authorized manager corrects an employee’s shift', async () => {
  const worker = 'notice-supervised@access.bron.local';
  const coworker = 'notice-peer-manager@access.bron.local';
  await createEmployee('notice-supervised', 'Сотрудник для сверки', [primary.id]);
  await createEmployee('notice-peer-manager', 'Второй управляющий точки', [primary.id], true);
  const shift = await submit(worker);
  const call = 'select public.staff_shift_correct($1,$2,$3,$4,$5,$6) receipt';
  const args = [shift.id, 30000, 11000, shift.revision, 'Сверка с отчётом', crypto.randomUUID()];
  await db.expectError(manager, call, 'forbidden', args);

  // Give the existing correction permission to the manager role in this fixture only.
  await db.admin("insert into public.role_permission(role,permission) values('franchisee_manager','revenue.enter')");
  try {
    const accepted = await db.as(manager, call, args);
    expect(await db.as(manager, call, args)).toEqual(accepted);
    const notice = {
      employee_name: 'Сотрудник для сверки', actor_name: 'Тестовый управляющий', location_name: primary.name,
      before_minor: 30000, after_minor: 41000, before_cash_minor: 10000, before_card_minor: 20000,
      after_cash_minor: 30000, after_card_minor: 11000,
    };
    expect(await notifications(OWNER)).toMatchObject({ unread_count: 1, items: [notice] });
    expect(await notifications(coworker)).toMatchObject({ unread_count: 1, items: [notice] });
    for (const recipient of [manager, secondManager, worker, OTHER_OWNER, NETWORK_MANAGER]) {
      expect(await notifications(recipient)).toEqual({ unread_count: 0, items: [] });
    }
  } finally {
    await db.admin("delete from public.role_permission where role='franchisee_manager' and permission='revenue.enter'");
  }
});

it('checks recipient identity, current assignment and session on reads and acknowledgements', async () => {
  const worker = 'notice-security@access.bron.local';
  const employeeId = await createEmployee('notice-security', 'Сотрудник для проверки прав', [primary.id]);
  const inactiveManagerId = await createEmployee('notice-inactive-manager', 'Приостановленный управляющий', [primary.id], true);
  await db.as(OWNER, 'select public.staff_set_active($1,false)', [inactiveManagerId]);
  const shift = await submit(worker);
  await db.as(OWNER, 'select public.staff_set_active($1,false)', [employeeId]);
  await db.expectError(worker, EDIT, 'forbidden', correction(shift, 25000, 20000));
  expect((await notifications(OWNER)).unread_count).toBe(0);
  await db.as(OWNER, 'select public.staff_set_active($1,true)', [employeeId]);
  await correct(worker, correction(shift, 25000, 20000));
  await db.as(OWNER, 'select public.staff_set_active($1,true)', [inactiveManagerId]);
  expect(await notifications('notice-inactive-manager@access.bron.local')).toEqual({ unread_count: 0, items: [] });
  const [ownerNotice] = (await notifications(OWNER)).items;
  const [managerNotice] = (await notifications(manager)).items;

  await db.as(manager, READ, [[ownerNotice.id]]);
  await db.as(OTHER_OWNER, READ, [[managerNotice.id, ownerNotice.id]]);
  expect((await notifications(OWNER)).unread_count).toBe(1);
  expect((await notifications(manager)).unread_count).toBe(1);
  await db.as(OWNER, READ, [[ownerNotice.id]]);
  const ownerRead = await notifications(OWNER);
  expect(ownerRead).toMatchObject({ unread_count: 0, items: [{ id: ownerNotice.id, read_at: expect.any(String) }] });
  await db.as(OWNER, READ, [[ownerNotice.id]]);
  expect(await notifications(OWNER)).toEqual(ownerRead);

  const sessionId = crypto.randomUUID();
  await db.admin('insert into auth.sessions(id,user_id) values($1,$2)', [sessionId, managerId]);
  const previousSession = (sql: string, params: unknown[] = []) => db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({
      sub: managerId, role: 'authenticated', session_id: sessionId,
    })]);
    await tx.exec('set local role authenticated');
    return tx.query(sql, params);
  });
  await previousSession(LIST);
  await db.as(OWNER, 'select public.staff_access_set($1,$2,true,array[$3::uuid])', [primary.partner_id, managerId, secondary]);
  await expect(previousSession(LIST)).rejects.toThrow('unauthenticated');
  await expect(previousSession(READ, [[managerNotice.id]])).rejects.toThrow('unauthenticated');
  expect(await notifications(manager)).toEqual({ unread_count: 0, items: [] });
  await db.as(manager, READ, [[managerNotice.id]]);
  expect(await db.admin('select read_at from app_private.shift_correction_notification where id=$1', [managerNotice.id]))
    .toEqual([{ read_at: null }]);

  await expect(db.as(null, LIST)).rejects.toThrow(/permission denied/);
  await expect(db.as(null, READ, [[ownerNotice.id]])).rejects.toThrow(/permission denied/);
  await expect(db.as(OWNER, 'select * from app_private.shift_correction_notification')).rejects.toThrow(/permission denied/);
  expect(await db.as(OWNER, "select diff from public.audit_event where action='shift.correct'")).toEqual([]);
});

it('allows a previously open shift to close after point reassignment without notifying about a correction', async () => {
  const worker = 'notice-legacy@access.bron.local';
  const employeeId = await createEmployee('notice-legacy', 'Сотрудник с открытой сменой', [primary.id, secondary]);
  const [{ shift }] = await db.as<{ shift: Shift }>(worker, 'select to_jsonb(public.shift_open($1)) shift', [primary.id]);
  await db.as(OWNER, 'select public.staff_access_set($1,$2,false,array[$3::uuid])', [primary.partner_id, employeeId, secondary]);
  const closed = await correct(worker, correction(shift, 1000, 0));
  expect(closed).toMatchObject({ id: shift.id, revision: shift.revision + 1, closed_at: expect.any(String) });
  await db.expectError(worker, EDIT, 'forbidden', correction(closed, 1500, 0));
  expect(await notifications(OWNER)).toEqual({ unread_count: 0, items: [] });
});
