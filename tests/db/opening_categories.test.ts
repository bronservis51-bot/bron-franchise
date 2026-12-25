import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com', manager = 'fm@demo.example.com';
const other = 'beta.owner@demo.example.com', staff = '79000000011@staff.bron.local';
const list = 'select opening_catalog($1,$2,$3) as data';
const category = 'select opening_category_save($1,$2,$3,$4)';
const save = 'select opening_catalog_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';
const move = 'select opening_catalog_move($1,$2,$3,$4,$5)';
const request = crypto.randomUUID(), group = crypto.randomUUID();
const one = crypto.randomUUID(), two = crypto.randomUUID();
const item = (id:string,revision:number,groupId:string|null,archived=false) =>
  [id,revision,id===one?'Ящик':'Блок','2','piece',false,['https://example.invalid/item'],archived,'Описание',groupId];
type Catalog = { categories:{id:string;name:string}[]; items:{id:string;category_id:string|null;sort_order:number;state:string}[] };
let db:TestDb, partner:string;
const catalog = async (viewer=manager) => (await db.as<{data:Catalog}>(viewer,list,
  viewer===manager ? [null,null,null] : [partner,request,null]))[0].data;

beforeAll(async () => {
  db = await createTestDb();
  // Exercise an initially empty catalogue separately from the supplied shopping list.
  await db.admin('delete from app_private.opening_product');
  await db.admin('delete from app_private.opening_category where sort_order>3');
  partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
  await db.as(owner,'select opening_submit($1,$2,$3,$4,$5)',[partner,'Город','Центр','',request]);
},180000);
afterAll(async () => db?.db.close());

it('6.6.2 — only the manager organises the catalog, project reads are scoped', async () => {
  const commands:[string,unknown[]][] = [[category,[group,0,'Новая',false]],[save,item(one,0,null)],
    [move,['product',null,[one,two],two,-1]],[list,[null,null,null]]];
  const claims = JSON.stringify({sub:await db.userId(manager),role:'authenticated',session_id:crypto.randomUUID()});
  for (const [sql,params] of commands) {
    for (const actor of [owner,staff,other]) await db.expectError(actor,sql,'forbidden',params);
    await expect(db.as(null,sql,params)).rejects.toThrow(/permission denied/);
    await expect(db.db.transaction(async tx => {
      await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
      await tx.exec('set local role authenticated');
      await tx.query(sql,params);
    })).rejects.toThrow('unauthenticated');
  }
  await db.expectError(other,list,'not-found',[partner,request,null]);
  await expect(db.as(manager,'select * from app_private.opening_category')).rejects.toThrow(/permission denied/);
  expect((await catalog(owner)).categories).toEqual([]);
});

it('6.6.2 — category order, independent product order, moves, conflicts and removal preserve marks', async () => {
  const defaults = (await catalog()).categories;
  expect(defaults.map(c=>c.name)).toEqual(['Инструменты','Расходники','Оборудование']);
  const target = defaults[2].id;
  for (const name of ['  ','Без категории','Инструменты']) await db.expectError(manager,category,'validation',[group,0,name,false]);
  await db.as(manager,category,[group,0,'Новая',false]);
  await db.as(manager,category,[group,1,'Витрина',false]);
  const before = (await catalog()).categories.map(c=>c.id);
  await db.as(manager,move,['category',null,before,group,-1]);
  await db.expectError(manager,move,'version-conflict',['category',null,before,group,-1]);
  await db.expectError(manager,save,'version-conflict',item(one,0,crypto.randomUUID()));
  await db.as(manager,save,item(one,0,group));
  await db.as(manager,save,item(two,0,group));
  await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,one,'ready']);
  await db.expectError(manager,move,'validation',['product',group,[one,two],one,-1]);
  await db.expectError(manager,move,'version-conflict',['product',target,[one,two],one,1]);
  await db.as(manager,move,['product',group,[one,two],two,-1]);
  await db.expectError(manager,move,'version-conflict',['product',group,[one,two],two,-1]);
  expect((await catalog(owner)).items.sort((a,b)=>a.sort_order-b.sort_order).map(i=>i.id)).toEqual([two,one]);
  await db.as(manager,save,item(one,1,target));
  expect((await catalog(owner)).categories.map(c=>c.name)).toEqual(['Витрина','Оборудование']);
  await db.as(manager,save,item(two,1,group,true));
  expect((await catalog(owner)).items).toMatchObject([{id:one,category_id:target,state:'ready'}]);
  await db.expectError(manager,category,'version-conflict',[target,0,'Оборудование',true]);
  expect((await catalog(owner)).items[0].category_id).toBe(target);
  await db.as(manager,category,[target,1,'Оборудование',true]);
  await db.as(manager,category,[group,2,'Витрина',true]);
  expect((await catalog(owner)).items).toMatchObject([{id:one,category_id:null,state:'ready'}]);
  expect((await catalog()).items.every(i=>i.category_id===null)).toBe(true);
  await db.expectError(manager,save,'version-conflict',item(one,2,null));
});
