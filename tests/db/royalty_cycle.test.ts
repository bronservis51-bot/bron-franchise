import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { royaltyQueue, runRoyaltyCycle } from '../../scripts/royalty-checkout-cycle.mjs';

// @ts-expect-error — общий модуль на JS без деклараций типов
import { connectRoyaltyInvoices } from '../../scripts/yookassa-royalty-invoice.mjs';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { syncRoyaltyCheckout } from '../../scripts/royalty-checkout-sync.mjs';

// @ts-expect-error — общий модуль на JS без деклараций типов
import { receiptEmail } from '../../scripts/royalty-checkout-pilot.mjs';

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
    await db.admin('update public.partner set contact_email=$2 where id=$1', [id, 'partner' + ids.length + '@example.org']);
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

it('5.5 — адрес для чека не может быть служебным логином или списком получателей', () => {
  expect(receiptEmail('  Owner+billing@example.org  ')).toBe('Owner+billing@example.org');
  for (const raw of ['', null, '123', 'name@staff.bron.local', 'id@ACCESS.BRON.LOCAL',
    'test@domain', 'bad..name@example.org', 'name@.org', 'a@b.ru,b@c.ru', 'a@b.ru\nb@c.ru',
    'x'.repeat(65) + '@example.org', 'a@-mail.org', 'a@foo..org', 'a@@b.org']) {
    expect(receiptEmail(raw)).toBeUndefined();
  }
});

it('5.5 — без email в карточке не подставляем телефон или старый профиль и не резервируем счёт', async () => {
  const partnerId = ids[0];
  const config = { ...pilot(), profiles: [{ partnerId, phone: '79990000009', email: 'old@example.org' }] };
  const update = (value: string | null) => db.admin(
    'update public.partner set contact_email=$2, contact_phone=$3 where id=$1', [partnerId, value, '79990000001']);
  for (const email of [null, '   ', '12345', 'owner@access.bron.local']) {
    await update(email);
    await expect(runRoyaltyCycle(db.db, config, connect)).resolves.toMatchObject({ counts:{ receipt_review:1 } });
  }
  expect(connect).not.toHaveBeenCalled();
  await update('partner1@example.org');
  await expect(runRoyaltyCycle(db.db, config, async (profile:{partnerId:string}) => {
    await update('changed@example.org');
    return connect(profile);
  })).resolves.toMatchObject({counts:{receipt_review:1}});
  expect(await db.admin('select id from app_private.royalty_invoice')).toEqual([]);
  await update('partner1@example.org');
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

it('5.5 — одноразовый счёт учитывается один раз только после сверки связанного платежа', async () => {
  const partnerId = ids[2];
  await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    select partner_id,id,app_private.current_month()-1,'RUB',100000 from public.location where partner_id=$1`, [partnerId]);
  const config = { ...pilot(), profiles: [{ partnerId, mode: 'full_payment', email: 'billing@example.org' }] };
  const shop = { account_id: '42', test: false, status: 'enabled', payment_methods: ['bank_card'],
    fiscalization: { enabled: true, provider: 'business_ru' } };
  const captured = new Date().toISOString();
  const link = 'https://yookassa.ru/my/i/fixture/a';
  const amount = { value: '70.00', currency: 'RUB' };
  const posts: string[] = [];
  let state = 'pending';
  let requestId = '';
  let expiry = '';
  let invoiceOverride: Record<string, unknown> = {};
  let override: Record<string, unknown> = {};
  const request = async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/v3/me') return Response.json(shop);
    if (path === '/v3/invoices') {
      posts.push(String(init.body));
      requestId = new Headers(init.headers).get('Idempotence-Key')!;
      expiry = JSON.parse(posts[0]).expires_at;
      if (posts.length === 1) throw new Error('timeout');
    }
    const metadata = { purpose: 'bron_royalty_checkout', request_id: requestId };
    if (path === '/v3/invoices' || path === '/v3/invoices/in-fixture') {
      return Response.json({ id: 'in-fixture', status: state, metadata, cart: [{ quantity: 1, price: amount, discount_price: amount }],
        expires_at: expiry, delivery_method: { type: 'self', url: link },
        payment_details: state === 'succeeded' ? { id: 'p-fixture', status: state } : undefined, ...invoiceOverride });
    }
    if (path !== '/v3/payments/p-fixture' || init.method !== 'GET') throw new Error('Неожиданный запрос');
    return Response.json({ id: 'p-fixture', invoice_details: { id: 'in-fixture' }, amount, metadata,
      test: false, recipient: shop, status: 'succeeded', paid: true, captured_at: captured,
      receipt_registration: 'succeeded', ...override });
  };
  const invoices = (receiptProfile: object) => connectRoyaltyInvoices({ shopId: '42', secret: 'live_fixture', request, receiptProfile });
  const run = () => runRoyaltyCycle(db.db, config, invoices);
  await expect(run()).resolves.toMatchObject({ counts: { issue_error: 1 } });
  const [reservation] = await db.admin<{at:string}>(
    "select expires_at - interval '20 minutes' as at from app_private.royalty_invoice where partner_id=$1", [partnerId]);
  expect(Date.parse(expiry) - new Date(reservation.at).getTime()).toBe(30 * 24 * 60 * 60 * 1000);
  await expect(run()).resolves.toMatchObject({ counts: { pending: 1 } });
  expect(posts).toEqual([posts[0],posts[0]]);
  expect(JSON.parse(posts[0]).payment_data.receipt.customer).toEqual({ email:'partner3@example.org' });
  expect(posts[0]).not.toContain('billing@example.org');
  expect(JSON.parse(posts[0])).toMatchObject({ delivery_method_data: { type:'self' },
    metadata: { request_id:requestId }, payment_data: { amount, capture:true, metadata: { request_id:requestId },
      receipt: { customer: { email:'partner3@example.org' }, items:[{ amount, vat_code:7, payment_mode:'full_payment' }] } } });
  const [row] = await db.admin<{id:string}>(`select id,payment_url,provider_reference from app_private.royalty_invoice where partner_id=$1`,[partnerId]);
  expect(row).toMatchObject({ id:requestId, payment_url:link, provider_reference:'invoice:in-fixture' });
  await db.admin('update public.partner set contact_email=null where id=$1',[partnerId]);
  await db.admin('delete from app_private.royalty_invoice_pilot where partner_id=$1',[partnerId]);
  await expect(run()).resolves.toMatchObject({ counts: { pending: 1 } });
  state = 'succeeded';
  const payments = () => db.admin('select amount_minor::text from public.royalty_payment where partner_id=$1',[partnerId]);
  for (invoiceOverride of [{ id:'another' }, { metadata:{} }, { cart:[{ quantity:2, price:amount }] },
    { cart:[{ quantity:1, price:amount, discount_price:{ ...amount, value:'69.99' } }] },
    { cart:[{ quantity:1, price:amount, discount_price:{ ...amount, currency:'USD' } }] },
    { cart:[{ quantity:1, price:{...amount, currency:'USD'} }] }, { payment_details:{id:'p-fixture',status:'pending'} }]) {
    await expect(run()).resolves.toMatchObject({ counts:{ sync_error:1 } });
    expect(await payments()).toEqual([]);
  }
  invoiceOverride = {};
  for (override of [{ invoice_details:{id:'other'} }, { metadata:{} }, { recipient:{account_id:'other'} },
    { amount:{...amount,value:'71.00'} }, { paid:false }, { test:true }, { status:'canceled' }]) {
    await expect(run()).resolves.toMatchObject({ counts:{ sync_error:1 } });
    expect(await payments()).toEqual([]);
  }
  override = {};
  await expect(run()).resolves.toMatchObject({counts:{paid:1,receipt_succeeded:1}});
  await expect(syncRoyaltyCheckout(db.db,await invoices({}),row.id)).resolves.toMatchObject({status:'paid'});
  expect(await payments()).toEqual([{amount_minor:'7000'}]);
  expect(await db.admin('select status,provider_reference,provider_payment_id,payment_url from app_private.royalty_invoice where id=$1',[row.id]))
    .toEqual([{status:'paid',provider_reference:'invoice:in-fixture',provider_payment_id:'p-fixture',payment_url:null}]);
  expect(posts).toHaveLength(2);
});

it('5.5 — отказ API счетов не создаёт прямой платёж, контакт обязателен', async () => {
  const calls: string[] = [];
  const request = async (url: string) => {
    calls.push(new URL(url).pathname);
    if (url.endsWith('/me')) return Response.json({ account_id:'42', test:false, status:'enabled',
      payment_methods:['bank_card'], fiscalization:{enabled:true,provider:'business_ru'} });
    return new Response(null,{status:403});
  };
  const create = (email?: string) => connectRoyaltyInvoices({shopId:'42',secret:'live_fixture',request,
    receiptProfile:{partnerId:ids[1],month,mode:'full_payment',email}});
  const operation = { partnerId:ids[1],month,requestId:ids[0],amountMinor:'100',expiresAt:new Date(Date.now()+3600000).toISOString() };
  await expect((await create()).checkout(operation)).rejects.toThrow('чека');
  const provider = await create('billing@example.org');
  await expect(provider.checkout({...operation,partnerId:ids[2]})).rejects.toThrow('чека');
  await expect(provider.checkout(operation)).rejects.toThrow('403');
  expect(calls).toEqual(['/v3/me','/v3/me','/v3/invoices']);
});

it('5.5 — одновременный запуск для десяти участников без пилотной оплаты, два исключения', async () => {
  const local = await createTestDb({ users: false });
  try {
    const partners: string[] = [];
    for (let n = 0; n < 12; n++) {
      const [{id}] = await local.admin<{id:string}>(`insert into public.partner(code,name,country,currency,contact_email)
        values ($1,$1,'RU','RUB',$2) returning id`, ['AUTO'+n, 'billing'+n+'@example.org']);
      partners.push(id);
      const [point] = await local.admin<{id:string}>(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
        values ($1,$1,$2,'Мурманск','Europe/Moscow','RUB',app_private.current_month()-1) returning id`, ['AUTO'+n,id]);
      await local.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
        values ($1,$2,app_private.current_month()-1,'RUB',100000)`, [id,point.id]);
      if (n !== 11) await local.admin('insert into app_private.royalty_invoice_pilot(partner_id,starts_month) values ($1,$2)',
        [id,month+'-01']);
    }
    const group = partners.slice(0,10);
    const profiles = group.map(partnerId => ({partnerId,mode:'full_payment'}));
    const cfg = {mode:'automatic',profiles};
    const issued = new Set<string>();
    const open = async (profile:{partnerId?:string,email?:string}) => ({
      checkout: async ({paymentId,requestId,partnerId}:{paymentId?:string,requestId:string,partnerId:string}) => {
        if (paymentId) return {id:paymentId,status:'pending'};
        expect(group).toContain(partnerId);
        expect(profile.partnerId).toBe(partnerId);
        expect(profile.email).toBe('billing'+partners.indexOf(partnerId)+'@example.org');
        issued.add(partnerId);
        return {id:requestId,status:'pending',payment_url:'https://yookassa.ru/my/i/fixture/a'};
      },
    });
    for (const invalid of [[],[...profiles,profiles[0]],[{partnerId:group[0]}]]) {
      await expect(runRoyaltyCycle(local.db,{...cfg,profiles:invalid},open)).resolves.toMatchObject({mode:'sync_only'});
    }
    await local.admin('update app_private.royalty_invoice_pilot set starts_month=app_private.current_month()');
    await expect(runRoyaltyCycle(local.db,cfg,open)).resolves.toMatchObject({counts:{not_started:11}});
    expect(issued.size).toBe(0);
    await local.admin('update app_private.royalty_invoice_pilot set starts_month=$1',[month+'-01']);
    // One excluded partner has enrollment only, the other only a profile.
    const extra = {partnerId:partners[11],mode:'full_payment'};
    const first = await runRoyaltyCycle(local.db,{...cfg,profiles:[...profiles,extra]},open);
    expect(first).toMatchObject({mode:'automatic',counts:{pending:10,review:1,outside_pilot:1}});
    expect(issued).toEqual(new Set(group));
    await runRoyaltyCycle(local.db,cfg,open);
    expect(await local.admin('select id from app_private.royalty_invoice')).toHaveLength(10);
    expect(await local.admin('select id from public.royalty_payment where partner_id=any($1::uuid[])',[partners])).toHaveLength(0);
  } finally { await local.db.close(); }
},180000);
