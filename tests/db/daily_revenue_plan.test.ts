import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const MANAGER = 'fm@demo.example.com';
const OWNER = 'alpha.owner@demo.example.com';
const OTHER_OWNER = 'beta.owner@demo.example.com';
const STAFF = 'plan-worker@access.bron.local';
const MONTH = '2026-12-01';
const SAVE = 'select public.revenue_daily_plans_save($1,$2)';
const REPORT = 'select public.revenue_daily_plans($1,$2) report';
const STAFF_REPORT = 'select public.staff_daily_plan() report';
const SUGGEST = 'select public.revenue_plan_suggestions($1,$2) suggestions';

type PlanDay = { day: string; working: boolean; target_minor: string | null; fact_minor: string | null; confirmed: boolean };
type PlanReport = { plan_minor: string | null; forecast_minor: string | null; fact_minor: string; confirmed_days: number;
  missing_days: number; work_weekdays: number[]; planned_days_off: string[]; days: PlanDay[] };
type Suggestion = { location_id: string; current_plan_minor: string | null; proposed_minor: string | null };

let db: TestDb;
let weighted: string;
let pilot: string;
let partner: string;

async function save(plans: unknown[], month = MONTH) {
  await db.as(MANAGER, SAVE, [month, JSON.stringify(plans)]);
}

async function getPlan(location: string, month = MONTH) {
  const [{ report }] = await db.as<{ report: PlanReport[] }>(OWNER, REPORT, [[location], month]);
  expect(report).toHaveLength(1);
  return report[0];
}

async function staffPlans() {
  return (await db.as<{ report: unknown[] }>(STAFF, STAFF_REPORT))[0].report;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.admin(`create or replace function app_private.local_today(p_location uuid) returns date
    language sql stable security definer set search_path = public, pg_temp as $$ select '2026-12-10'::date $$`);
  const rows = await db.admin<{ id: string; partner_id: string; code: string }>(`insert into public.location
    (partner_id, code, name, city, currency, timezone, status, opened_on)
    select p.id, 'PLAN-' || fixture.code, fixture.code, 'Москва', p.currency, 'Europe/Moscow', 'active', '2026-01-01'::date
    from public.partner p cross join (values ('WEIGHTED'), ('PILOT')) fixture(code) where p.code = 'ALPHA'
    returning id, partner_id, code`);
  ({ id: weighted, partner_id: partner } = rows.find(row => row.code === 'PLAN-WEIGHTED')!);
  ({ id: pilot } = rows.find(row => row.code === 'PLAN-PILOT')!);
}, 180_000);

afterAll(async () => db?.db.close());

it('4.4.3 keeps prior amounts but omits daily allocations and incomplete history', async () => {
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    select $1, $2, 'RUB', day, case when extract(isodow from day) = 6 then 20000 else 10000 end
    from generate_series('2026-11-01'::date, '2026-11-30'::date, '1 day') day`, [weighted, partner]);
  // An incomplete month with an outlier is ignored.
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-10-01',900000)`, [weighted, partner]);
  const [{ suggestions }] = await db.as<{ suggestions: Suggestion[] }>(MANAGER, SUGGEST, [MONTH, 1000]);
  expect(suggestions.find(s => s.location_id === weighted)?.proposed_minor).toBeNull();
  expect(suggestions.find(s => s.location_id === pilot)?.proposed_minor).toBeNull();

  await save([{ location_id: weighted, amount_minor: '30001', work_weekdays: [6, 5, 4, 3, 2, 1, 1],
    planned_days_off: ['2026-12-25'] }], '2026-12-20');
  const report = await getPlan(weighted);
  expect(report).toMatchObject({ work_weekdays: [1, 2, 3, 4, 5, 6], planned_days_off: ['2026-12-25'], plan_minor: '30001' });
  expect(report.days.filter(day => day.working)).toHaveLength(31);
  expect(report.days.every(day => day.target_minor === null)).toBe(true);
  await db.admin("update public.daily_revenue set cash_minor=1 where location_id=$1 and day='2026-11-07'", [weighted]);
  expect((await getPlan(weighted)).days).toEqual(report.days);
  await save([{ location_id: weighted, amount_minor: '30001', staff_visible: true }]);
  expect((await getPlan(weighted)).days).toEqual(report.days);
  const january = '2027-01-01';
  const maximum = '9223372036854775807';
  await save([{ location_id: weighted, amount_minor: maximum }], january);
  const future = await getPlan(weighted, january);
  expect(future).toMatchObject({ work_weekdays: [1, 2, 3, 4, 5, 6], plan_minor: maximum, planned_days_off: [], forecast_minor: null });
  expect(future.days.every(day => day.target_minor === null)).toBe(true);
  await save([{ location_id: weighted, amount_minor: '0' }], january);
  expect((await getPlan(weighted, january)).plan_minor).toBeNull();
});

it('uses closed days only, counts reported zero and refreshes the projection after an older shift is corrected', async () => {
  const [{ id: staffId }] = await db.as<{ id: string }>(OWNER, 'select public.staff_account_create($1,$2,$3,$4,$5,false) id',
    [partner, 'Сотрудник пилота', 'plan-worker', 'test-only-password', [pilot]]);
  await save([{ location_id: pilot, amount_minor: '31000' }, { location_id: weighted, amount_minor: '30001', staff_visible: true }]);
  // A bulk save and a stale client sending the old pilot flag must have the same scope.
  const expected = [{ location_id: pilot, location_name: 'PILOT', currency: 'RUB', day: '2026-12-10',
    working: true, target_minor: null, fact_minor: null, forecast_minor: null }];
  expect(await staffPlans()).toEqual(expected);
  await save([{ location_id: pilot, amount_minor: '0' }]);
  expect(await staffPlans()).toEqual([]);
  await save([{ location_id: pilot, amount_minor: '31000', staff_visible: false }]);
  expect(await staffPlans()).toEqual(expected);
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-12-01',1000), ($1,$2,'RUB','2026-12-02',0), ($1,$2,'RUB','2026-12-10',8000)`, [pilot, partner]);
  const before = await getPlan(pilot);
  expect(before).toMatchObject({ confirmed_days: 2, missing_days: 7, forecast_minor: null });
  expect(before.days.slice(0, 3)).toMatchObject([
    { target_minor: null, fact_minor: '1000', confirmed: true },
    { target_minor: null, fact_minor: '0', confirmed: true },
    { target_minor: null, fact_minor: null, confirmed: false },
  ]);

  await db.admin(`insert into public.work_shift(location_id, partner_id, employee_id, day)
    values ($1,$2,$3,'2026-12-04')`, [pilot, partner, staffId]);
  await db.admin(`insert into public.daily_revenue(location_id, partner_id, currency, day, cash_minor)
    values ($1,$2,'RUB','2026-12-04',90000)`, [pilot, partner]);
  const unfinished = await getPlan(pilot);
  expect(unfinished).toMatchObject({ confirmed_days: 2, missing_days: 7, forecast_minor: null });
  expect(unfinished.days[3]).toMatchObject({ fact_minor: '90000', confirmed: false });
  await db.admin("delete from public.work_shift where employee_id=$1 and day='2026-12-04'", [staffId]);
  await db.admin("delete from public.daily_revenue where location_id=$1 and day='2026-12-04'", [pilot]);

  const [{ receipt }] = await db.as<{ receipt: { shift: { id: string; revision: number } } }>(STAFF,
    "select public.shift_submit($1,'2026-12-03',2000,0,$2) receipt", [pilot, crypto.randomUUID()]);
  expect(await getPlan(pilot)).toMatchObject({ confirmed_days: 3, missing_days: 6, forecast_minor: '31000', fact_minor: '11000' });
  await db.as(STAFF, 'select public.shift_close_versioned($1,5000,0,$2,$3,null)',
    [receipt.shift.id, receipt.shift.revision, crypto.randomUUID()]);
  expect(await getPlan(pilot)).toMatchObject({ confirmed_days: 3, forecast_minor: '62000', fact_minor: '14000' });
  expect(await staffPlans()).toEqual([{ location_id: pilot, location_name: 'PILOT', currency: 'RUB', day: '2026-12-10',
    working: true, target_minor: null, fact_minor: '8000', forecast_minor: '62000' }]);

  await db.expectError(OTHER_OWNER, REPORT, 'not-found', [[pilot], MONTH]);
  await db.expectError(STAFF, REPORT, 'forbidden', [[pilot], MONTH]);
  await db.expectError(STAFF, SAVE, 'forbidden', [MONTH, JSON.stringify([{ location_id: pilot, amount_minor: '31000' }])]);
  await expect(db.as(null, STAFF_REPORT)).rejects.toThrow('permission denied');
  await expect(db.as(STAFF, 'select app_private.plan_month_report(null::public.location, $1)', [MONTH]))
    .rejects.toThrow('permission denied');
  const user = await db.userId(STAFF);
  await expect(db.db.transaction(async tx => {
    const claims = { sub: user, role: 'authenticated', session_id: crypto.randomUUID() };
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    await tx.exec('set local role authenticated');
    await tx.query(STAFF_REPORT);
  })).rejects.toThrow('unauthenticated');
  await db.as(OWNER, 'select public.staff_set_active($1,false)', [staffId]);
  await db.expectError(STAFF, STAFF_REPORT, 'forbidden');
});

it('leaves every point unchanged if any row in a save fails', async () => {
  const [first, second] = [weighted, pilot].sort();
  const before = await getPlan(first);
  await db.expectError(MANAGER, SAVE, 'validation', [MONTH, JSON.stringify([
    { location_id: first, amount_minor: '12345' },
    { location_id: second, amount_minor: '12345', planned_days_off: ['2027-02-01'] },
  ])]);
  expect(await getPlan(first)).toEqual(before);
  await db.expectError(MANAGER, SAVE, 'validation', [MONTH, JSON.stringify([
    { location_id: weighted, amount_minor: '12345', work_weekdays: [] },
  ])]);
});

const BOARD = 'select public.revenue_monthly_board($1,$2) board';
const BATCH = 'select public.revenue_monthly_save($1,$2,$3,$4,$5)';
type Row = Suggestion & { reason: string | null; version: string | null; history: (string|null)[]; review: boolean };
async function board(bp: number|null = null, month = MONTH) {
  return (await db.as<{board: {growth_bp:number; rows:Row[]}}>(MANAGER, BOARD, [month,bp]))[0].board;
}
function batch(rows: object[], growth = 300, previous = 300) {
  return [MONTH,JSON.stringify(rows),growth,previous,crypto.randomUUID()];
}

it('4.4.3 rounds once and never decreases a goal when sales rise, including at the former 10% boundary', async () => {
  const values = await db.admin<{v:string}>(`select app_private.month_goal(a*100000,b*100000,c*100000,300)::text v
    from (values (300,300,300),(300,300,330),(300,300,331),(280,290,450),(290,450,450),(450,450,450)) t(a,b,c)`);
  expect(values.map(x => Number(x.v))).toEqual([309,309,309,330,414,464].map(n => n*100000));
  const [{n}] = await db.admin<{n:number}>(`select count(*)::int n from (
    select g, lag(g) over(order by x) prev from generate_series(1,1000) x
      cross join lateral (select app_private.month_goal(28000000,29000000,x*100000,300) g) f
  ) t where g<prev`);
  expect(n).toBe(0);
});

it('4.4.3 previews without writing, saves selected plans and policy atomically and detects retries, stale rows and stale policy', async () => {
  await db.admin(`insert into public.location(partner_id,code,name,city,currency,timezone,status,opened_on)
    values ($1,'PLAN-THREE','Три месяца','Москва','RUB','Europe/Moscow','active','2026-01-01')`,[partner]);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,currency,day,cash_minor)
    select id,partner_id,currency,d,case when extract(day from d)=1 then 30000000 else 0 end
    from public.location, generate_series('2026-09-01'::date,'2026-11-30'::date,'1 day') d where code='PLAN-THREE'`);
  const initial = await board();
  expect(initial.growth_bp).toBe(300);
  const target=initial.rows.find(r=>r.proposed_minor==='30900000')!;
  expect(target.history).toEqual(['30000000','30000000','30000000']);
  const lookup = (b: typeof initial) => b.rows.find(s=>s.location_id===target.location_id)!;
  expect(lookup(await board(500)).proposed_minor).toBe('31500000');
  expect(lookup(await board(null,'2027-01-01'))).toMatchObject({preliminary:true,last_month:'2026-11-01'});
  const selected={location_id:target.location_id,currency:'RUB',version:null,amount_minor:'31500000',automatic:true};
  const second={location_id:weighted,currency:'RUB',version:initial.rows.find(x=>x.location_id===weighted)!.version,amount_minor:'1234500'};
  const args=batch([selected,second],500);
  await db.expectError(OWNER,BATCH,'forbidden',args);
  await db.expectError(OWNER,BOARD,'forbidden',[MONTH,null]);
  await expect(db.as(null,BOARD,[MONTH,null])).rejects.toThrow('permission denied');
  await db.expectError(MANAGER,BATCH,'validation',batch([selected,selected]));
  await db.expectError(MANAGER,BATCH,'validation',batch([],5001));
  await db.expectError(MANAGER,BATCH,'version-conflict',batch([selected]));
  expect(lookup(await board()).current_plan_minor).toBeNull();
  await db.as(MANAGER,BATCH,args);
  await db.as(MANAGER,BATCH,args);
  expect((await board()).growth_bp).toBe(500);
  expect(lookup(await board()).current_plan_minor).toBe('31500000');
  expect((await getPlan(weighted)).plan_minor).toBe('1234500');
  await db.expectError(MANAGER,BATCH,'idempotency-conflict',[...args.slice(0,2),450,300,args[4]]);
  await db.expectError(MANAGER,BATCH,'version-conflict',batch([],400));
  await db.expectError(MANAGER,BATCH,'version-conflict',batch([second],400,500));
  expect((await board()).growth_bp).toBe(500);
  await db.as(MANAGER,BATCH,batch([],300,500));
  expect(lookup(await board()).current_plan_minor).toBe('31500000');
  await db.admin("update public.daily_revenue set cash_minor=15000000 where location_id=$1 and day='2026-11-01'",[target.location_id]);
  expect(lookup(await board())).toMatchObject({reason:'drop',current_plan_minor:'31500000'});
  await db.admin("delete from public.daily_revenue where location_id=$1 and day='2026-09-05'",[target.location_id]);
  expect(lookup(await board())).toMatchObject({reason:'incomplete',proposed_minor:null});
});

it('4.4.4 reviews the initial 15 calendar days across a month boundary only once, including keeping the original sum',async()=>{
  const [{id}]=await db.admin<{id:string}>(`insert into public.location(partner_id,code,name,city,currency,timezone,status,opened_on)
    values ($1,'PLAN-NEW','Новая точка','Москва','RUB','Europe/Moscow','active','2026-11-24') returning id`,[partner]);
  const find = (b:Awaited<ReturnType<typeof board>>) => b.rows.find(r=>r.location_id===id)!;
  expect(find(await board())).toMatchObject({reason:'missing_opening',proposed_minor:'15000000'});
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,currency,day,cash_minor)
    select $1,$2,'RUB',d,1000000 from generate_series('2026-11-24'::date,'2026-12-08'::date,'1 day') d`,[id,partner]);
  expect(find(await board())).toMatchObject({review:true,proposed_minor:'31000000'});
  await db.as(MANAGER,BATCH,batch([{location_id:id,currency:'RUB',version:null,amount_minor:'15000000',review:true}]));
  expect(find(await board())).toMatchObject({review:false,reason:null,current_plan_minor:'15000000'});
  expect(find(await board(null,'2027-01-01')).review).toBe(false);
});
