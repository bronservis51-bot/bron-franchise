import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error Node worker is shared with production
import { runRoyaltyCycle } from '../../scripts/royalty-checkout-cycle.mjs';

const manager = 'fm@demo.example.com';
const owner = 'alpha.owner@demo.example.com';
const list = 'select public.royalty_billing() as result';
const change = 'select public.royalty_billing_change($1::jsonb,$2::uuid) as result';
let db: TestDb, partner: string, month: string;
type Settings = { mode: string; days: number; visible: boolean; start: string };
type Row = { id: string; name: string; revision: number; settings: Settings; issue?: boolean;
  bill: { state: string; amount: string; queued: boolean }; history: unknown[] };
const rows = async () => (await db.as<{result: Row[]}>(manager, list))[0].result;
const row = async () => (await rows()).find(r => r.id === partner)!;
const send = async (changes: Partial<Row>[], op: string | null = null) =>
  (await db.as<{result: Row[]}>(manager, change, [JSON.stringify(changes),op]))[0].result;
const preview = async (patch: Partial<Settings>, issue = false) => {
  const {id,revision,settings} = await row();
  return send([{id,revision,settings:{...settings,...patch},issue}]);
};
const save = async (patch: Partial<Settings>, issue = false) => send(await preview(patch,issue), crypto.randomUUID());
const home = async () => (await db.as<{result:unknown}>(owner,'select public.royalty_home() as result'))[0].result;
const create = vi.fn();
let paid = false;
const cycle = (before?: () => Promise<unknown>) => runRoyaltyCycle(db.db,{
  mode:'automatic', profiles:[{partnerId:crypto.randomUUID(),mode:'full_payment'}],
},async () => {
  await before?.();
  return { checkout: async (o:{requestId:string;paymentId?:string;expiresAt?:string}) => {
    if (!o.paymentId) create(o.requestId, o.expiresAt);
    return paid ? {id:o.requestId,status:'succeeded',paid_at:new Date().toISOString()} :
      {id:o.requestId,status:'pending',payment_url:'https://yookassa.ru/invoices/fixture'};
  }};
});

beforeAll(async () => {
  db = await createTestDb();
  [{id:partner,month}] = await db.admin<{id:string;month:string}>(`insert into public.partner(code,name,country,currency,contact_email)
    values ('BILL','Тест','RU','RUB','billing@example.org') returning id,(app_private.current_month()-interval '1 month')::date::text as month`);
  await db.admin("update public.role_assignment set scope_id=$1 where user_id=$2 and role='franchisee'",[partner,await db.userId(owner)]);
  const [{id}] = await db.admin<{id:string}>(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
    values ('BILL','Тест',$1,'Мурманск','Europe/Moscow','RUB',app_private.current_month()-1) returning id`,[partner]);
  await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    values ($1,$2,app_private.current_month()-1,'RUB',100000)`,[partner,id]);
},180000);
afterAll(async()=>db?.db.close());

it('5.5 — настройки доступны только менеджеру сети с действующей сессией',async()=>{
  for (const [sql,args] of [[list,[]],[change,['[]',null]]] as const) {
    await expect(db.as(null,sql,[...args])).rejects.toThrow('permission denied');
    for (const email of [owner,'beta.owner@demo.example.com','79000000011@staff.bron.local']) {
      await db.expectError(email,sql,'forbidden',[...args]);
    }
    const sub=await db.userId(manager);
    await expect(db.db.transaction(async tx=>{
      await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub,role:'authenticated',session_id:crypto.randomUUID()})]);
      await tx.exec('set local role authenticated');
      await tx.query(sql,[...args]);
    })).rejects.toThrow('unauthenticated');
  }
  expect(JSON.stringify(await rows())).not.toContain('billing@example.org');
  await expect(send([{id:crypto.randomUUID(),revision:0}])).rejects.toThrow('forbidden');
  await expect(preview({days:0})).rejects.toThrow('validation');
  await expect(preview({days:31})).rejects.toThrow('validation');
});

it('5.5 — просмотр не меняет список, подтверждение проверяет долг, повторы безопасны',async()=>{
  const changes = await preview({mode:'manual',days:7,start:month});
  expect(changes[0].bill).toMatchObject({state:'ready',amount:'7000'});
  expect((await row()).revision).toBe(0);
  await db.admin('update public.daily_revenue set cash_minor=200000 where partner_id=$1',[partner]);
  await expect(send(changes,crypto.randomUUID())).rejects.toThrow('version-conflict');
  await db.admin('update public.daily_revenue set cash_minor=100000 where partner_id=$1',[partner]);
  const key=crypto.randomUUID();
  await send(changes,key);
  expect(await send(changes,key)).toEqual(changes);
  await expect(send(changes,crypto.randomUUID())).rejects.toThrow('version-conflict');
  await expect(send([{...changes[0],issue:true}],key)).rejects.toThrow('idempotency-conflict');
  expect((await row()).history).toHaveLength(1);
  expect(await home()).toBeNull();
  await cycle();
  expect(create).not.toHaveBeenCalled();
});

it('5.5 — пауза между проверкой и резервированием блокирует выдачу',async()=>{
  await save({},true);
  expect((await row()).bill.queued).toBe(true);
  await cycle(()=>save({mode:'paused'}));
  expect(create).not.toHaveBeenCalled();
  await save({mode:'automatic',visible:false});
  await cycle();
  expect(create).not.toHaveBeenCalled();
});

it('5.5 — ручная выдача, срок, скрытие ссылки и автоматический зачёт на паузе',async()=>{
  await save({mode:'manual',visible:true},true);
  await cycle();
  expect(create).toHaveBeenCalledTimes(1);
  const expiry=Date.parse(create.mock.calls[0][1]);
  expect(Math.abs(expiry-Date.now()-7*86400000)).toBeLessThan(60000);
  expect(await home()).toMatchObject({state:'pay'});
  await save({mode:'paused',days:14});
  expect(await home()).toMatchObject({state:'pay'});
  await save({visible:false});
  expect(await home()).toBeNull();
  paid=true;
  await cycle(); await cycle();
  expect(create).toHaveBeenCalledTimes(1);
  expect(await db.admin('select amount_minor::text from public.royalty_payment where partner_id=$1',[partner])).toEqual([{amount_minor:'7000'}]);
  expect((await row()).bill.state).toBe('no_balance');
});

it('5.5 — групповая правка атомарна, несогласованные партнёры не подключаются', async () => {
  const [{id}] = await db.admin<{id:string}>(`insert into public.partner(code,name,country,currency)
    values ('NEXT-BILL','Второй','RU','RUB') returning id`);
  const first = await row();
  const next = (await rows()).find(r => r.id === id)!;
  await expect(send([{...next,settings:{...next.settings,mode:'automatic'}}])).rejects.toThrow('transition-not-allowed');
  await db.admin(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
    values ('BILL2','Тест',$1,'Мурманск','Europe/Moscow','RUB',app_private.current_month()-1)`,[id]);
  const changes = await send([first,next].map(r=>({id:r.id,revision:r.revision,
    settings:{...r.settings,mode:'automatic',visible:true,days:12,start:month}})));
  const other = changes.find(r=>r.id===id)!;
  expect(other.bill).toMatchObject({state:'missing',email_ready:false});
  await db.admin("update public.partner set contact_email='other@example.org' where id=$1",[id]);
  await expect(send(changes,crypto.randomUUID())).rejects.toThrow('version-conflict');
  expect((await row()).revision).toBe(first.revision);
  const updated = await send(changes);
  await send(updated,crypto.randomUUID());
  expect((await rows()).filter(r=>r.settings.days===12)).toHaveLength(2);
  await cycle();
  expect(create).toHaveBeenCalledTimes(1);
});

it('5.5 — повтор после сбоя сохраняет срок и ключ, отменённый ручной счёт не перевыставляется', async () => {
  const [next] = (await rows()).filter(r=>r.name==='Второй');
  await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    select partner_id,id,app_private.current_month()-1,'RUB',100000 from public.location where partner_id=$1`,[next.id]);
  const manual = await send([{id:next.id,revision:next.revision,settings:{...next.settings,mode:'manual'},issue:true}]);
  await send(manual,crypto.randomUUID());
  const post=vi.fn().mockRejectedValueOnce(new Error('timeout')).mockImplementation(async o=>({
    status:'pending', id:o.requestId,payment_url:'https://yookassa.ru/invoices/fixture',
  }));
  const run=()=>runRoyaltyCycle(db.db,{mode:'automatic',profiles:[{partnerId:next.id,mode:'full_payment'}]},
    async()=>({checkout:async (o:{paymentId?:string})=>o.paymentId ? {id:o.paymentId,status:'canceled'} : post(o)}));
  expect((await run()).counts.issue_error).toBe(1);
  await run();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][0]).toEqual(post.mock.calls[1][0]);
  await run(); await run();
  expect(post).toHaveBeenCalledTimes(2);
});
