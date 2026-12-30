import {beforeAll,afterAll,it,expect} from 'vitest';
import {initialSteps,type Outline,type Step} from '../../src/modules/revenue/openingOutline';
import {createTestDb,type TestDb} from './harness';

const owner='alpha.owner@demo.example.com', other='beta.owner@demo.example.com', manager='fm@demo.example.com';
const get='select public.opening_outline($1,$2,$3) as data';
const save='select public.opening_outline_save($1,$2,$3,$4,$5::jsonb)';
const mark='select public.opening_task($1,$2,$3,$4,true)';
const date='select public.opening_plan_change($1,$2,$3,$4,$5,$6)';
type Scope=[string|null,string|null,number|null];
const shared:Scope=[null,null,null];
const extra:Step={id:crypto.randomUUID(),title:'Осмотр',text:'Описание',slug:'',links:['https://example.invalid/guide'],
  tasks:[{id:crypto.randomUUID(),title:'Проверить место'}]};
const template=[...initialSteps.slice(0,-1),extra,initialSteps.at(-1)!];
let db:TestDb, partner:string;
beforeAll(async()=>{
  db=await createTestDb();
  partner=(await db.admin<{id:string}>("select id from partner where code='ALPHA'"))[0].id;
},180000);
afterAll(async()=>db?.db.close());

async function read(scope:Scope,actor=manager) {
  return (await db.as<{data:Outline}>(actor,get,scope))[0].data;
}
async function submit():Promise<Scope> {
  const id=crypto.randomUUID();
  await db.as(owner,"select opening_submit($1,'Город','ТЦ','',$2)",[partner,id]);
  return [partner,id,null];
}
const write=(scope:Scope,revision:string,steps:Step[])=>[...scope,revision,JSON.stringify(steps)];

const apply='select public.opening_outline_apply($1,$2,$3,$4,$5)';
async function comparison(scope:Scope) {
  return [...scope,(await read(scope)).revision,(await read(shared)).revision];
}

it('2.6.1 — срок первого этапа можно задать, изменить и убрать, открытие согласуют отдельно',async()=>{
  for(const steps of [null,initialSteps]){
    const point=await submit();
    if(steps) await db.as(manager,save,write(point,(await read(point)).revision,steps));
    else expect((await read(point)).steps).toBeNull();
    const set=[...point,0,'start','2027-01-03'];
    await db.expectError(other,date,'not-found',set);
    await db.expectError(owner,date,'validation',[...point,0,'finish','2027-01-03']);
    await db.as(owner,date,set);
    await db.expectError(owner,date,'version-conflict',set);
    const getPlan=async()=>{
      const [{data}]=await db.as<{data:{requests:{id:string;plan:unknown}[]}}>(owner,'select opening_list($1) as data',[partner]);
      return data.requests.find(r=>r.id===point[1])!.plan;
    };
    expect(await getPlan()).toMatchObject({deadlines:{start:'2027-01-03'},agreed:null,proposed:null});
    await db.as(manager,date,[...point,1,'start','2027-01-04']);
    expect(await getPlan()).toMatchObject({deadlines:{start:'2027-01-04'}});
    await db.as(owner,date,[...point,2,'start','']);
    expect(await getPlan()).not.toHaveProperty('deadlines.start');
  }
});

it('2.6.5 — вручную вернуть исходный общий план до первой правки шаблона',async()=>{
  const point=await submit();
  await db.as(manager,save,write(point,(await read(point)).revision,template));
  await db.as(manager,apply,await comparison(point));
  expect((await read(point,owner)).steps).toBeNull();
});

it('2.6.5 — шаблон только для будущих заявок, отдельное редактирование с сохранением отметок и сроков',async()=>{
  const existing=await submit();
  const original=await read(existing,owner);
  const old=await read(shared);
  await db.as(manager,save,write(shared,old.revision,template));
  expect(await read(existing,owner)).toEqual(original);
  const point=await submit();
  const snapshot=await read(point,owner);
  expect(snapshot.steps).toEqual(template);
  const task=extra.tasks[0].id;
  await db.as(owner,mark,[partner,point[1],0,task]);
  await db.as(manager,date,[...point,0,extra.id,'2027-01-03']);
  await db.expectError(owner,mark,'validation',[partner,existing[1],0,task]);
  await db.expectError(owner,date,'validation',[...existing,0,extra.id,'2027-01-03']);
  await db.as(manager,save,write(shared,(await read(shared)).revision,initialSteps));
  const later=await submit();
  expect((await read(later)).steps).toEqual(initialSteps);
  expect(await read(point,owner)).toEqual(snapshot);
  const custom=[initialSteps[0],{...extra,title:'Свой этап',hidden:true},...initialSteps.slice(1)];
  const edit=write(point,snapshot.revision,custom);
  await db.as(manager,save,edit);
  await db.expectError(manager,save,'version-conflict',edit);
  await db.expectError(owner,mark,'validation',[partner,point[1],1,task]);
  await db.expectError(manager,date,'validation',[...point,1,extra.id,'2027-01-04']);
  await db.as(manager,save,write(point,(await read(point)).revision,template));
  const [{data}]=await db.as<{data:{requests:{id:string}[]}}>(owner,'select opening_list($1) as data',[partner]);
  expect(data.requests.find(r=>r.id===point[1])).toMatchObject({completed_task_ids:[task],plan:{deadlines:{[extra.id]:'2027-01-03'}}});
  expect(await read(existing)).toEqual(original);
  expect((await read(later)).steps).toEqual(initialSteps);
  expect((await read(shared)).steps).toEqual(initialSteps);
});

it('2.6.5 — первая подготовка и повторный цикл фиксируют свои версии',async()=>{
  await db.as(manager,save,write(shared,(await read(shared)).revision,template));
  const [{id}]=await db.as<{id:string}>(manager,
    "select partner_save_preparation(null,'Тест открытия','RU',null,null,null,'active','contract_signed') as id");
  const cycle:Scope=[id,null,0];
  const first=await read(cycle);
  expect(first.steps).toEqual(template);
  await db.as(manager,save,write(shared,(await read(shared)).revision,initialSteps));
  await db.as(manager,"select partner_save_preparation($1,'Тест открытия','RU',null,null,null,'active','location_search')",[id]);
  expect(await read(cycle)).toEqual(first);
  await db.as(manager,'select partner_launch_task_set_checked($1,$2,true,0)',[id,extra.tasks[0].id]);
  await db.as(manager,save,write(cycle,first.revision,initialSteps));
  await db.expectError(manager,'select partner_launch_task_set_checked($1,$2,true,0)','validation',[id,extra.tasks[0].id]);
  await db.admin('update public.partner set launch_cycle=launch_cycle+1 where id=$1',[id]);
  await db.expectError(manager,save,'version-conflict',write(cycle,first.revision,template));
  expect((await read([id,null,1])).steps).toEqual(initialSteps);
});

it('2.6.5 — доступ, отозванная сессия, проверка области, содержимого и версий',async()=>{
  const point=await submit();
  const args=write(point,(await read(point)).revision,template);
  await db.expectError(owner,get,'forbidden',shared);
  await db.expectError(owner,save,'forbidden',args);
  await db.expectError(other,get,'not-found',point);
  await db.expectError(manager,save,'not-found',[crypto.randomUUID(),...args.slice(1)]);
  await expect(db.as(null,get,point)).rejects.toThrow(/permission denied/);
  await expect(db.as(null,save,args)).rejects.toThrow(/permission denied/);
  await expect(db.as(manager,'select * from app_private.opening_outline')).rejects.toThrow(/permission denied/);
  const claims=JSON.stringify({sub:await db.userId(manager),role:'authenticated',session_id:crypto.randomUUID()});
  await expect(db.db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
    await tx.exec('set local role authenticated');
    await tx.query(save,args);
  })).rejects.toThrow('unauthenticated');
  for(const bad of [{...extra,links:['javascript:alert(1)']},{...extra,title:''},{...extra,id:'team'},
      {...extra,tasks:[...extra.tasks,...extra.tasks]},{...extra,tasks:[{id:'unknown',title:'Тест'}]}]){
    await db.expectError(manager,save,'validation',write(point,(await read(point)).revision,[...initialSteps.slice(0,-1),bad,initialSteps.at(-1)!]));
  }
});

it('2.6.5, 6.6 — ручное обновление одной заявки сохраняет отметки, закупку и сроки',async()=>{
  await db.as(manager,save,write(shared,(await read(shared)).revision,template));
  const point=await submit(), sibling=await submit();
  const original=await read(point), untouched=await read(sibling);
  const old=await comparison(point);
  const task=extra.tasks[0];
  const catalog=async()=>(await db.as<{data:{items:{id:string;state:string}[]}}>(owner,
    'select opening_catalog($1,$2,$3) as data',point))[0].data.items;
  const product=(await catalog())[0].id;
  await db.as(owner,"select opening_product_mark($1,$2,null,$3,0,'ready')",[partner,point[1],product]);
  await db.as(manager,date,[...point,0,extra.id,'2027-01-03']);
  const next=structuredClone(template);
  next.find(s=>s.id===extra.id)!.tasks=[{...task,id:crypto.randomUUID()}];
  next.find(s=>s.id==='team')!.tasks.push({...task,title:'Осмотрите место'});
  await db.as(manager,save,write(shared,old[4] as string,next));
  await db.expectError(manager,apply,'version-conflict',old);
  expect(await read(point)).toEqual(original);
  const args=await comparison(point);
  // A check made after the preview must also survive.
  await db.as(owner,mark,[partner,point[1],0,task.id]);
  await db.as(manager,apply,args);
  const updated=await read(point,owner);
  expect(updated.steps).toEqual(next);
  expect(updated.revision).not.toBe(original.revision);
  await db.expectError(manager,apply,'version-conflict',args);
  await db.as(manager,apply,await comparison(point));
  expect(await read(point)).toEqual(updated);
  expect((await read(shared)).revision).toBe(args[4]);
  const [{data}]=await db.as<{data:{requests:{id:string}[]}}>(owner,'select opening_list($1) as data',[partner]);
  expect(data.requests.find(r=>r.id===point[1])).toMatchObject({completed_task_ids:[task.id],plan:{deadlines:{[extra.id]:'2027-01-03'}}});
  expect((await catalog()).find(i=>i.id===product)?.state).toBe('ready');
  await db.as(manager,save,write(shared,(await read(shared)).revision,initialSteps));
  expect(await read(point)).toEqual(updated);
  expect(await read(sibling)).toEqual(untouched);
});

it('2.6.5 — ручное обновление первой подготовки и защита сменившегося цикла',async()=>{
  const [{id}]=await db.as<{id:string}>(manager,
    "select partner_save_preparation(null,'Тест подготовки','RU',null,null,null,'active','contract_signed') as id");
  const cycle:Scope=[id,null,0];
  await db.as(manager,'select partner_launch_task_set_checked($1,$2,true,0)',[id,'location_options']);
  await db.as(manager,save,write(cycle,(await read(cycle)).revision,template));
  await db.as(manager,apply,await comparison(cycle));
  expect((await read(cycle)).steps).toEqual((await read(shared)).steps);
  expect(await db.as(manager,'select partner_launch_get($1) as data',[id])).toMatchObject([{data:{completed_task_ids:['location_options']}}]);
  const args=await comparison(cycle);
  await db.admin('update public.partner set launch_cycle=launch_cycle+1 where id=$1',[id]);
  await db.expectError(manager,apply,'version-conflict',args);
});

it('2.6.5 — обновление требует сессии менеджера и ровно одной своей цели',async()=>{
  const point=await submit();
  const args=await comparison(point);
  for(const actor of [owner,other]) await db.expectError(actor,apply,'forbidden',args);
  await expect(db.as(null,apply,args)).rejects.toThrow(/permission denied/);
  await db.expectError(manager,apply,'validation',[...shared,...args.slice(3)]);
  await db.expectError(manager,apply,'validation',[partner,point[1],0,...args.slice(3)]);
  await db.expectError(manager,apply,'not-found',[crypto.randomUUID(),...args.slice(1)]);
  const claims=JSON.stringify({sub:await db.userId(manager),role:'authenticated',session_id:crypto.randomUUID()});
  await expect(db.db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claims',$1,true)",[claims]);
    await tx.exec('set local role authenticated');
    await tx.query(apply,args);
  })).rejects.toThrow('unauthenticated');
});
