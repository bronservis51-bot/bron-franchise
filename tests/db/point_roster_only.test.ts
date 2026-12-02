import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const save = 'select public.staff_roster_save_phone($1,$2,$3,$4,$5,$6,$7) as id';
const settings = { employee_kind: 'employee', learning_enabled: true };
let db: TestDb, partner: string, locations: string[];

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  locations = (await db.admin<{ id: string }>(
    "select id from public.location where partner_id=$1 and status='active' order by id", [partner])).map(row => row.id);
}, 180_000);
afterAll(async () => db?.db.close());

it('creates and edits a multi-point profile without creating or changing any personal pay version', async () => {
  const [{ id }] = await db.as<{ id: string }>(owner, save,
    [null, partner, 'Сотрудник без ставки', '79990011201', 'test-only-password', locations, settings]);
  expect(await db.admin('select 1 from app_private.employee_pay_version where employee_id=$1', [id])).toEqual([]);
  await db.as(owner, save, [id, partner, 'Стажёр двух точек', '', '', locations,
    { ...settings, employee_kind: 'trainee' }]);
  expect(await db.admin('select 1 from app_private.employee_pay_version where employee_id=$1', [id])).toEqual([]);
  const [{ roster }] = await db.as<{ roster: Record<string, unknown>[] }>(owner,
    'select public.staff_list($1,current_date) roster', [partner]);
  const staff = roster.find(row => row.user_id === id);
  expect(staff).toMatchObject({ full_name: 'Стажёр двух точек', employee_kind: 'trainee', learning_enabled: true });
  expect(staff?.location_ids).toEqual(expect.arrayContaining(locations));
  expect(staff).not.toHaveProperty('pay_policy');
  expect(staff).not.toHaveProperty('custom_pay');
  expect(staff).not.toHaveProperty('internship_floor_minor');
});

it('rejects employee pay through the roster command and retires the old write endpoints', async () => {
  await db.expectError(owner, save, 'validation', [null, partner, 'Чужая настройка', '79990011202', 'test-only-password',
    locations, { ...settings, internship_floor_minor: 10000 }]);

  const funcs = [
    'public.staff_pay_save(uuid,uuid,integer,bigint,boolean,jsonb,date,integer,bigint)',
    'public.staff_profile_save_phone(uuid,uuid,text,text,text,uuid[],integer,bigint,boolean,jsonb)',
    'public.staff_profile_save_scheme(uuid,uuid,text,text,text,uuid[],uuid,integer,jsonb)',
    'public.staff_onboarding_set(uuid,jsonb)',
    'public.staff_create_terms(uuid,text,text,text,uuid[],integer,bigint,boolean)',
    'public.pay_scheme_apply(uuid,uuid,integer,uuid,date,integer,bigint)',
  ];
  const rows = await db.admin<{ exposed: boolean; registered: boolean }>(
    `select has_function_privilege('authenticated',signature,'execute') exposed,
        exists(select 1 from app_private.client_command where fn=signature::regprocedure) registered
      from unnest($1::text[]) signature`, [funcs]);
  expect(rows).toEqual(funcs.map(() => ({ exposed: false, registered: false })));
});
