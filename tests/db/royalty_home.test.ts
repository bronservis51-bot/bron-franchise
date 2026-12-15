import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { previewRoyaltyInvoice } from '../../scripts/royalty-invoice-preview.mjs';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const employee = '79000000011@staff.bron.local';
const manager = 'fm@demo.example.com';
const paymentUrl = 'https://yookassa.ru/invoices/fixture';
const home = 'select public.royalty_home() as result';
let db: TestDb;
let partner: string;
let month: string;
let lastDay: string;
let firstPoint: string;
let secondPoint: string;
let thirdPoint: string;

beforeAll(async () => {
  db = await createTestDb();
  const [first, second, third] = await db.admin<{ id: string; partner_id: string }>(
    "select id,partner_id from public.location where code in ('ALPHA-1','ALPHA-2','ALPHA-3') order by code");
  ({ id: firstPoint, partner_id: partner } = first);
  secondPoint = second.id;
  thirdPoint = third.id;
  [{ month, lastDay }] = await db.admin<{ month: string; lastDay: string }>(`select
    (app_private.current_month()-interval '1 month')::date::text as month,
    (app_private.current_month()-1)::text as "lastDay"`);
  await db.admin('update public.partner set is_demo=false where id=$1', [partner]);
  await db.admin('update public.location set opened_on=$2::date-1 where partner_id=$1', [partner, lastDay]);
  await db.admin('delete from public.daily_revenue where partner_id=$1 and day between $2 and $3', [partner, month, lastDay]);
  await db.admin('delete from public.royalty_payment where partner_id=$1 and month=$2', [partner, month]);
  // The old seed includes closed shifts before the fixture's opening date. These
  // dates stay editable in the reporting calendar, so close them with zero reports.
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor)
    select g.location_id,$1,g.day,'RUB',0 from app_private.royalty_revenue_gaps($1,$2) g where g.day < $3::date-1`,
    [partner, month, lastDay]);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor)
    values ($1,$4,$5::date-1,'RUB',3520000), ($2,$4,$5::date-1,'RUB',0), ($3,$4,$5::date-1,'RUB',0)`,
    [firstPoint, secondPoint, thirdPoint, partner, lastDay]);
  await db.as(owner, 'select public.revenue_day_off_set($1,$2,true)', [thirdPoint, lastDay]);
}, 180_000);

afterAll(async () => db?.db.close());

async function task(email = owner) {
  const [row] = await db.as<{ result: unknown }>(email, home);
  return row.result;
}

it('показывает первое действие пилотному франчайзи и считает пропуски по всем точкам', async () => {
  expect(await task()).toBeNull();
  await db.admin('insert into app_private.royalty_invoice_pilot(partner_id,starts_month) values ($1,$2)', [partner, month]);
  expect(await task()).toMatchObject({ state: 'missing', month, missing_days: 2, day: lastDay });
  expect(await task(otherOwner)).toBeNull();
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor) values($1,$2,$3,'RUB',0)`,
    [firstPoint, partner, lastDay]);
  expect(await task()).toEqual({ state: 'missing', month, location_id: secondPoint, day: lastDay, missing_days: 1 });
  await expect(previewRoyaltyInvoice(db.db, partner, month.slice(0,7))).resolves.toMatchObject({
    amount_minor: '246400', missing_days: 1, ready_to_issue: false,
  });
});

it('после последнего дня ждёт счёт и показывает оплату при подтверждённой ссылке', async () => {
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor) values($1,$2,$3,'RUB',0)`,
    [secondPoint, partner, lastDay]);
  expect(await task()).toEqual({ state: 'preparing', month, amount_minor: '246400' });
  await expect(previewRoyaltyInvoice(db.db, partner, month.slice(0,7))).resolves.toMatchObject({
    amount_minor: '246400', missing_days: 0, ready_to_issue: true,
  });
  await db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,status,provider_reference,payment_url,expires_at)
    values($1,$2,246400,'pending','test-invoice',$3,now()+interval '1 day')`, [partner, month, paymentUrl]);
  const payable = { state: 'pay', month, amount_minor: '246400', payment_url: paymentUrl };
  expect(await task()).toMatchObject(payable);
  await db.admin('delete from public.daily_revenue where location_id=$1 and day=$2', [firstPoint, lastDay]);
  expect(await task()).toEqual({ state: 'missing', month, location_id: firstPoint, day: lastDay, missing_days: 1 });
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor) values($1,$2,$3,'RUB',0)`,
    [firstPoint, partner, lastDay]);
  expect(await task()).toMatchObject(payable);
});

it('скрывает ссылку при пересчёте или истечении срока и убирает плашку после подтверждённой оплаты', async () => {
  const [{ id }] = await db.admin<{ id: string }>(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
    values($1,$2,100,'Уточнение после выпуска счёта','correction') returning id`, [partner, month]);
  expect(await task()).toEqual({ state: 'review', month, amount_minor: '246500' });
  await db.admin('delete from public.royalty_manual where id=$1', [id]);
  await db.admin("update app_private.royalty_invoice set expires_at=now()-interval '1 minute' where partner_id=$1 and month=$2", [partner, month]);
  expect(await task()).toEqual({ state: 'review', month, amount_minor: '246400' });
  await expect(db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,expires_at)
    values($1,$2,246400,now()+interval '1 day')`, [partner, month])).rejects.toThrow('duplicate key');
  await db.admin(`update app_private.royalty_invoice set status='paid', payment_url=null, provider_payment_id='verified-paid-fixture', paid_at=now()
    where partner_id=$1 and month=$2`, [partner, month]);
  expect(await task()).toBeNull();
});

it('ограничивает доступ владельцем и проверяет отзыв сессии', async () => {
  await db.expectError(employee, home, 'forbidden');
  await db.expectError(manager, home, 'forbidden');
  await expect(db.as(null, home)).rejects.toThrow('permission denied');
  await expect(db.as(owner, 'select * from app_private.royalty_invoice')).rejects.toThrow('permission denied');
  const user = await db.userId(owner);
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: 'authenticated', session_id: crypto.randomUUID() })]);
    await tx.exec('set local role authenticated');
    await tx.query(home);
  })).rejects.toThrow('unauthenticated');
});
