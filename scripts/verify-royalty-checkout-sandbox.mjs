import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { createDb } from './db-lib.mjs';
import { syncRoyaltyCheckout } from './royalty-checkout-sync.mjs';
import { connectYooKassaSandbox } from './yookassa-invoice-sandbox.mjs';

const { values } = parseArgs({ options: {
  request: { type: 'string' }, payment: { type: 'string' }, amount: { type: 'string' },
} });
if (!values.request || !values.payment || !values.amount) {
  throw new Error('Укажите --request, --payment и --amount для тестовой оплаты');
}

const sandbox = await connectYooKassaSandbox({
  shopId: process.env.YOOKASSA_TEST_SHOP_ID,
  secret: process.env.YOOKASSA_TEST_SECRET,
});
const providerPayment = await sandbox.checkout({ requestId: values.request, paymentId: values.payment, amountMinor: values.amount });
assert.equal(providerPayment.status, 'succeeded', 'ЮKassa должна подтвердить успешную тестовую оплату');

// Test data lives only in this PGlite database. Use the same migrations, ledger
// and authenticated home command as the application.
const db = await createDb({ users: false });
try {
  const { rows: [{ id: partnerId }] } = await db.query(`
    insert into public.partner(code,name,country,currency) values ('QA-ROYALTY-CAPTURE','Тестовый франчайзи','RU','RUB') returning id
  `);
  const { rows: [{ month, day, rate }] } = await db.query(`
    select (app_private.current_month()-interval '1 month')::date::text as month,
      (app_private.current_month()-1)::text as day,
      app_private.rate_bp($1, (app_private.current_month()-interval '1 month')::date) as rate
  `, [partnerId]);
  const { rows: [{ id: pointId }] } = await db.query(`
    insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
    values ('QA-ROYALTY-POINT','Тестовая точка',$1,'Мурманск','Europe/Moscow','RUB',$2) returning id
  `, [partnerId, day]);
  const amount = BigInt(values.amount);
  const revenue = (amount * 10_000n + BigInt(rate) / 2n) / BigInt(rate);
  await db.query(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    values ($1,$2,$3,'RUB',$4)`, [partnerId, pointId, day, revenue.toString()]);
  await db.query('insert into app_private.royalty_invoice_pilot(partner_id,starts_month) values ($1,$2)', [partnerId, month]);

  const { rows: [{ id: userId }] } = await db.query(`
    insert into auth.users(email,raw_user_meta_data,raw_app_meta_data)
    values ('royalty-sandbox@example.invalid','{"full_name":"Тестовый франчайзи"}','{}') returning id
  `);
  await db.query(`insert into public.role_assignment(user_id,role,scope_type,scope_id)
    values($1,'franchisee','partner',$2)`, [userId, partnerId]);

  // The direct sandbox payment succeeded immediately. Model the pre-payment
  // banner with a local fixture URL and the actual verified payment reference.
  await db.query(`insert into app_private.royalty_invoice(id,partner_id,month,amount_minor,status,provider_reference,payment_url,expires_at)
    values($1,$2,$3,$4,'pending',$5,'https://yookassa.ru/invoices/sandbox-fixture',now()+interval '1 hour')`,
  [values.request, partnerId, month, values.amount, providerPayment.id]);

  const royaltyHome = () => db.transaction(async tx => {
    const claims = JSON.stringify({ sub: userId, role: 'authenticated' });
    await tx.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await tx.exec('set local role authenticated');
    return (await tx.query('select public.royalty_home() as task')).rows[0].task;
  });
  const before = await royaltyHome();
  assert.equal(before.state, 'pay');
  assert.equal(before.amount_minor, values.amount);
  const posted = await syncRoyaltyCheckout(db, sandbox, values.request);
  const repeated = await syncRoyaltyCheckout(db, sandbox, values.request);
  assert.equal(posted.status, 'paid');
  assert.deepEqual(repeated, posted);

  const { rows: [entry] } = await db.query(`
    select count(*)::int as count, sum(amount_minor)::text as amount_minor from public.royalty_payment
    where partner_id=$1 and month=$2
  `, [partnerId, month]);
  const { rows: [ledger] } = await db.query(`
    select paid_minor::text, debt_minor::text from app_private.royalty_ledger($1) where month=$2
  `, [partnerId, month]);
  assert.deepEqual(entry, { count: 1, amount_minor: values.amount });
  assert.deepEqual(ledger, { paid_minor: values.amount, debt_minor: '0' });
  const after = await royaltyHome();
  assert.equal(after, null, 'После оплаты плашка должна исчезнуть');

  console.log(JSON.stringify({ provider_status: providerPayment.status, captured_at: providerPayment.paid_at,
    month, ledger, payment_count: entry.count, home_before: before, home_after: after }));
} finally {
  await db.close();
}
