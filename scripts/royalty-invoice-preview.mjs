import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';
import { loadEnv, need } from './env.mjs';

export async function previewRoyaltyInvoice(db, partnerId, month) {
  if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(partnerId ?? '')) {
    throw new Error('Параметр --partner должен содержать UUID франчайзи');
  }
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month ?? '')) {
    throw new Error('Параметр --month должен быть в формате ГГГГ-ММ');
  }
  const { rows: [balance] } = await db.query(`
    select p.id as partner_id, p.currency, p.status, p.is_demo,
           $2::date < app_private.current_month() as closed_month,
           l.accrued_minor::text, l.manual_minor::text, l.paid_minor::text, l.debt_minor::text
    from public.partner p
    left join lateral (
      select * from app_private.royalty_ledger(p.id) where month = $2::date and not is_open
    ) l on true
    where p.id = $1::uuid
  `, [partnerId, `${month}-01`]);

  if (!balance) throw new Error('Франчайзи не найден');
  if (!balance.closed_month) throw new Error('Для сверки выберите завершившийся месяц');
  if (balance.status !== 'active' || balance.is_demo) throw new Error('Франчайзи не участвует в сверке для пилота');
  if (balance.currency !== 'RUB') throw new Error('Для пилота нужна сумма в рублях');

  return {
    partner_id: balance.partner_id,
    month,
    currency: balance.currency,
    accrued_minor: balance.accrued_minor,
    manual_minor: balance.manual_minor,
    paid_minor: balance.paid_minor,
    debt_minor: balance.debt_minor,
    amount_minor: balance.debt_minor !== null && BigInt(balance.debt_minor) > 0n ? balance.debt_minor : null,
  };
}

async function main() {
  const { values } = parseArgs({ options: { partner: { type: 'string' }, month: { type: 'string' } } });
  loadEnv();
  const db = new pg.Client({
    ...databaseConfig(need('TARGET_DATABASE_URL')),
    application_name: 'bron-royalty-invoice-preview',
    statement_timeout: 15_000,
  });
  try {
    await db.connect();
    await db.query('begin read only');
    const preview = await previewRoyaltyInvoice(db, values.partner, values.month);
    await db.query('commit');
    console.log(JSON.stringify(preview));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.code ? 'Не удалось прочитать расчёт роялти из PostgreSQL' : error.message);
    process.exitCode = 1;
  });
}
