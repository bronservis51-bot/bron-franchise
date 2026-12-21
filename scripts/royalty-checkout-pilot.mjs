import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';
import { loadEnv, need } from './env.mjs';
import { syncRoyaltyCheckout } from './royalty-checkout-sync.mjs';
import { previewRoyaltyInvoice } from './royalty-invoice-preview.mjs';
import { connectRoyaltyInvoices } from './yookassa-royalty-invoice.mjs';
import { pilotReceiptProfile } from './yookassa-checkout.mjs';

export async function runRoyaltyCheckoutPilot(db, partnerId, month, provider, expectedAmount) {
  const preview = await previewRoyaltyInvoice(db, partnerId, month);
  const period = `${month}-01`;
  const params = [partnerId, period];
  const { rows: [scope] } = await db.query(`
    select exists (select 1 from app_private.royalty_invoice_pilot where partner_id=$1 and starts_month<=$2) as enrolled,
           i.id, i.status, i.provider_reference, i.expires_at > now() as within_window
    from (select 1) scope
    left join app_private.royalty_invoice i on i.partner_id=$1 and i.month=$2
  `, params);
  if (!provider) return { ...preview, enrolled: scope.enrolled, invoice_status: scope.status };

  // Settle already issued links even after opting the participant out.
  if (scope.status === 'pending') return syncRoyaltyCheckout(db, provider, scope.id);
  if (!scope.enrolled) return { status: 'outside_pilot' };
  if (!preview.ready_to_issue) return { status: 'not_ready' };
  if (scope.status === 'paid' || (scope.status === 'preparing' && !scope.within_window)) return { status: 'review' };
  if (provider.canCreate === false) return { status: 'shop_settings_review' };
  if (provider.matchesReceipt && !provider.matchesReceipt(partnerId, month)) return { status: 'receipt_review' };
  // Serialize the last balance check with manual payments, but never hold
  // a database transaction open while contacting the payment provider.
  await db.query('begin');
  let invoice;
  try {
    await db.query('select app_private.royalty_month_lock($1,$2)', params);
    const latest = await previewRoyaltyInvoice(db, partnerId, month);
    if (!latest.ready_to_issue || latest.amount_minor !== preview.amount_minor ||
        (expectedAmount !== undefined && expectedAmount !== latest.amount_minor)) {
      await db.query('rollback');
      return { status: 'review' };
    }
    if (scope.status === 'canceled') {
      // The old payment is confirmed canceled. Renew with a distinct idempotency key.
      await db.query(`
        update app_private.royalty_invoice i
          set status='preparing', amount_minor=$3, checkout_request_id=gen_random_uuid(),
              provider_reference=null, expires_at=now()+interval '20 minutes'
        where i.partner_id=$1 and i.month=$2 and i.status='canceled' and i.provider_reference=$4
          and i.expires_at<=now()
          and exists (select 1 from app_private.royalty_invoice_pilot where partner_id=i.partner_id and starts_month<=i.month)
      `, [...params, preview.amount_minor, scope.provider_reference]);
    } else if (!scope.id) {
      await db.query(`
        insert into app_private.royalty_invoice(partner_id,month,amount_minor,expires_at)
        select $1, $2, $3, now()+interval '20 minutes' from app_private.royalty_invoice_pilot
        where partner_id=$1 and starts_month<=$2 on conflict (partner_id,month) do nothing
      `, [...params, preview.amount_minor]);
    }

    const { rows } = await db.query(`
      select id, amount_minor::text, expires_at + interval '23 hours 40 minutes' as invoice_expiry,
             coalesce(checkout_request_id,id) as request_id
      from app_private.royalty_invoice i
      where i.partner_id=$1 and i.month=$2 and i.status='preparing' and i.expires_at>now()
        and exists (select 1 from app_private.royalty_invoice_pilot where partner_id=i.partner_id and starts_month<=i.month)
    `, params);
    invoice = rows[0];
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
  if (!invoice) return { status: 'waiting' };
  if (invoice.amount_minor !== preview.amount_minor) return { status: 'review' };

  // A retry must reuse both the request key and the original 24-hour expiry.
  const payment = await provider.checkout({
    partnerId, month, amountMinor: invoice.amount_minor, requestId: invoice.request_id,
    expiresAt: new Date(invoice.invoice_expiry).toISOString(),
  });
  if (payment.status !== 'pending') return syncRoyaltyCheckout(db, provider, invoice.id, payment.id);

  await db.query(`
    update app_private.royalty_invoice set status='pending', provider_reference=$3, payment_url=$4,
                                          expires_at=least(now()+interval '5 minutes',$5::timestamptz)
    where id=$1 and coalesce(checkout_request_id,id)=$2 and status='preparing'
  `, [invoice.id, invoice.request_id, payment.id, payment.payment_url, payment.expires_at ?? null]);
  return { status: 'pending' };
}

async function main() {
  const { values } = parseArgs({ options: {
    partner: { type: 'string' }, month: { type: 'string' }, run: { type: 'boolean' },
  } });
  loadEnv();
  const db = new pg.Client({
    ...databaseConfig(need('TARGET_DATABASE_URL')),
    application_name: 'bron-royalty-checkout-pilot',
    connectionTimeoutMillis: 15_000,
    statement_timeout: 15_000,
  });
  try {
    await db.connect();
    if (!values.run) await db.query('begin read only');
    const provider = values.run ? await connectRoyaltyInvoices({
      shopId: need('YOOKASSA_LIVE_SHOP_ID'), secret: need('YOOKASSA_LIVE_SECRET'),
      // Always require an explicit receipt setup for this pilot. A missing
      // profile must not switch it to the legacy no-receipt checkout.
      receiptProfile: pilotReceiptProfile(process.env),
    }) : undefined;
    const result = await runRoyaltyCheckoutPilot(db, values.partner, values.month, provider);
    if (!values.run) await db.query('commit');
    console.log(JSON.stringify(result));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.code ? 'Не удалось прочитать или обновить счёт роялти в PostgreSQL' : error.message);
    process.exitCode = 1;
  });
}
