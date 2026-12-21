import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';
import { loadEnv, need } from './env.mjs';
import { syncRoyaltyCheckout } from './royalty-checkout-sync.mjs';
import { previewRoyaltyInvoice } from './royalty-invoice-preview.mjs';
import { connectRoyaltyInvoices } from './yookassa-royalty-invoice.mjs';
import { pilotReceiptProfile } from './yookassa-checkout.mjs';

// Only the primary partner contact can receive the receipt. Account aliases
// for phone/short logins are not mailboxes, even if pasted into the card.
export function receiptEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  if (email.length > 254 || /\.local$/i.test(email)) return;
  const [local, domain, extra] = email.split('@');
  if (extra !== undefined || !domain?.includes('.') || !local || local.length > 64 ||
      /[\s,;<>():\[\]"\\\x00-\x1f\x7f]/.test(email) || /^\.|\.\.|\.$/.test(local)) return;
  if (domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return email;
}

async function currentEmail(db, params) {
  const { rows: [card] } = await db.query(`
    select p.contact_email
    from public.partner p
    left join app_private.royalty_invoice i on i.partner_id=p.id and i.month=$2
    where p.id=$1 and p.status='active' and not p.is_demo and p.currency='RUB'
      and (i.status is distinct from 'preparing' or p.updated_at <= i.expires_at - interval '20 minutes')
  `, params);
  return receiptEmail(card?.contact_email);
}

async function permission(db, params, amount) {
  const { rows: [s] } = await db.query(`
    select s.revision, s.issue_mode, s.show_payment, i.status,
      s.approval is not null and s.approved_month=$2 and s.approved_minor=$3 and
        (i.status='preparing' or s.approval is distinct from i.approval) as requested
    from app_private.royalty_invoice_pilot s
    left join app_private.royalty_invoice i on i.partner_id=s.partner_id and i.month=$2
    where s.partner_id=$1 and s.starts_month<=$2
  `, [...params, amount]);
  if (!s || !s.show_payment || s.issue_mode === 'paused') return { status: 'paused' };
  if (s.issue_mode === 'manual' && !s.requested) return { status: 'manual' };
  return { revision: s.revision };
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
  const before = await permission(db, params, preview.amount_minor);
  if (before.status) return before;
  const email = await currentEmail(db, params);
  if (!email) return { status: 'receipt_review' };
  const provider = await connect(email);
  if (provider.canCreate === false) return { status: 'shop_settings_review' };
  if (provider.matchesReceipt && !provider.matchesReceipt(partnerId, month)) return { status: 'receipt_review' };
  // Serialize the last balance check with manual payments, but never hold
  // a database transaction open while contacting the payment provider.
  await db.query('begin');
  let invoice;
  try {
    await db.query("select pg_advisory_xact_lock(hashtextextended('billing:'||$1::text,0))", [partnerId]);
    const allowed = await permission(db, params, preview.amount_minor);
    if (allowed.status || before.revision !== allowed.revision) {
      await db.query('rollback');
      return { status: allowed.status ?? 'review' };
    }
    await db.query("select set_config('bron.billing_revision',$1,true)", [String(allowed.revision)]);
    await db.query('select app_private.royalty_month_lock($1,$2)', params);
    const latest = await previewRoyaltyInvoice(db, partnerId, month);
    if (!latest.ready_to_issue || latest.amount_minor !== preview.amount_minor ||
        (expectedAmount !== undefined && expectedAmount !== latest.amount_minor)) {
      await db.query('rollback');
      return { status: 'review' };
    }
    // A changed card must not redirect a receipt during lookup or retry.
    if (await currentEmail(db, params) !== email) {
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
      select id, amount_minor::text, coalesce(valid_until, expires_at - interval '20 minutes' + interval '720 hours') as invoice_expiry,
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

  // A retry must reuse both the request key and the original expiry.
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
    const connect = values.run ? email => connectRoyaltyInvoices({
      shopId: need('YOOKASSA_LIVE_SHOP_ID'), secret: need('YOOKASSA_LIVE_SECRET'),
      receiptProfile: email ? { ...pilotReceiptProfile(process.env), phone: undefined, email } : {},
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
