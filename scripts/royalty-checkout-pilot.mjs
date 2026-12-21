import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';
import { loadEnv, need } from './env.mjs';
import { syncRoyaltyCheckout } from './royalty-checkout-sync.mjs';
import { previewRoyaltyInvoice } from './royalty-invoice-preview.mjs';
import { connectRoyaltyInvoices } from './yookassa-royalty-invoice.mjs';
import { pilotReceiptProfile } from './yookassa-checkout.mjs';

// Use only the primary number on this partner's card. Never infer a
// recipient from the logged-in user, an employee or an old profile.
export function receiptPhone(value, country) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!/^\+?[\d\s().-]+$/.test(raw)) return;
  let digits = raw.replace(/\D/g, '');
  if (country === 'RU') {
    if (!raw.startsWith('+')) {
      if (digits.length === 10) digits = '7' + digits;
      else if (/^8\d{10}$/.test(digits)) digits = '7' + digits.slice(1);
    }
    if (!/^7\d{10}$/.test(digits)) return;
  } else if (!raw.startsWith('+')) return;
  if (/^[1-9]\d{9,14}$/.test(digits)) return digits;
}

async function currentPhone(db, params) {
  const { rows: [card] } = await db.query(`
    select p.contact_phone, p.country
    from public.partner p
    left join app_private.royalty_invoice i on i.partner_id=p.id and i.month=$2
    where p.id=$1 and p.status='active' and not p.is_demo and p.currency='RUB'
      and (i.status is distinct from 'preparing' or p.updated_at <= i.expires_at - interval '20 minutes')
  `, params);
  return receiptPhone(card?.contact_phone, card?.country);
}

export async function runRoyaltyCheckoutPilot(db, partnerId, month, connect, expectedAmount) {
  const preview = await previewRoyaltyInvoice(db, partnerId, month);
  const period = `${month}-01`;
  const params = [partnerId, period];
  const { rows: [scope] } = await db.query(`
    select exists (select 1 from app_private.royalty_invoice_pilot where partner_id=$1 and starts_month<=$2) as enrolled,
           i.id, i.status, i.provider_reference, i.expires_at > now() as within_window
    from (select 1) scope
    left join app_private.royalty_invoice i on i.partner_id=$1 and i.month=$2
  `, params);
  if (!connect) return { ...preview, enrolled: scope.enrolled, invoice_status: scope.status };

  // Settle already issued links even after opting the participant out.
  if (scope.status === 'pending') return syncRoyaltyCheckout(db, await connect(), scope.id);
  if (!scope.enrolled) return { status: 'outside_pilot' };
  if (!preview.ready_to_issue) return { status: 'not_ready' };
  if (scope.status === 'paid' || (scope.status === 'preparing' && !scope.within_window)) return { status: 'review' };
  const phone = await currentPhone(db, params);
  if (!phone) return { status: 'receipt_review' };
  const provider = await connect(phone);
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
    // A changed card must not redirect a receipt during lookup or retry.
    if (await currentPhone(db, params) !== phone) {
      await db.query('rollback');
      return { status: 'receipt_review' };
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
      select id, amount_minor::text, expires_at - interval '20 minutes' + interval '720 hours' as invoice_expiry,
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

  // A retry must reuse both the request key and the original 30-day expiry.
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
    const connect = values.run ? phone => connectRoyaltyInvoices({
      shopId: need('YOOKASSA_LIVE_SHOP_ID'), secret: need('YOOKASSA_LIVE_SECRET'),
      receiptProfile: phone ? { ...pilotReceiptProfile(process.env), email: undefined, phone } : {},
    }) : undefined;
    const result = await runRoyaltyCheckoutPilot(db, values.partner, values.month, connect);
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
