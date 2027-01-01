import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const manager = 'fm@demo.example.com';
const submit = 'select public.shift_submit($1,$2,$3,0,$4) result';
const first = 'shared-first@access.bron.local';
const second = 'shared-second@access.bron.local';
let db: TestDb, partner: string, today: string, yesterday: string;
beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{id:string}>("select id from public.partner where code='ALPHA'");
}, 180000);
afterAll(() => db?.db.close());

async function openPoint(name: string) {
  const [{ id }] = await db.as<{id:string}>(manager,
    "select public.location_save(null,$1,$2,'Город',null,'active',current_date-45) id", [partner, name]);
  [{ today, yesterday }] = await db.admin<{today:string; yesterday:string}>(
    'select day::text today,(day-1)::text yesterday from app_private.local_today($1) day', [id]);
  return id;
}
async function home(email:string, point:string) {
  const [{ data }] = await db.as<{data:{locations:{location_id:string}[]}}>(email, 'select public.staff_home(null) data');
  return data.locations.find(l=>l.location_id===point);
}

it('3.1, 3.4 allows either person to report, keeps one sale and shows each personal estimate', async () => {
  const point=await openPoint('Общая касса');
  for (const login of ['shared-first','shared-second']) {
    await db.as(owner, "select public.staff_account_create($1,'Продавец',$2,'test-password',array[$3::uuid],false)", [partner,login,point]);
  }
  expect(await home(second,point)).toMatchObject({till_reported:false});
  const args=[point,today,2000000,crypto.randomUUID()];
  const receipt=await db.as(second,submit,args);
  expect(await db.as(second,submit,args)).toEqual(receipt);
  expect(await home(first,point)).toMatchObject({till_reported:true,till_estimate_minor:null,my_today:null});
  await db.expectError(first,submit,'version-conflict',[point,today,2000000,crypto.randomUUID()]);
  const join=[point,today,0,crypto.randomUUID()];
  const joined=await db.as<{result:{shift:{id:string;revision:number}}}>(first,submit,join);
  expect(await db.as(first,submit,join)).toEqual(joined);
  const {id,revision}=joined[0].result.shift;
  await db.expectError(owner,'select public.staff_shift_correct($1,100,0,$2,$3,$4)','version-conflict',
    [id,revision,'Попытка повторного ввода',crypto.randomUUID()]);
  for (const email of [first,second]) {
    expect(await home(email,point)).toMatchObject({till_reported:true,till_estimate_minor:260000,
      my_today:{shared_till:email===first,earned_minor:null}});
  }
  expect(await db.admin('select total_minor from public.daily_revenue where location_id=$1',[point])).toEqual([{total_minor:2000000}]);
  await db.as(first,submit,[point,yesterday,0,crypto.randomUUID()]);
  await db.expectError(second,submit,'period-locked',[point,yesterday,0,crypto.randomUUID()]);
});

it('3.4.5 starts at 150k and previews history at 15 different completed reporting days',async()=>{
  const point=await openPoint('Открытие');
  const preview=async()=> (await db.as<{q:{sample_days:number;third_tier_minor:number;policy:{tiers:{from_minor:number}[];automatic:{staffing:Record<string,{from_minor:number}[]>}}}}>(owner,
    'select public.automatic_pay_preview($1) q',[point]))[0].q;
  const start=await preview();
  expect(start).toMatchObject({sample_days:0,reference_month_minor:15000000,policy:{automatic:{source:'starter'},floor_minor:100000}});
  expect(start.policy.tiers.map(t=>t.from_minor)).toEqual([0,375000,500000,687500,875000,1062500,1312500]);
  expect(start.third_tier_minor).toBe(500000);
  expect(start.policy.automatic.staffing['2'].map(t=>t.from_minor)).toEqual([0,388889,500000,611111,722222,833333,944444]);
  expect(start.policy.automatic.staffing['3'][2].from_minor).toBe(500000);
  expect(await db.admin('select policy from app_private.location_pay_policy_version where location_id=$1',[point])).toEqual([{policy:start.policy}]);
  const report=(a:number,b:number)=>db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor,card_minor)
    select $1,$2,$3::date-i,'RUB',1200000+i*50000,0 from generate_series($4::integer,$5::integer) i`,[point,partner,today,a,b]);
  await report(1,14);
  expect(await preview()).toMatchObject({sample_days:14,policy:{automatic:{source:'starter'}}});
  await report(15,15);
  const quote=await preview();
  expect(quote).toMatchObject({sample_days:15,policy:{automatic:{source:'history'}}});
  expect(quote.third_tier_minor).toBe(1600000);
  for(const tiers of [quote.policy.tiers,...Object.values(quote.policy.automatic.staffing)]) {
    expect(tiers[2].from_minor).toBe(1600000);
    expect(tiers[3].from_minor).toBeGreaterThan(1600000);
  }
  expect(quote.policy.tiers[1]).toMatchObject({from_minor:1280000,rate_bp:1700});
  expect(quote.policy).toMatchObject({automatic:{staffing:{
    '2':expect.arrayContaining([{from_minor:2933333,rate_bp:1400,bonus_minor:40000}]),
    '3':expect.arrayContaining([{from_minor:1777778,rate_bp:800,bonus_minor:0}]),
  }}});
  await report(0,0);
  expect(await preview()).toEqual(quote);
});

it('3.4.1 schedules new terms only after report 15, recomputes tomorrow on correction and protects overrides',async()=>{
  const point=await openPoint('Версии');
  const versions=()=>db.admin<{revision:number;effective_from:string;policy:{automatic:{source:string};tiers:{from_minor:number}[]}}>(
    'select revision,effective_from::text,policy from app_private.location_pay_policy_version where location_id=$1 order by effective_from',[point]);
  const [starter]=await versions();
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor,card_minor)
    select $1,$2,$3::date-i,'RUB',1200000+i*50000,0 from generate_series(1,14) i`,[point,partner,today]);
  expect(await versions()).toEqual([starter]);
  await db.as(owner,'select public.revenue_save($1,$2,1000000,0,null)',[point,today]);
  const [prior,scheduled]=await versions();
  expect(prior).toEqual(starter);
  expect(scheduled).toMatchObject({revision:2,policy:{automatic:{source:'history'}}});
  expect(new Date(scheduled.effective_from).getTime()-new Date(today).getTime()).toBe(86400000);
  await db.admin('update public.daily_revenue set cash_minor=3000000 where location_id=$1 and day=$2',[point,today]);
  const [unchanged,revised]=await versions();
  expect(unchanged).toEqual(starter);
  expect(revised.revision).toBe(3);
  expect(revised.policy.tiers).not.toEqual(scheduled.policy.tiers);
  const fixed={name:'Ручная',mode:'legacy',fee_minor:50000,rate_bp:500};
  await db.as(owner,'select public.location_pay_policy_update($1,$2,$3,3)',[point,fixed,revised.effective_from]);
  await db.admin('update public.daily_revenue set cash_minor=1000000 where location_id=$1 and day=$2',[point,today]);
  expect((await versions())[1]).toMatchObject({revision:4,policy:fixed});
});

it('3.1, 3.4 uses the same manual percentage after correcting the original till, even for zero sales',async()=>{
  const point=await openPoint('Сотрудники');
  const people=['manual-first','manual-second'];
  for(const login of people) await db.as(owner,
    "select public.staff_account_create($1,'Продавец',$2,'test-password',array[$3::uuid],false)", [partner,login,point]);
  const fixed={name:'Ручная',mode:'legacy',fee_minor:50000,rate_bp:500};
  await db.as(owner,'select public.location_pay_policy_update($1,$2,$3,1)',[point,fixed,today]);
  const shifts=()=>db.admin<{id:string;revision:number;earned_minor:number}>(
    'select id,revision,earned_minor from public.work_shift where location_id=$1 order by shared_till',[point]);
  for (const login of people) await db.as(login+'@access.bron.local',submit,[point,today,0,crypto.randomUUID()]);
  const before=await shifts();
  expect(before.map(w=>w.earned_minor)).toEqual([50000,50000]);
  await db.as(owner,'select public.staff_shift_correct($1,2000000,0,$2,$3,$4)',
    [before[0].id,before[0].revision,'Исправление общей кассы',crypto.randomUUID()]);
  expect((await shifts()).map(w=>w.earned_minor)).toEqual([150000,150000]);
});

it('3.4.1 never revises a history ladder again, even after 90 days, and preserves closed shifts',async()=>{
  const point=await openPoint('Период');
  await db.admin(`update public.location set opened_on=$2::date-120 where id=$1`,[point,today]);
  await db.admin(`update app_private.location_pay_policy_version set effective_from=$2::date-88,
    policy=jsonb_set(policy,'{automatic,source}','"history"') where location_id=$1`,[point,today]);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor,card_minor)
    select $1,$2,$3::date-i,'RUB',6000000,0 from generate_series(1,30) i`,[point,partner,today]);
  const login='fixed-history-first';
  await db.as(owner, "select public.staff_account_create($1,'Продавец',$2,'test-password',array[$3::uuid],false)", [partner,login,point]);
  await db.as(login+'@access.bron.local',submit,[point,today,6000000,crypto.randomUUID()]);
  const saved=()=>db.admin('select revision,pay_policy,earned_minor from public.work_shift where location_id=$1',[point]);
  const before=await saved();
  const versions=()=>db.admin('select policy from app_private.location_pay_policy_version where location_id=$1 order by effective_from',[point]);
  expect(await versions()).toHaveLength(1);
  await db.admin('update app_private.location_pay_policy_version set effective_from=$2::date-120 where location_id=$1',[point,today]);
  await db.admin('update public.daily_revenue set cash_minor=cash_minor+1 where location_id=$1 and day=$2',[point,yesterday]);
  expect(await versions()).toHaveLength(1);
  const [{q}]=await db.as<{q:{sample_days:number;policy:unknown}}>(owner,'select public.automatic_pay_preview($1) q',[point]);
  expect(q.sample_days).toBe(15);
  expect(q.policy).toMatchObject({automatic:{staffing:{
    '2':expect.arrayContaining([{from_minor:11333333,rate_bp:1100,bonus_minor:40000}]),
    '3':expect.arrayContaining([{from_minor:5000000,rate_bp:550,bonus_minor:0}]),
  }}});
  expect(await versions()).toHaveLength(1);
  expect(await saved()).toEqual(before);
});

it('3.4.1 scales the same monetary bands from a local guarantee and checks scope and currency',async()=>{
  const preview='select public.automatic_pay_local_preview($1,$2) q';
  for(const [code,email,currency,floor] of [['BETA','beta.owner@demo.example.com','KZT',500000],
    ['GAMMA','gamma.owner@demo.example.com','TRY',50000]] as const) {
    const [{id}]=await db.admin<{id:string}>(`insert into public.location(code,partner_id,name,city,timezone,currency,opened_on)
      select 'test-floor-'||code,id,'Точка','Город','UTC',currency,current_date-30 from public.partner where code=$1 returning id`,[code]);
    await db.expectError(owner,preview,'forbidden',[id,floor]);
    await db.expectError(email,preview,'validation',[id,0]);
    const [{q}]=await db.as<{q:{policy:unknown}}>(email,preview,[id,floor]);
    expect(q.policy).toMatchObject({floor_minor:floor,automatic:{currency,location_id:id},tiers:expect.arrayContaining([
      {from_minor:floor*14,rate_bp:1800,bonus_minor:floor/5}])});
    await db.as(email,'select public.location_pay_policy_update($1,$2,null,0)',[id,q.policy]);
    expect(await db.as(email,'select public.automatic_pay_preview($1) q',[id])).toEqual([{q}]);
  }
});

it('3.4.5 opens a new local-currency point with its own floor and keeps its terms on edits',async()=>{
  for (const [code,floor] of [['BETA',1000000],['GAMMA',240000]] as const) {
    const [{id:tenant}]=await db.admin<{id:string}>('select id from public.partner where code=$1',[code]);
    const save="select public.location_save($1,$2,'Новая точка','Город',null,'active',$3) id";
    const [{id}]=await db.as<{id:string}>(manager,save,[null,tenant,null]);
    const list=()=>db.admin('select revision,policy from app_private.location_pay_policy_version where location_id=$1',[id]);
    expect(await list()).toHaveLength(0);
    await db.as(manager,save,[id,tenant,today]);
    await db.as(manager,save,[id,tenant,today]);
    expect(await list()).toMatchObject([{revision:1,policy:{floor_minor:floor,automatic:{source:'starter'}}}]);
  }
});

it('3.4.5 installs missing local terms exactly once and skips existing schemes',async()=>{
  const text=readFileSync('supabase/migrations/20261223193000_point_pay_start.sql','utf8');
  const install=text.slice(text.indexOf('do $openings$'));
  const [{id:tenant}]=await db.admin<{id:string}>(`insert into public.partner(code,name,country,currency,status,is_demo)
    values ('fixture-local-currency','Проверка','KZ','KZT','active',false) returning id`);
  const [{id}]=await db.admin<{id:string}>(`insert into public.location(code,partner_id,name,city,timezone,currency,opened_on,created_at,is_demo)
    values('fixture-opening',$1,'Открытие','Город','Asia/Almaty','KZT','2025-01-01','2025-01-01',false) returning id`,[tenant]);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor,card_minor)
    select $1,$2,date '2025-02-01'-i,'KZT',2000000,0 from generate_series(1,15) i`,[id,tenant]);
  await db.db.exec(install);
  await db.db.exec(install);
  expect(await db.admin('select effective_from::text,revision,policy from app_private.location_pay_policy_version where location_id=$1',[id]))
    .toMatchObject([{effective_from:'2026-12-24',revision:1,policy:{floor_minor:1000000,automatic:{currency:'KZT',source:'history'}}}]);
});

const teamSubmit = 'select public.shift_team_submit($1,$2,$3,0,$4,null,$5,$6) result';
const review = 'select public.staff_team_days($1,$2) days';
const resolve = 'select public.staff_team_resolve($1,$2,$3,$4,$5,$6,$7)';
const report = 'select public.shift_team_report($1,$2,$3,$4)';
const enable = 'select public.staff_team_mode($1,true,0)';
async function teamPoint(tag:string) {
  const point=await openPoint('Команда '+tag);
  const people=[];
  for(const n of [1,2,3,4]){
    const login='team-'+tag+'-'+n;
    const [{id}]=await db.as<{id:string}>(owner,
      "select public.staff_account_create($1,$2,$2,'test-password',array[$3::uuid],false) id",[partner,login,point]);
    people.push({id,email:login+'@access.bron.local'});
  }
  return {point,people};
}
async function ownerDay(id:string) {
  const [{days}]=await db.as<{days:{id:string;days:{revision:number;version:string;issues:unknown[];members:string[]}[]}[]}>(owner,review,[partner,today]);
  return days.find(p=>p.id===id)!.days[0];
}
it('3.1, 3.4 closes three shifts once, disputes and corrects attendance without changing cash',async()=>{
  const {point,people:[a,b,c,d]}=await teamPoint('three');
  const args=[point,today,5000000,2000,[b.id,c.id],crypto.randomUUID()];
  await db.expectError(a.email,enable,'forbidden',[point]);
  await db.as(owner,enable,[point]);
  const receipt=await db.as(a.email,teamSubmit,args);
  expect(await db.as(a.email,teamSubmit,args)).toEqual(receipt);
  await db.expectError(a.email,teamSubmit,'idempotency-conflict',args.with(4,[b.id]));
  await db.expectError(b.email,teamSubmit,'version-conflict',args.with(4,[a.id]).with(5,crypto.randomUUID()));
  await db.expectError(d.email,submit,'version-conflict',[point,today,0,crypto.randomUUID()]);
  expect(await home(b.email,point)).toMatchObject({my_today:{shared_till:true,earned_minor:435000},team_days:[{count:3,amount:435000}]});
  expect(await home(d.email,point)).toMatchObject({team_days:[{included:false,names:null,amount:null}]});
  const notices='select public.notifications_list() feed';
  const [{feed}]=await db.as<{feed:{team_notices:{id:string;unread:boolean}[]}}>(b.email,notices);
  expect(feed.team_notices).toMatchObject([{unread:true,included:true,count:3}]);
  await db.as(b.email,'select public.notifications_read($1)',[[feed.team_notices[0].id]]);
  expect(await db.as(b.email,notices)).toMatchObject([{feed:{team_notices:[{unread:false}]}}]);
  const day=await ownerDay(point);
  await db.as(c.email,report,[point,today,day.revision,'Я не работал']);
  await db.as(c.email,report,[point,today,day.revision,'Я не работал']);
  const claim=await ownerDay(point);
  expect(claim.issues).toHaveLength(1);
  expect(await db.as(owner,notices)).toMatchObject([{feed:{team_notices:[{owner:true,unread:true}]}}]);
  const change=[point,today,claim.revision,claim.version,[b.id],'Сверили состав',crypto.randomUUID()];
  await db.expectError(a.email,resolve,'forbidden',change);
  await db.expectError(owner,resolve,'version-conflict',change.with(2,day.revision));
  await db.as(owner,resolve,change);
  await db.as(owner,resolve,change);
  expect(await home(c.email,point)).toMatchObject({my_today:null,team_days:[{removed:true}]});
  expect(await home(b.email,point)).toMatchObject({my_today:{earned_minor:590000}});
  expect(await db.admin('select total_minor from public.daily_revenue where location_id=$1',[point])).toEqual([{total_minor:5000000}]);
  const [cashier]=await db.admin<{id:string;revision:number}>('select id,revision from work_shift where location_id=$1 and not shared_till',[point]);
  await db.as(a.email,'select public.shift_close_versioned($1,3000000,0,$2,$3)',[cashier.id,cashier.revision,crypto.randomUUID()]);
  expect(await home(b.email,point)).toMatchObject({my_today:{earned_minor:370000}});
});
it('3.1, 3.4 explicit solo, missing teammate claim, manual review and access checks',async()=>{
  const {point,people:[a,b,c,d]}=await teamPoint('solo');
  const args:unknown[]=[point,today,2000000,0,[],crypto.randomUUID()];
  await expect(db.as(null,teamSubmit,args)).rejects.toThrow();
  await db.expectError(first,teamSubmit,'forbidden',args);
  await db.expectError(a.email,teamSubmit,'validation',args.with(4,[a.id]));
  await db.expectError(a.email,teamSubmit,'validation',args.with(4,[b.id,b.id]));
  await db.expectError(a.email,teamSubmit,'validation',args.with(4,[b.id,c.id,d.id]));
  await db.expectError(a.email,teamSubmit,'forbidden',args.with(4,[await db.userId(first)]));
  await db.as(a.email,teamSubmit,args);
  expect(await home(a.email,point)).toMatchObject({my_today:{earned_minor:null},team_days:[{count:1}]});
  await db.expectError(first,report,'forbidden',[point,today,1,'Я работал']);
  await db.as(b.email,report,[point,today,1,'Я работал']);
  const claim=await ownerDay(point);
  await db.expectError(owner,'select public.automatic_pay_confirm($1,$2,$3,$4,$5)','version-conflict',
    [point,today,claim.version,[a.id],'Проверено']);
  await db.as(owner,resolve,[point,today,claim.revision,claim.version,[b.id],'Забыли коллегу',crypto.randomUUID()]);
  expect(await home(b.email,point)).toMatchObject({my_today:{earned_minor:260000,shared_till:true}});
  expect(await home(a.email,point)).toMatchObject({my_today:{earned_minor:260000}});
});

it('3.1 revoked session, unsupported roster, duplicate cash deletion and period boundaries', async()=>{
  const {point,people:[a,b,c]}=await teamPoint('guard');
  const args=[point,today,0,0,[b.id],crypto.randomUUID()];
  await expect(db.db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({sub:a.id,role:'authenticated',session_id:crypto.randomUUID()})]);
    await tx.exec('set local role authenticated');
    await tx.query(teamSubmit,args);
  })).rejects.toThrow('unauthenticated');
  await db.expectError(a.email,teamSubmit,'validation',args.with(1,'2099-12-31'));
  await db.as(owner,enable,[point]);
  await db.as(a.email,teamSubmit,args);
  await db.expectError(owner,'select public.revenue_delete($1,$2,$3)','version-conflict',[point,today,a.id]);
  expect(await home(b.email,point)).toMatchObject({my_today:{earned_minor:100000}});
  await db.as(c.email,teamSubmit,[point,yesterday,3500000,0,[a.id],crypto.randomUUID()]);
  expect(await home(a.email,point)).toMatchObject({my_yesterday:{earned_minor:null,shared_till:true}});
});

it('3.1.1, 3.4 distinguishes a recorded till from a confirmed wage and retains the initial confirmation method',async()=>{
  for (const automatic of [false,true]) {
    const {point,people:[a,b]}=await teamPoint(automatic ? 'instant' : 'verify');
    if (automatic) await db.as(owner,enable,[point]);
    const receipt=[point,today,2000000,0,[b.id],crypto.randomUUID()];
    await db.as(a.email,teamSubmit,receipt);
    const shift=async()=> (await db.as<{row: {pay_statement: {confirmation: unknown}}}>(owner,
      `select s->'shifts'->0 as row from jsonb_array_elements(public.staff_list($1,$2)) s
        where s->>'user_id'=$3`,[partner,today,a.id]))[0].row;
    if (!automatic) {
      expect(await shift()).toMatchObject({total_minor:2000000,earned_minor:null,
        pay_statement:{pending_review:true,confirmation:null}});
      const day=await ownerDay(point);
      await db.as(owner,'select public.automatic_pay_confirm($1,$2,$3,$4,$5)',
        [point,today,day.version,[a.id,b.id],'Касса проверена']);
    }
    const paid=await shift();
    expect(paid).toMatchObject({total_minor:2000000,earned_minor:260000,pay_statement:{pending_review:false}});
    expect(paid.pay_statement.confirmation).toEqual({automatic,at:expect.any(String)});
    await db.as(a.email,teamSubmit,receipt);
    expect(await shift()).toEqual(paid);
    await db.expectError(a.email,'select public.staff_list($1,$2)','forbidden',[partner,today]);
  }
});

it('3.4.5 uses the mean including reported zeros and keeps all three ladders valid at the boundaries',async()=>{
  const point=await openPoint('Среднее за день');
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor,card_minor)
    select $1,$2,$3::date-i,'RUB',0,0 from generate_series(1,15) i`,[point,partner,today]);
  const check=async(amount:number,third:number,source:string)=>{
    await db.admin('update public.daily_revenue set cash_minor=$2 where location_id=$1 and day=$3',[point,amount,yesterday]);
    const [row]=await db.admin(`select q->'third_tier_minor' as anchor,q#>>'{policy,automatic,source}' as source,
      app_private.staff_custom_pay_validate(q->'policy'),
      array(select (app_private.automatic_pay_for_staff(q->'policy',n)#>>'{tiers,2,from_minor}')::bigint
        from generate_series(1,3) n) tiers
      from public.location l cross join lateral app_private.point_pay_quote(l,$2::date) q where l.id=$1`,[point,today]);
    expect(row).toMatchObject({anchor:third,source,tiers:[third,third,third]});
  };
  await check(0,500000,'starter');
  await check(4500008,300001,'history');
  await check(1,2,'history');
  await db.admin('update public.daily_revenue set cash_minor=100000000000 where location_id=$1',[point]);
  await check(100000000000,99999999995,'history');
});
