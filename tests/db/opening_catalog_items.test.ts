import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb } from './harness';

const owner = 'alpha.owner@demo.example.com', manager = 'fm@demo.example.com';
const save = 'select opening_catalog_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';
type Item = {id:string; name:string; category_id:string; quantity:string; fixed:boolean; unit:string|null;
  state:string; description:string; links:string[]; sort_order:number};
type Catalog = {items:Item[];categories:{id:string;name:string}[]};

it('6.6–6.6.2 — общий список, независимое наличие, добавление ссылок и сохранность изменений', async () => {
  const db = await createTestDb();
  try {
    const partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
    const request = crypto.randomUUID();
    await db.as(owner,'select opening_submit($1,$2,$3,$4,$5)',[partner,'Город','Центр','',request]);
    const catalog = async () => (await db.as<{data:Catalog}>(owner,'select opening_catalog($1,$2,null) as data',[partner,request]))[0].data;
    const {items,categories} = await catalog();
    expect(categories.map(c=>c.name)).toEqual(['Инструменты','Расходники','Оборудование','Рабочее место','Витрина и реклама','Хозяйственные товары']);
    expect(items).toHaveLength(34);
    expect(new Set(items.map(i=>i.name)).size).toBe(34);
    for (const c of categories) {
      const positions = items.filter(i=>i.category_id===c.id).map(i=>i.sort_order).sort((a,b)=>a-b);
      expect(positions).toEqual(positions.map((_,n)=>n+1));
    }
    for (const i of items) {
      expect(i.links).toEqual([]);
      expect(i.fixed).toBe(true);
      expect(i.state).toBe('needed');
      expect(i.description.length).toBeGreaterThan(0);
      expect(i.name+i.description).not.toMatch(/₽|оплачен|итог к оплате/i);
    }
    const tool = items.find(i=>i.name==='Ракель')!;
    expect(tool).toMatchObject({quantity:'2',fixed:true,unit:'piece'});
    expect(items.find(i=>i.name==='Дощечка для плёнок')).toMatchObject({quantity:'100',fixed:true});
    expect(items.find(i=>i.name==='Лезвия')).toMatchObject({quantity:'1',unit:'pack'});
    expect(items.find(i=>i.name==='Плёнки')).toMatchObject({quantity:'',unit:null});
    await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,tool.id,'ready']);
    const edit = (revision:number,links:string[]) => [tool.id,revision,tool.name,'3','piece',false,links,false,'Описание',tool.category_id];
    await db.expectError(owner,save,'forbidden',edit(1,[]));
    await db.as(manager,save,edit(1,[]));
    await db.expectError(manager,save,'validation',edit(2,['http://example.invalid/item']));
    const urls = ['https://example.invalid/item'];
    await db.as(manager,save,edit(2,urls));
    await db.expectError(manager,save,'validation',edit(3,[]));
    await db.db.exec(readFileSync('supabase/migrations/20261225220000_opening_catalog_items.sql','utf8'));
    const after = await catalog();
    expect(after.items).toHaveLength(items.length);
    expect(after.items.find(i=>i.id===tool.id)).toMatchObject({state:'ready',links:urls,quantity:'3',fixed:false});
  } finally { await db.db.close(); }
},180000);
