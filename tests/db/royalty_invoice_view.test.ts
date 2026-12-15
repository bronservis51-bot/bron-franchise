import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

const owner = 'alpha.owner@demo.example.com';
const otherOwner = 'beta.owner@demo.example.com';
const employee = '79000000011@staff.bron.local';
const manager = 'fm@demo.example.com';
const paymentUrl = 'https://yookassa.ru/invoices/fixture';
const myReport = 'select public.finance_my($1, null) as result';
let db: TestDb;
let partner: string;
let month: string;
let amount: string;
let point: string;

type Invoice = { month: string; amount_minor: string; status: string; payment_url: string | null };
type FinanceResult = { result: { royalty: { invoices: Invoice[] } | null } };

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  [{ id: point }] = await db.admin<{ id: string }>("select id from public.location where code='ALPHA-1'");
  [{ month, amount }] = await db.admin<{ month: string; amount: string }>(`
    select month::text, debt_minor::text as amount from app_private.royalty_ledger($1)
    where not is_open and debt_minor > 0 and month is not null order by month desc limit 1
  `, [partner]);
  await db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,status,provider_invoice_id,payment_url,expires_at)
    values ($1,$2,$3,'pending','test-invoice',$4,now()+interval '1 day')`, [partner, month, amount, paymentUrl]);
  await db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,expires_at)
    values ($1,$2::date-interval '1 month',2000,now()+interval '1 day')`, [partner, month]);
}, 180_000);

afterAll(async () => db?.db.close());

async function invoiceForOwner() {
  const [row] = await db.as<FinanceResult>(owner, myReport, [month]);
  return row.result.royalty?.invoices[0];
}

it('показывает франчайзи выставленный счёт и ссылку только в сводке его точек', async () => {
  const [mine] = await db.as<FinanceResult>(owner, myReport, [month]);
  expect(mine.result.royalty?.invoices).toHaveLength(1);
  expect(mine.result.royalty?.invoices[0]).toMatchObject({ month, amount_minor: amount, status: 'pending', payment_url: paymentUrl });
  expect(mine.result.royalty?.invoices[0]).not.toHaveProperty('provider_invoice_id');
  const [onePoint] = await db.as<FinanceResult>(owner, 'select public.finance_my($1,$2) as result', [month, point]);
  expect(onePoint.result.royalty).toBeNull();
  const [other] = await db.as<FinanceResult>(otherOwner, myReport, [month]);
  expect(other.result.royalty?.invoices).toEqual([]);
  const [network] = await db.as<FinanceResult>(manager, 'select public.manager_partner_finance($1,$2,null) as result', [partner, month]);
  expect(network.result.royalty?.invoices[0]).toMatchObject({ month, amount_minor: amount, status: 'pending', payment_url: null });
});

it('прекращает показывать ссылку после истечения срока и при изменении остатка', async () => {
  await db.admin("update app_private.royalty_invoice set expires_at=now()-interval '1 minute' where partner_id=$1 and month=$2", [partner, month]);
  try {
    expect(await invoiceForOwner()).toMatchObject({ status: 'expired', payment_url: null });
  } finally {
    await db.admin("update app_private.royalty_invoice set expires_at=now()+interval '1 day' where partner_id=$1 and month=$2", [partner, month]);
  }
  const [{ id }] = await db.admin<{ id: string }>(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
    values($1,$2,100,'Уточнение после выпуска счёта','correction') returning id`, [partner, month]);
  try {
    expect(await invoiceForOwner()).toMatchObject({ status: 'review', amount_minor: amount, payment_url: null });
  } finally {
    await db.admin('delete from public.royalty_manual where id=$1', [id]);
  }
});

it('показывает подтверждённую оплату без ссылки и запрещает повторный счёт за тот же месяц', async () => {
  await expect(db.admin(`insert into app_private.royalty_invoice(partner_id,month,amount_minor,expires_at)
    values($1,$2,$3,now()+interval '1 day')`, [partner, month, amount])).rejects.toThrow('duplicate key');
  await db.admin(`update app_private.royalty_invoice set status='paid', payment_url=null, provider_payment_id='verified-paid-fixture', paid_at=now()
    where partner_id=$1 and month=$2`, [partner, month]);
  expect(await invoiceForOwner()).toMatchObject({ status: 'paid', amount_minor: amount, payment_url: null });
});

it('не раскрывает счета сотруднику, анониму и отозванной сессии', async () => {
  await db.expectError(employee, myReport, 'forbidden', [month]);
  await expect(db.as(null, myReport, [month])).rejects.toThrow('permission denied');
  await expect(db.as(owner, 'select * from app_private.royalty_invoice')).rejects.toThrow('permission denied');
  await expect(db.as(manager, 'select payment_url from app_private.royalty_invoice')).rejects.toThrow('permission denied');
  const user = await db.userId(owner);
  const revoked = crypto.randomUUID();
  await expect(db.db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: 'authenticated', session_id: revoked })]);
    await tx.exec('set local role authenticated');
    await tx.query(myReport, [month]);
  })).rejects.toThrow('unauthenticated');
});
