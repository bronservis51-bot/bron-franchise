import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';
import { runRoyaltyCheckoutPilot } from './royalty-checkout-pilot.mjs';
import { syncRoyaltyCheckout } from './royalty-checkout-sync.mjs';
import { connectRoyaltyInvoices } from './yookassa-royalty-invoice.mjs';
import { operationId } from './yookassa-checkout.mjs';

// The same earliest unfinished month as royalty_home(). A partner outside
// the pilot is surveyed for the last closed month only, never enrolled here.
export async function royaltyQueue(db) {
  const { rows } = await db.query(`
    with scope as (
      select p.id, s.starts_month, s.revision, count(l.id) as sites,
        (least(app_private.current_month(), min(date_trunc('month', app_private.local_today(l.id))::date))
          - interval '1 month')::date as last_month
      from public.partner p
      left join app_private.royalty_invoice_pilot s on s.partner_id=p.id
      left join public.location l on l.partner_id=p.id
      where p.status='active' and p.currency='RUB' and not p.is_demo
      group by p.id,s.starts_month,s.revision
    )
    select p.id, p.starts_month is not null as enrolled, p.revision,
      to_char(w.month,'YYYY-MM') as month, w.debt_minor::text as amount,
      case when p.sites=0 then 'no_sites'
           when p.starts_month>p.last_month then 'not_started'
           when w.missing then 'missing'
           when w.month is null then 'no_balance'
           when w.status='paid' then 'review'
           else 'ready' end as state
    from scope p
    left join lateral (
      select m.day as month, l.debt_minor, i.status, gap.missing
      from generate_series(coalesce(p.starts_month,p.last_month),p.last_month,interval '1 month') m(day)
      left join app_private.royalty_ledger(p.id) l on l.month=m.day::date and not l.is_open
      left join app_private.royalty_invoice i on i.partner_id=p.id and i.month=m.day::date
      cross join lateral (select exists(
        select from app_private.royalty_revenue_gaps(p.id,m.day::date)
      ) as missing) gap
      where (i.status is distinct from 'paid' or l.debt_minor>0)
        and (l.debt_minor>0 or gap.missing)
      order by m.day limit 1
    ) w on p.sites>0
    order by p.id
  `);
  return rows;
}

// An explicit expansion decision refers to the verified first invoice.
// Do not use any manual payment or a payment that has since been deleted.
async function rolloutVerified(db, config, provider) {
  if (!operationId.test(config.reviewedInvoiceId ?? '')) return false;
  const { rows: [entry] } = await db.query(`
    select i.provider_reference, i.provider_payment_id, coalesce(i.checkout_request_id,i.id) as request_id,
      i.amount_minor::text as amount
    from app_private.royalty_invoice i
    join public.royalty_payment p on p.id=i.royalty_payment_id
      and p.partner_id=i.partner_id and p.month=i.month and p.amount_minor=i.amount_minor
    join public.partner partner on partner.id=i.partner_id and not partner.is_demo and partner.currency='RUB'
    join lateral app_private.royalty_ledger(i.partner_id) l on l.month=i.month and l.debt_minor=0
    where i.id=$1 and i.status='paid'
  `, [config.reviewedInvoiceId]);
  if (!entry) return false;
  const payment = await provider.checkout({
    paymentId: entry.provider_reference, requestId: entry.request_id, amountMinor: entry.amount,
  });
  return (payment.payment_id ?? payment.id) === entry.provider_payment_id &&
    payment.status === 'succeeded' && payment.receipt_registration === 'succeeded';
}

export async function runRoyaltyCycle(db, config, connect) {
  const counts = {};
  const count = key => { counts[key] = (counts[key] ?? 0) + 1; };
  const { rows: pending } = await db.query(`
    select id, partner_id from app_private.royalty_invoice where status='pending' order by id
  `);
  const busy = new Set(pending.map(row => row.partner_id));
  const queue = await royaltyQueue(db);
  if (!config) {
    for (const row of queue) count(busy.has(row.id) ? 'pending' : row.state);
    return { mode: 'preview', partners: queue.length, pending: pending.length, counts };
  }

  // Settle all existing payments even after a profile is withdrawn.
  const reader = pending.length ? await connect({}) : null;
  const record = result => {
    count(result.status);
    if (result.receipt_registration) count('receipt_' + result.receipt_registration);
  };
  for (const invoice of pending) {
    try { record(await syncRoyaltyCheckout(db, reader, invoice.id)); }
    catch { count('sync_error'); }
  }

  if (config.mode === 'sync') return { mode: 'sync_only', counts };
  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  const byPartner = new Map(profiles.map(p => [p?.partnerId, p]));
  const valid = profiles.length > 0 && profiles.length === byPartner.size &&
    profiles.every(p => typeof p?.partnerId === 'string' && operationId.test(p.partnerId));
  const pilot = config.mode === 'pilot' && profiles.length === 1 &&
    typeof config.amountMinor === 'string' && /^[1-9]\d*$/.test(config.amountMinor);
  // Explicit opt-in for the approved group. Both the server profile and
  // enrollment in the database are still required for each new invoice.
  const automatic = config.mode === 'automatic' && profiles.every(p => p?.mode === 'full_payment');
  const network = config.mode === 'network';
  const candidates = queue.some(row => row.enrolled && row.state === 'ready' && !busy.has(row.id) && byPartner.has(row.id));
  if (!valid || (!pilot && !network && !automatic) || (network && candidates &&
      !(await rolloutVerified(db, config, reader ?? await connect({}))))) {
    return { mode: 'sync_only', counts };
  }

  for (const row of queue) {
    if (busy.has(row.id)) continue;
    if (row.state !== 'ready') { count(row.state); continue; }
    if (!row.enrolled) { count('outside_pilot'); continue; }
    // The initial cohort still needs both lists. A manager can explicitly enroll
    // a partner via the audited command, but only in a valid automatic service.
    const profile = byPartner.get(row.id) ??
      (automatic && row.revision > 0 ? { mode: 'full_payment' } : undefined);
    if (!profile || (pilot && (row.month !== config.month || row.amount !== config.amountMinor))) {
      count('review');
      continue;
    }
    try {
      const forCard = email => connect(email
        ? { partnerId: row.id, month: row.month, mode: profile.mode, email }
        : {});
      // Re-read the live ledger immediately before reserving this amount.
      record(await runRoyaltyCheckoutPilot(db, row.id, row.month, forCard, row.amount));
    } catch { count('issue_error'); }
  }
  return { mode: config.mode, counts };
}

async function main() {
  const { values } = parseArgs({ options: { run: { type: 'boolean' } } });
  const dir = process.env.CREDENTIALS_DIRECTORY;
  const read = name => readFileSync(join(dir, name), 'utf8').trim();
  const url = dir ? read('bron-royalty-db') : process.env.TARGET_DATABASE_URL;
  const db = new pg.Client({ ...databaseConfig(url), application_name: 'bron-royalty-cycle', statement_timeout: 30000 });
  try {
    await db.connect();
    if (!values.run) {
      await db.query('begin isolation level repeatable read read only');
      console.log(JSON.stringify(await runRoyaltyCycle(db)));
      await db.query('commit');
      return;
    }
    const { rows: [lock] } = await db.query("select pg_try_advisory_lock(hashtextextended('bron.royalty.cycle',0)) as acquired");
    if (!lock.acquired) return;
    const secret = JSON.parse(read('bron-yookassa'));
    const config = JSON.parse(read('bron-royalty-profiles'));
    const result = await runRoyaltyCycle(db, config, receiptProfile => connectRoyaltyInvoices({
      shopId: secret.YOOKASSA_LIVE_SHOP_ID, secret: secret.YOOKASSA_LIVE_SECRET,
      receiptProfile,
    }));
    console.log(JSON.stringify(result));
    if (result.counts.sync_error || result.counts.issue_error || result.counts.receipt_canceled ||
        result.counts.shop_settings_review || (config.mode !== 'sync' && result.mode === 'sync_only')) process.exitCode = 1;
  } finally {
    await db.end(); // Releases the session lock, including on failure.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Цикл роялти не завершён. Проверьте конфигурацию, подключение к базе и доступность ЮKassa.');
    process.exitCode = 1;
  });
}
