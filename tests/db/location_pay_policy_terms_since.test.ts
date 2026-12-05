import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const update = 'select public.location_pay_policy_update($1,$2,$3,$4)';
const fixed = { name: 'Фикс и процент', mode: 'legacy', fee_minor: 50000, rate_bp: 500,
  rate_tiers: [{ from_minor: 0, rate_bp: 500 }, { from_minor: 20000, rate_bp: 1250 }] };
type Dates = { older: string; first: string; split: string; resumed: string; today: string; future: string };
type Point = { location_id: string; terms_since?: string | null; effective_from: string | null; revision: number;
  policy: unknown; scheme_id: string | null; scheme_version: number | null; scheduled: unknown[] };
let db: TestDb, partner: string;

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
});

afterAll(() => db?.db.close());

async function setup(code: string) {
  const [{ id }] = await db.admin<{ id: string }>(`insert into public.location(code,name,city,partner_id,currency,opened_on,timezone)
    values($1,'Точка для проверки','Город',$2,'RUB','2020-01-01','Pacific/Kiritimati') returning id`, [code, partner]);
  const [dates] = await db.admin<Dates>(`select (d-17)::text older,(d-16)::text first,(d-10)::text split,
    (d-5)::text resumed,d::text today,(d+4)::text future from app_private.local_today($1) d`, [id]);
  return { id, ...dates };
}

async function read(id: string) {
  const [{ data }] = await db.as<{ data: Point[] }>(owner, 'select public.location_pay_policy_list($1) data', [partner]);
  return data.find(point => point.location_id === id);
}

it('3.4 shows the first date of unchanged terms and keeps the raw effective date, schedule, and revision', async () => {
  const { id, older, first, today, future } = await setup('qa-terms-since-identical');
  const original = { ...fixed, name: 'Шаблон из справочника' };
  const [{ id: scheme }] = await db.as<{ id: string }>(owner, 'select public.pay_scheme_save($1,null,0,$2,true) id', [partner, original]);
  await db.as(owner, update, [id, { ...fixed, fee_minor: 20000 }, older, 0]);
  await db.as(owner, 'select public.location_pay_policy_set($1,$2,1,$3,1)', [id, scheme, first]);
  await db.as(owner, update, [id, fixed, today, 2]);
  await db.as(owner, update, [id, fixed, future, 3]);
  const history = () => db.admin('select to_jsonb(v) row from app_private.location_pay_policy_version v where location_id=$1 order by effective_from', [id]);
  const before = await history();

  expect(await read(id)).toMatchObject({ terms_since: first, effective_from: today, revision: 4, policy: fixed,
    scheme_id: null, scheme_version: null, scheduled: [{ effective_from: future, policy: fixed }] });
  expect(await history()).toEqual(before);
});

it('3.4 starts the displayed period again after different terms or a disabled assignment', async () => {
  const changed = await setup('qa-terms-since-changed');
  await db.as(owner, update, [changed.id, fixed, changed.first, 0]);
  const rate_tiers = [{ from_minor: 0, rate_bp: 500 }, { from_minor: 30000, rate_bp: 1250 }];
  await db.as(owner, update, [changed.id, { ...fixed, rate_tiers }, changed.split, 1]);
  await db.as(owner, update, [changed.id, fixed, changed.resumed, 2]);
  await db.as(owner, update, [changed.id, fixed, changed.today, 3]);
  expect(await read(changed.id)).toMatchObject({ terms_since: changed.resumed, effective_from: changed.today });

  const disabled = await setup('qa-terms-since-disabled');
  await db.as(owner, update, [disabled.id, fixed, disabled.first, 0]);
  await db.admin('insert into app_private.location_pay_policy_version(location_id,effective_from,revision) values($1,$2,2)', [disabled.id, disabled.split]);
  expect(await read(disabled.id)).toMatchObject({ terms_since: null, effective_from: disabled.split, policy: null });
  await db.as(owner, update, [disabled.id, fixed, disabled.resumed, 2]);
  await db.as(owner, update, [disabled.id, fixed, disabled.today, 3]);
  expect(await read(disabled.id)).toMatchObject({ terms_since: disabled.resumed, effective_from: disabled.today });

  const empty = await setup('qa-terms-since-empty');
  expect(await read(empty.id)).toMatchObject({ terms_since: null, effective_from: null, policy: null });
});

it('3.4 ignores automatic policy names and proposal source while comparing staffing thresholds', async () => {
  const { id, first, split, today } = await setup('qa-terms-since-automatic');
  type Tier = { from_minor: number; rate_bp: number; bonus_minor: number };
  const [{ quote }] = await db.as<{ quote: { policy: { name: string; floor_minor: number; tiers: Tier[];
    automatic: { location_id: string; currency: string; staffing: {2: Tier[]}; source: string } } } }>(owner,
    'select public.automatic_pay_preview($1) quote', [id]);
  const { policy } = quote;
  await db.as(owner, update, [id, { ...policy, automatic: { ...policy.automatic, source: 'starter' } }, first, 0]);
  const renamed = { ...policy, name: 'Порог из истории', automatic: { ...policy.automatic, source: 'history' } };
  await db.as(owner, update, [id, renamed, today, 1]);
  expect(await read(id)).toMatchObject({ terms_since: first, effective_from: today, policy: renamed });

  const staffing = { ...policy.automatic.staffing };
  staffing[2] = staffing[2].map((tier, index) => index === 0 ? { ...tier, bonus_minor: 500 } : tier);
  await db.as(owner, update, [id, { ...policy, automatic: { ...policy.automatic, staffing } }, split, 2]);
  expect(await read(id)).toMatchObject({ terms_since: today, effective_from: today, policy: renamed });
});
