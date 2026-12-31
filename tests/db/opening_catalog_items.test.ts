import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb } from './harness';

const owner = 'alpha.owner@demo.example.com', manager = 'fm@demo.example.com';
const save = 'select opening_catalog_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';
type Item = {supply_mode:string; contractor_contacts:string; revision:number; id:string; name:string; category_id:string|null; quantity:string; fixed:boolean; unit:string|null;
  state:string; description:string; links:string[]; sort_order:number};
type Catalog = {items:Item[];contractors:Item[];categories:{id:string;name:string}[]};

it('6.6–6.6.2 — общий список, независимое наличие, добавление ссылок и сохранность изменений', async () => {
  const db = await createTestDb();
  try {
    const partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
    const request = crypto.randomUUID();
    await db.as(owner,'select opening_submit($1,$2,$3,$4,$5)',[partner,'Город','Центр','',request]);
    const catalog = async () => (await db.as<{data:Catalog}>(owner,'select opening_catalog($1,$2,null) as data',[partner,request]))[0].data;
    const {items,contractors,categories} = await catalog();
    expect(categories.map(c=>c.name)).toEqual(['Инструменты','Расходники','Оборудование','Рабочее место','Витрина','Хозяйственные товары']);
    expect(items).toHaveLength(32);
    expect(items.every(i=>i.supply_mode!=='contractor')).toBe(true);
    expect(contractors.map(i=>i.name)).toEqual(['Мебель','Реклама']);
    expect(new Set([...items,...contractors].map(i=>i.name)).size).toBe(34);
    for (const c of categories) {
      const positions = items.filter(i=>i.category_id===c.id).map(i=>i.sort_order).sort((a,b)=>a-b);
      expect(positions).toEqual(positions.map((_,n)=>n+1));
    }
    const ozon = (sku:string) => expect.stringMatching(new RegExp('^https://www\\.ozon\\.ru/product/[a-z0-9-]+-'+sku+'/$'));
    const expectedLinks:Record<string,string[]> = {
      'Строительный фен': ['https://www.dns-shop.ru/product/f680214a57663330/stroitelnyj-fen-resanta-fe-2000ekd/'],
      'Ноутбук': [ozon('1676314380')],
      'Органайзер для инвентаря': [ozon('1851994985')],
      'Лампа': [ozon('1607686633')],
      'Мусорные пакеты': [ozon('6580581452')],
      'Дистиллированная вода': [ozon('5337331933')],
      'Ножницы маленькие прямые': [ozon('918597472')],
      'Подставка для муляжа': [ozon('5180327569')],
      'Коврик для поклейки': [ozon('1888170303')],
      'Ракель': [ozon('5646327213')],
      'Пинцет': [ozon('672650306')],
      'Распылитель': [ozon('4542973404')],
      'Тряпка маленькая': [ozon('6707596367')],
      'Клей для подложки': [ozon('2996524280')],
      'Лезвия': [ozon('1331134373')],
      'Видеонаблюдение': [ozon('2155955542')],
      'Кресло для работы': [ozon('2588082215')],
      'Муляж телефона': [ozon('2816426025')],
      'Менюхолдер': [ozon('4908544290')],
      'Корзина для мусора': [ozon('1859907951')],
      'Ножницы маленькие изогнутые': [ozon('971658163')],
      'Касса': [ozon('1794541641')],
      'Подставка для гарантийных карточек': [ozon('285620429')],
      'Подложка 34,5 × 32,5': [ozon('4223489502')],
      'Подложка 65 × 32,5': [ozon('3307940322')],
      'Тряпка большая': ['https://www.wildberries.ru/catalog/243775245/detail.aspx'],
      'Ножницы большие прямые': ['https://www.wildberries.ru/catalog/478356551/detail.aspx'],
    };
    expect(items.filter(i=>i.links.length).map(i=>i.name).sort()).toEqual(Object.keys(expectedLinks).sort());
    const stand = items.find(i=>i.name==='Подставка для гарантийных карточек')!;
    expect(stand).toMatchObject({
      category_id:categories.find(c=>c.name==='Витрина')!.id,supply_mode:'purchase',unit:null,quantity:'',fixed:true,
    });
    for (const i of [...items,...contractors]) {
      expect(i.links).toEqual(expectedLinks[i.name] ?? []);
      expect(i.fixed).toBe(i.name!=='Кресло для работы');
      if (i.supply_mode==='purchase' && i.id!==stand.id) expect(i.quantity.length).toBeGreaterThan(0);
      expect(i.state).toBe('needed');
      expect(i.description.length).toBeGreaterThan(0);
      expect(i.name+i.description).not.toMatch(/₽|оплачен|итог к оплате/i);
    }
    const tool = items.find(i=>i.name==='Ракель')!;
    expect(tool).toMatchObject({quantity:'2',fixed:true,unit:'piece'});
    expect(items.find(i=>i.name==='Плашка/Табличка — ПВХ5 19,8 × 9,8')).toMatchObject({quantity:'100',fixed:true});
    expect(items.find(i=>i.name==='Лезвия')).toMatchObject({quantity:'1',unit:'pack'});
    const find = (name:string) => items.find(i=>i.name===name)!;
    expect(items.filter(i=>i.links.some(link=>link.startsWith('https://www.ozon.ru/product/')))).toHaveLength(24);
    expect(items.every(i=>i.description.length<=500)).toBe(true);
    expect(find('Касса').description).toMatch(/PUSH.*замком.*405 × 420 × 100 мм/);
    expect(find('Клей для подложки').description).toContain('временной фиксации');
    expect(find('Пинцет').description).toContain('L-образным');
    expect(find('Тряпка маленькая').description).toContain('15 × 18 см');
    expect(find('Подложка 34,5 × 32,5').description).toContain('три коврика');
    expect(find('Подложка 65 × 32,5').description).toContain('подтвердите у продавца внешний размер 65 × 32,5 см');
    expect(find('Распылитель').description).toContain('250 мл');
    expect(tool.description).toContain('100 × 73 мм');
    expect(find('Кабель для плоттера')).toBeUndefined();
    expect(find('Строительный фен').description).toContain('Ресанта');
    expect(find('Ноутбук').description).toMatch(/Windows.*4 ГБ/);
    expect(find('Органайзер для инвентаря').description).toContain('металлической сетки');
    expect(find('Плёнки').description).toContain('нашего склада');
    expect(contractors.find(i=>i.name==='Мебель')?.description).toContain('выбрать другого подрядчика');
    expect(find('Праймер').description).toContain('складе');
    expect(find('Режущий плоттер').description).toContain('Интек');
    expect(find('Плёнки')).toMatchObject({supply_mode:'network',quantity:'',unit:null});
    expect(find('Дистиллированная вода').quantity).toBe('От 5 л');
    expect(find('Средство для мытья посуды или шампунь').quantity).toBe('Fairy или детский шампунь Johnson’s Baby');
    const camera = find('Видеонаблюдение');
    expect(camera.quantity).toBe('От 1 камеры Яндекс');
    expect(camera.description).toContain('кассу');
    expect(find('Мусорные пакеты').quantity).toBe('2 рулона');
    expect(find('Кресло для работы')).toMatchObject({quantity:'1',unit:'piece',fixed:false});
    for (const name of ['Мебель','Реклама']) {
      expect(contractors.find(i=>i.name===name)).toMatchObject({category_id:null,supply_mode:'contractor',quantity:'',unit:null,links:[]});
    }
    await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,tool.id,'ready']);
    const alternatives = readFileSync('supabase/migrations/20270101001000_opening_alternatives.sql','utf8');
    // Старый ящик уже отмечен. Собственные ссылки и описание менеджера неприкосновенны.
    const drawer = find('Касса'), glue = find('Клей для подложки'), tweezers = find('Пинцет');
    await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,drawer.id,'ready']);
    await db.admin('update app_private.opening_product set links=$2,description=$3 where id=$1',
      [drawer.id,['https://www.ozon.ru/product/kassovyy-yashchik-dlya-deneg-push-funktsiya-kassa-dlya-deneg-s-zamkom-1635715205/'],'Согласуйте с менеджером, что потребуется для оснащения кассы.']);
    await db.admin('update app_private.opening_product set links=$2,description=$3 where id=$1',
      [glue.id,['https://example.invalid/glue'],'Проверьте совместимость клея с выбранной подложкой.']);
    await db.admin('update app_private.opening_product set links=$2,description=$3 where id=$1',
      [tweezers.id,['https://www.wildberries.ru/catalog/259848927/detail.aspx?size=404006787'],'Свой инструмент']);
    const before = await catalog();
    await db.db.exec(alternatives);
    const expected = before.items.map(i=>i.id===drawer.id ? {...i,links:drawer.links,description:drawer.description,revision:i.revision+1} : i);
    expect((await catalog()).items).toEqual(expected);
    await db.db.exec(alternatives);
    expect((await catalog()).items).toEqual(expected);
    const applyLinks = () => db.db.exec(readFileSync('supabase/migrations/20261231020000_opening_product_links.sql','utf8'));
    // Воспроизводим состояние до поставки ссылок, когда у точки уже есть отметка.
    await db.admin("update app_private.opening_product set links='{}', revision=1 where id=$1",[tool.id]);
    const edit = (revision:number,links:string[]) => [tool.id,revision,tool.name,'3','piece',false,links,false,'Описание',tool.category_id];
    await db.expectError(owner,save,'forbidden',edit(1,[]));
    await db.as(manager,save,edit(1,[]));
    await db.expectError(manager,save,'validation',edit(2,['http://example.invalid/item']));
    const urls = ['https://example.invalid/item'];
    await applyLinks();
    expect((await catalog()).items.find(i=>i.id===tool.id)).toMatchObject({
      state:'ready',links:tool.links,revision:3,quantity:'3',fixed:false,
    });
    await db.expectError(manager,save,'version-conflict',edit(2,urls));
    await db.as(manager,save,edit(3,urls));
    await db.expectError(manager,save,'validation',edit(4,[]));
    // Воспроизводим старый каталог до повторной проверки импорта и смены поставщиков.
    const plate = find('Плашка/Табличка — ПВХ5 19,8 × 9,8');
    await db.admin('update app_private.opening_product set name=$2,description=$3 where id=$1',
      [plate.id,'Дощечка для плёнок','Для демонстрации образцов плёнок. Проверьте количество дощечек в наборе.']);
    await db.admin('update app_private.opening_product set archived=false where name=$1',['Кабель для плоттера']);
    const cableId = (await catalog()).items.find(i=>i.name==='Кабель для плоттера')!.id;
    for (const id of [plate.id,cableId]) {
      await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,id,'ready']);
    }
    await db.db.exec(readFileSync('supabase/migrations/20261225220000_opening_catalog_items.sql','utf8'));
    await applyLinks();
    const primer = find('Праймер');
    const chat = ['https://wa.me/12025550142'];
    const contact = [primer.id,primer.revision,primer.name,primer.quantity,primer.unit,true,chat,false,primer.description,primer.category_id];
    await db.expectError(owner,save,'forbidden',contact);
    await db.as(manager,save,contact);
    const suppliers = readFileSync('supabase/migrations/20261231210000_opening_suppliers.sql','utf8');
    await db.db.exec(suppliers);
    const updated = await catalog();
    expect(updated.items.find(i=>i.id===plate.id)).toMatchObject({name:plate.name,state:'ready'});
    const managerItems = (await db.as<{data:Catalog}>(manager,'select opening_catalog(null,null,null) as data'))[0].data.items;
    expect(managerItems.find(i=>i.id===cableId)).toMatchObject({archived:true});
    await db.admin('update app_private.opening_product set archived=false where id=$1',[cableId]);
    expect((await catalog()).items.find(i=>i.id===cableId)?.state).toBe('ready');
    await db.db.exec(suppliers);
    expect(await catalog()).toEqual(updated);
    expect((await catalog()).items.find(i=>i.id===primer.id)).toMatchObject({links:chat,revision:primer.revision+1});
    const cable = await db.admin('select archived from app_private.opening_product where name=$1',['Кабель для плоттера']);
    expect(cable).toEqual([{archived:true}]);
    const workplace = readFileSync('supabase/migrations/20261231230000_opening_workplace.sql','utf8');
    await db.db.exec(workplace);
    const after = await catalog();
    expect(after).toEqual(updated);
    expect(after.items).toHaveLength(items.length);
    expect(after.contractors).toEqual(contractors);
    expect(after.items.find(i=>i.id===stand.id)).toEqual(stand);
    expect(after.items.find(i=>i.id===tool.id)).toMatchObject({state:'ready',links:urls,revision:4,quantity:'3',fixed:false});
  } finally { await db.db.close(); }
},180000);

it('6.6 — контакты и материалы подрядчика может менять только менеджер с актуальной версией', async () => {
  const db = await createTestDb();
  try {
    const partner = (await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
    const request = crypto.randomUUID();
    await db.as(owner,'select opening_submit($1,$2,$3,$4,$5)',[partner,'Город','Центр','',request]);
    const read = async () => (await db.as<{data:Catalog}>(owner,'select opening_catalog($1,$2,null) as data',[partner,request]))[0].data;
    const {items,contractors} = await read();
    const card = contractors.find(i=>i.name==='Реклама')!;
    const cmd = 'select opening_contractor_save($1,$2,$3,$4,$5,$6,$7,$8)';
    const materials = ['https://design.example.invalid/mockup'];
    const args = [card.id,card.revision,card.name,materials,false,card.description,card.category_id,'Студия · тест'];
    const managerData = async () => (await db.as<{data:Catalog}>(manager,'select opening_catalog(null,null,null) as data'))[0].data;
    expect((await managerData()).contractors.map(i=>i.id)).toEqual(contractors.map(i=>i.id));
    await db.expectError(owner,cmd,'forbidden',args);
    await expect(db.as(null,cmd,args)).rejects.toThrow(/permission denied/);
    const claims = JSON.stringify({sub:await db.userId(manager),role:'authenticated',session_id:crypto.randomUUID()});
    await expect(db.db.transaction(async tx => {
      await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
      await tx.exec('set local role authenticated');
      await tx.query(cmd,args);
    })).rejects.toThrow('unauthenticated');
    await db.expectError(manager,cmd,'validation',[items.find(i=>i.name==='Плёнки')!.id,...args.slice(1)]);
    await db.expectError(manager,cmd,'validation',[...args.slice(0,7),'я'.repeat(501)]);
    await db.expectError(manager,cmd,'validation',[...args.slice(0,3),['javascript:void(0)'],...args.slice(4)]);
    await db.as(owner,'select opening_product_mark($1,$2,null,$3,0,$4)',[partner,request,card.id,'ready']);
    await db.as(manager,cmd,args);
    await db.expectError(manager,cmd,'version-conflict',args);
    expect((await read()).contractors.find(i=>i.id===card.id)).toMatchObject({
      state:'ready',links:materials,contractor_contacts:'Студия · тест',revision:card.revision+1,
    });
    await db.as(manager,cmd,[card.id,card.revision+1,card.name,[],false,card.description,card.category_id,'']);
    expect((await read()).contractors.find(i=>i.id===card.id)).toMatchObject({state:'ready',links:[],contractor_contacts:''});
    await db.as(manager,cmd,[card.id,card.revision+2,card.name,[],true,card.description,null,'']);
    expect((await read()).contractors.map(i=>i.name)).toEqual(['Мебель']);
    expect((await managerData()).contractors).toHaveLength(2);
    await db.as(manager,cmd,[card.id,card.revision+3,card.name,[],false,card.description,null,'']);
    expect((await read()).contractors.find(i=>i.id===card.id)?.state).toBe('ready');
    const ids = [crypto.randomUUID(),crypto.randomUUID()];
    for (const id of ids) await db.as(manager,save,[id,0,id,'1','piece',true,materials,false,'Товар',null]);
    await db.as(manager,'select opening_catalog_move($1,null,$2,$3,-1)',['product',ids,ids[1]]);
    const ungrouped = (await read()).items.filter(i=>!i.category_id).sort((a,b)=>a.sort_order-b.sort_order);
    expect(ungrouped.map(i=>i.id)).toEqual([ids[1],ids[0]]);
  } finally { await db.db.close(); }
},180000);
