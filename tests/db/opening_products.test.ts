import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com', manager = 'fm@demo.example.com';
const other = 'beta.owner@demo.example.com', staff = '79000000011@staff.bron.local';
const inbox = 'select manager_opening_requests() as items';
const list = 'select opening_products($1,$2,$3) as items';
const save = 'select opening_product_save($1,$2,$3,$4,$5,$6)';
const mark = 'select opening_product_mark($1,$2,$3,$4,$5,$6)';
const product = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID();
const links = ['https://example.invalid/item','https://shop.example.invalid/другое?x=3'];
const item = [product,0,'Товар','2 шт.',links,false];
let db: TestDb, partner: string;
beforeAll(async () => {
  db = await createTestDb();
  partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
  for (const id of [first,second]) {
    await db.as(owner,'select opening_submit($1,$2,$3,$4,$5)',[partner,'Город','Центр','',id]);
  }
}, 180000);
afterAll(async () => db?.db.close());

it('2.6.4, 6.6 — manager controls catalog, owner marks only own openings', async () => {
  const project = [partner,first,null];
  const args = [...project,product,0,'ready'];
  for (const actor of [staff,other,owner]) {
    await db.expectError(actor,inbox,'forbidden',[]);
    await db.expectError(actor,save,'forbidden',item);
    await db.expectError(actor,list,'forbidden',[null,null,null]);
  }
  for (const actor of [staff,other]) await db.expectError(actor,list,'not-found',project);
  for (const actor of [staff,other,manager]) await db.expectError(actor,mark,'forbidden',args);
  await db.expectError(owner,list,'not-found',[partner,crypto.randomUUID(),null]);
  await db.expectError(owner,list,'version-conflict',[partner,null,0]);
  for (const [sql,params] of [[list,project],[mark,args],[inbox,[]],[save,item]] as const) {
    await expect(db.as(null,sql,[...params])).rejects.toThrow(/permission denied/);
    const claims = JSON.stringify({sub:await db.userId(sql === mark ? owner : manager),role:'authenticated',session_id:crypto.randomUUID()});
    await expect(db.db.transaction(async tx => {
      await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
      await tx.exec('set local role authenticated');
      await tx.query(sql,[...params]);
    })).rejects.toThrow('unauthenticated');
  }
  await expect(db.as(manager,'select * from app_private.opening_product')).rejects.toThrow(/permission denied/);
});

it('6.6 — shared links, independent versioned progress, archive and restore', async () => {
  const project = [partner,first,null];
  const args = [...project,product,0,'ordered'];
  for (const invalid of [[],[null],['javascript:void(0)'],['https://example.invalid/abc def'],
    ['https://account.moysklad.ru/private'],['https://name:pass@example.invalid/link']]) {
    await db.expectError(manager,save,'validation',[product,0,'Товар','',invalid,false]);
  }
  await db.as(manager,save,item);
  await db.as(owner,mark,args);
  await db.expectError(owner,mark,'version-conflict',args);
  await db.as(manager,save,[product,1,'Товар','',[links[1]],false]);
  await db.expectError(manager,save,'version-conflict',[product,1,'Товар','',links,true]);
  for (const actor of [owner,manager]) {
    expect(await db.as(actor,list,project)).toMatchObject([{items:[{links:[links[1]],state:'ordered',state_revision:1}]}]);
    expect(await db.as(actor,list,[partner,second,null])).toMatchObject([{items:[{state:'needed',state_revision:0}]}]);
  }
  await db.as(manager,save,[product,2,'Товар','',links,true]);
  expect(await db.as(owner,list,project)).toEqual([{items:[]}]);
  expect(await db.as(manager,list,[null,null,null])).toMatchObject([{items:[{archived:true}]}]);
  await db.expectError(owner,mark,'not-found',[...project,product,1,'ready']);
  await db.as(manager,save,[product,3,'Товар','',links,false]);
  expect(await db.as(owner,list,project)).toMatchObject([{items:[{state:'ordered'}]}]);
  await db.as(owner,mark,[...project,product,1,'ready']);
});

it('2.6.4 — a single application moves from new to active to registered', async () => {
  await db.as(manager,'select opening_stage($1,$2,0,$3)',[partner,first,'location_search']);
  expect(await db.as(manager,inbox)).toMatchObject([{items:[{id:second,stage:null},{id:first,stage:'location_search'}]}]);
  const [{id}] = await db.as<{id:string}>(manager,"select opening_register($1,$2,1,'Центр','Город','','2026-01-01') as id",[partner,first]);
  expect(await db.as(manager,inbox)).toMatchObject([{items:[{id:second},{id:first,location_id:id}]}]);
  await db.expectError(owner,mark,'not-found',[partner,first,null,product,2,'needed']);
});

it('6.2, 6.6 — no personal order links, first preparation has independent progress', async () => {
  const url = 'https://store.example.invalid/personal';
  await db.admin('update public.partner set order_url=$2 where id=$1',[partner,url]);
  await db.expectError(manager,save,'validation',[product,4,'Товар','',[url],false]);
  await db.admin("update public.location set status='closed' where partner_id=$1",[partner]);
  await db.as(manager,"select partner_save_preparation($1,'Тест','RU',null,null,null,'active','contract_signed')",[partner]);
  const [{cycle}] = await db.admin<{cycle:number}>('select launch_cycle as cycle from partner where id=$1',[partner]);
  await db.as(owner,mark,[partner,null,cycle,product,0,'ready']);
  expect(await db.as(manager,list,[partner,null,cycle])).toMatchObject([{items:[{state:'ready'}]}]);
  expect(await db.as(manager,list,[partner,second,null])).toMatchObject([{items:[{state:'needed'}]}]);
});
