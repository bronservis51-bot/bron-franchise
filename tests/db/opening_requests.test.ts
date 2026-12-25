import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com', manager = 'fm@demo.example.com';
const other = 'beta.owner@demo.example.com', staff = '79000000011@staff.bron.local';
const list = 'select opening_list($1) as data';
const submit = 'select opening_submit($1,$2,$3,$4,$5) as id';
const stage = 'select opening_stage($1,$2,$3,$4)';
const task = 'select opening_task($1,$2,$3,$4,$5)';
const register = "select opening_register($1,$2,$3,'Центр','Город','',$4) as id";
const feed = "select notifications_list()->'opening_notices' as items";
const request = crypto.randomUUID(), second = crypto.randomUUID();
let db: TestDb, partner: string;
beforeAll(async () => {
  db = await createTestDb();
  partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
}, 180000);
afterAll(async () => db?.db.close());
const args = () => [partner,'Город','Центр','',request];
const locations = () => db.admin('select * from location where partner_id=$1 order by id',[partner]);

it('2.1, 2.2 — one request per operation, manager inbox only, no location or legacy cycle changes', async () => {
  const before = await locations();
  await db.expectError(owner,submit,'validation',[partner,'  ','','',request]);
  expect(await db.as(owner,submit,args())).toEqual([{id:request}]);
  expect(await db.as(owner,submit,args())).toEqual([{id:request}]);
  await db.expectError(owner,submit,'version-conflict',[partner,'Иной','','',request]);
  expect(await db.as(manager,feed)).toMatchObject([{items:[{id:request,unread:true}]}]);
  await db.as(manager,'select opening_read($1)',[request]);
  expect(await db.as(manager,feed)).toMatchObject([{items:[{id:request,unread:false}]}]);
  expect(await db.as(owner,feed)).toEqual([{items:null}]);
  expect(await db.as(owner,list,[partner])).toMatchObject([{data:{working:true,requests:[{stage:null}]}}]);
  expect(await locations()).toEqual(before);
  expect(await db.as(owner,'select partner_launch_get($1) as legacy',[partner])).toEqual([{legacy:null}]);
});

it('2.2, 2.3 — rejects staff, unrelated owner, revoked session, anonymous and direct access', async () => {
  for (const actor of [staff,other]) {
    await db.expectError(actor,submit,'forbidden',args());
    await db.expectError(actor,list,'not-found',[partner]);
    await db.expectError(actor,task,'not-found',[partner,request,0,'launch_learning',true]);
  }
  await db.expectError(owner,stage,'forbidden',[partner,request,0,'location_search']);
  await db.expectError(owner,register,'forbidden',[partner,request,0,null]);
  await db.expectError(owner,'select opening_read($1)','forbidden',[request]);
  await expect(db.as(null,submit,args())).rejects.toThrow(/permission denied/);
  await expect(db.as(owner,'select * from app_private.opening_request')).rejects.toThrow(/permission denied/);
  const claims = JSON.stringify({sub:await db.userId(owner),role:'authenticated',session_id:crypto.randomUUID()});
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
    await tx.exec('set local role authenticated');
    await tx.query(submit,args());
  })).rejects.toThrow('unauthenticated');
});

it('keeps progress separate, rejects stale edits and registers only once on actual opening', async () => {
  const before = await locations();
  await db.expectError(owner,task,'validation',[partner,request,0,'unknown',true]);
  await db.as(manager,stage,[partner,request,0,'location_search']);
  expect(await db.as(manager,feed)).toEqual([{items:null}]);
  await db.as(owner,submit,[partner,'Город','Юг','',second]);
  await db.as(owner,task,[partner,second,0,'island_design',true]);
  await db.as(owner,task,[partner,second,1,'purchase_list',true]);
  await db.as(owner,task,[partner,request,1,'location_options',true]);
  await db.expectError(manager,stage,'version-conflict',[partner,request,1,'opening_preparation']);
  expect(await db.as(manager,list,[partner])).toMatchObject([{data:{requests:[
    {id:request,completed_task_ids:['location_options']},{id:second,completed_task_ids:['island_design','purchase_list']},
  ]}}]);
  await db.expectError(manager,register,'validation',[partner,request,2,'2099-12-25']);
  expect(await locations()).toEqual(before);
  await db.as(manager,register,[partner,request,2,'2026-01-01']);
  await db.expectError(manager,register,'version-conflict',[partner,request,2,'2026-01-01']);
  expect(await locations()).toHaveLength(before.length+1);
  expect(await db.as(owner,list,[partner])).toMatchObject([{data:{requests:[{id:second}]}}]);
});

const change = 'select opening_plan_change($1,$2,$3,$4,$5,$6)';
const queue = 'select manager_opening_actions() as actions';
it('2.6.1 — owner proposes, manager agrees, a new proposal retains the previous date, fee is separate', async () => {
  const before = await locations();
  const project = [partner, second, null];
  const propose = [...project, 0, 'propose', '2027-01-10'];
  await db.expectError(other,change,'not-found',propose);
  await db.expectError(staff,change,'not-found',propose);
  await db.expectError(manager,change,'forbidden',propose);
  await db.expectError(owner,queue,'forbidden',[]);
  await expect(db.as(null,change,propose)).rejects.toThrow(/permission denied/);
  await expect(db.as(owner,'select * from app_private.opening_plan')).rejects.toThrow(/permission denied/);
  await db.expectError(owner,change,'validation',[...project,0,'team','2027-02-31']);
  await db.as(owner,change,propose);
  await db.expectError(owner,change,'version-conflict',propose);
  await db.expectError(owner,change,'forbidden',[...project,1,'fee','true']);
  await db.expectError(owner,change,'forbidden',[...project,1,'agree','2027-01-10']);
  await db.expectError(manager,change,'version-conflict',[...project,1,'agree','2027-01-11']);
  expect(await db.as(manager,queue)).toMatchObject([{actions:[{id:second,proposed:'2027-01-10'}]}]);
  await db.as(manager,change,[...project,1,'agree','2027-01-10']);
  await db.as(manager,change,[...project,2,'fee','true']);
  await db.as(owner,change,[...project,3,'team','2027-01-07']);
  await db.as(owner,change,[...project,4,'propose','2027-01-12']);
  expect(await db.as(owner,list,[partner])).toMatchObject([{data:{requests:[{additional:true,plan:{
    revision:5,fee_paid:true,agreed:'2027-01-10',proposed:'2027-01-12',deadlines:{team:'2027-01-07'}
  }}]}}]);
  await db.as(owner,change,[...project,5,'propose','']);
  await db.expectError(owner,change,'forbidden',[...project,6,'brief','Формат островка']);
  await db.as(manager,change,[...project,6,'brief','Формат островка']);
  expect(await db.as(owner,list,[partner])).toMatchObject([{data:{requests:[{plan:{site_brief:'Формат островка'}}]}}]);
  await db.as(manager,stage,[partner,second,2,'location_search']);
  expect(await db.as(manager,queue)).toEqual([{actions:[]}]);
  await db.expectError(owner,change,'not-found',[partner,request,null,0,'propose','2027-01-13']);
  expect(await locations()).toEqual(before);
  const claims = JSON.stringify({sub:await db.userId(owner),role:'authenticated',session_id:crypto.randomUUID()});
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
    await tx.exec('set local role authenticated');
    await tx.query(change,propose);
  })).rejects.toThrow('unauthenticated');
});
