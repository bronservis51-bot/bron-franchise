import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { royaltyQueue, runRoyaltyCycle } from '../../scripts/royalty-checkout-cycle.mjs';

let db: TestDb;
let month: string;
const ids: string[] = [];
const created: string[] = [];
let registration = 'pending';
const connect = vi.fn(async (profile: {partnerId?: string}) => ({
  canCreate: Boolean(profile.partnerId),
  matchesReceipt: (id: string, period: string) => id === profile.partnerId && period === month,
  async checkout({ paymentId, partnerId, requestId }: {paymentId?: string; partnerId?: string; requestId: string}) {
    if (paymentId) return { id: paymentId, status: 'succeeded', paid_at: new Date().toISOString(), receipt_registration: registration };
    if (!partnerId || profile.partnerId !== partnerId) throw new Error('Чужой контакт');
    created.push(partnerId);
    return { status: 'pending', id: requestId, payment_url: 'https://yookassa.ru/invoices/fixture' };
  },
}));
const pilot = () => ({ mode: 'pilot', month, amountMinor: '7000', profiles: [{ partnerId: ids[0] }] });

beforeAll(async () => {
  db = await createTestDb({ users: false });
  const [period] = await db.admin<{m: string}>(`select to_char(app_private.current_month()-interval '1 month','YYYY-MM') m`);
  month = period.m;
  for (const code of ['FIRST','NEXT','GAP','OLD','EMPTY','OFF','DEMO']) {
    const [{id}] = await db.admin<{id: string}>(`insert into public.partner(code,name,country,currency,status,is_demo)
      values ($1,$1,'RU','RUB',case when $1='OFF' then 'suspended' else 'active' end,$1='DEMO') returning id`, [code]);
    ids.push(id);
    if (code==='EMPTY') continue;
    const [point] = await db.admin<{id: string}>(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
      values ($1,$1,$2,'Мурманск','Europe/Moscow','RUB',app_private.current_month()-1) returning id`, [code,id]);
    await db.admin('insert into app_private.royalty_invoice_pilot(partner_id,starts_month) values ($1,$2)', [id, month+'-01']);
    if (code!=='GAP') await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
      values ($1,$2,app_private.current_month()-1,'RUB',$3)`,[id,point.id,code==='OLD'?0:100000]);
  }
  await db.admin(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
    values ($1,null,1163400,'Без периода','past_debt')`,[ids[3]]);
}, 180000);
afterAll(async () => db?.db.close());

it('5.2, 5.5 — обзор не запрашивает ЮKassa, исключает неактивных и не относит прошлый долг к месяцу', async () => {
  const rows = await royaltyQueue(db.db);
  const state = (i: number) => rows.find((r: {id:string}) => r.id===ids[i])?.state;
  expect(ids.map((_,i)=>state(i))).toEqual(['ready','ready','missing','no_balance','no_sites',undefined,undefined]);
  const result = await runRoyaltyCycle(db.db, undefined, connect);
  expect(result.mode).toBe('preview');
  expect(JSON.stringify(result)).not.toContain(ids[0]);
  expect(connect).not.toHaveBeenCalled();
  expect(await db.admin('select id from app_private.royalty_invoice')).toEqual([]);
});

it('5.5 — при изменении суммы и дублировании профиля ссылка не создаётся', async () => {
  const config = pilot();
  await runRoyaltyCycle(db.db, { ...config, amountMinor: '7001' }, connect);
  await runRoyaltyCycle(db.db, { ...config, profiles: [...config.profiles,...config.profiles] }, connect);
  await runRoyaltyCycle(db.db, config, async (p: {partnerId:string}) => {
    await db.admin(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
      values ($1,$2,100,'Уточнение','correction')`, [ids[0],month+'-01']);
    return connect(p);
  });
  expect(created).toEqual([]);
  expect(await db.admin('select id from app_private.royalty_invoice')).toEqual([]);
  await db.admin('delete from public.royalty_manual where partner_id=$1',[ids[0]]);
});

it('5.5 — приём первой оплаты и проверка чека предшествуют расширению', async () => {
  await runRoyaltyCycle(db.db, pilot(), connect);
  expect(created).toEqual([ids[0]]);
  const [{id}] = await db.admin<{id: string}>('select id from app_private.royalty_invoice');
  const network = { mode: 'network', reviewedInvoiceId: id, profiles: ids.map(partnerId=>({partnerId})) };
  const sync = await runRoyaltyCycle(db.db, {mode:'sync'}, connect);
  expect(sync.counts).toMatchObject({paid:1,receipt_pending:1});
  await expect(runRoyaltyCycle(db.db, network, connect)).resolves.toMatchObject({mode:'sync_only'});
  registration = 'canceled';
  await expect(runRoyaltyCycle(db.db, network, connect)).resolves.toMatchObject({mode:'sync_only'});
  expect(created).toEqual([ids[0]]);
  registration = 'succeeded';
  await expect(runRoyaltyCycle(db.db, { ...network, reviewedInvoiceId: ids[0] }, connect))
    .resolves.toMatchObject({mode:'sync_only'});
  await expect(runRoyaltyCycle(db.db, network, connect)).resolves.toMatchObject({mode:'network'});
  expect(created).toEqual([ids[0],ids[1]]);
  await runRoyaltyCycle(db.db, network, connect);
  await runRoyaltyCycle(db.db, network, connect);
  expect(created).toEqual([ids[0],ids[1]]);
  expect(await db.admin('select id from public.royalty_payment where partner_id in ($1,$2)',ids.slice(0,2))).toHaveLength(2);
});
