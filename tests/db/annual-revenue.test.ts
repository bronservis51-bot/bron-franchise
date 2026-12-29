import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

let db:TestDb;
const manager='fm@demo.example.com', owner='alpha.owner@demo.example.com';
const report='select public.revenue_annual_goal(2027) as rows';
const save='select public.revenue_company_save($1,$2,$3,$4,$5)';
const args=['RUB','2027-01-15','10001',0,crypto.randomUUID()];
beforeAll(async()=>{
  db=await createTestDb();
  await db.admin(`create or replace function app_private.goal_today() returns date language sql stable as $$
    select date '2027-02-14' $$`);
  await db.admin(`create or replace function app_private.local_today(p_location uuid) returns date language sql stable as $$
    select date '2027-02-14' $$`);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,currency,day,cash_minor)
    select l.id,l.partner_id,l.currency,d.day,d.amount from
      (select * from public.location where currency='RUB' limit 2) l
      cross join (values('2027-01-15'::date,7501),('2027-01-16',3000),('2027-02-02',0)) d(day,amount)`);
},180000);
afterAll(async()=>db?.db.close());

it('4.6 — manager only, including direct calls and revoked sessions',async()=>{
  for(const [sql,params] of [[report,[]],[save,args]] as const) {
    await db.expectError(owner,sql,'forbidden',[...params]);
    await expect(db.as(null,sql,[...params])).rejects.toThrow(/permission denied/);
    const claims=JSON.stringify({sub:await db.userId(manager),role:'authenticated',session_id:crypto.randomUUID()});
    await expect(db.db.transaction(async tx=>{
      await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
      await tx.exec('set local role authenticated');
      await tx.query(sql,[...params]);
    })).rejects.toThrow('unauthenticated');
  }
  await expect(db.as(manager,'select * from app_private.company_revenue_report')).rejects.toThrow(/permission denied/);
});

it('4.6 — limits years, dates, currency and amounts',async()=>{
  for(const year of [2026,2028]) await db.expectError(manager,'select revenue_annual_goal($1)','validation',[year]);
  for(const [code,day,amount] of [['RUB','2026-12-31',1],['RUB','2027-02-15',1],['XXX','2027-01-01',1],['RUB','2027-01-02',-1]])
    await db.expectError(manager,save,'validation',[code,day,amount,0,crypto.randomUUID()]);
});

it('4.6 — same cutoff, monthly replacement, replay, explicit zero, separate currencies and missing reports',async()=>{
  const read=async()=> (await db.as<{rows:{currency:string;month:string;missing:number}[]}>(manager,report))[0].rows;
  expect((await read())[0]).toMatchObject({currency:'RUB',month:'2027-01-01',company:null,revision:0});
  await db.as(manager,save,args);
  await db.as(manager,save,args);
  const rows=await read();
  expect(rows[0]).toMatchObject({company:'10001',franchise:'15002',revision:1,through_day:'2027-01-15',source:'manual'});
  expect(rows[0].missing).toBeGreaterThan(0);
  expect(rows[1]).toMatchObject({company:null,franchise:'0',month:'2027-02-01'});
  await db.expectError(manager,save,'idempotency-conflict',[args[0],args[1],1,0,args[4]]);
  await db.expectError(manager,save,'version-conflict',[...args.slice(0,4),crypto.randomUUID()]);
  await db.as(manager,save,['RUB','2027-01-31',12000,1,crypto.randomUUID()]);
  await db.as(manager,save,['KZT','2027-01-31',0,0,crypto.randomUUID()]);
  await db.as(manager,save,args);
  const updated=await read();
  expect(updated[0]).toMatchObject({company:'12000',franchise:'21002',revision:2});
  expect(updated.find(r=>r.currency==='KZT')).toMatchObject({company:'0',franchise:null,revision:1});
  expect(await db.admin('select revision from app_private.company_revenue_report where currency=\'RUB\' order by revision')).toEqual([{revision:1},{revision:2}]);
});
