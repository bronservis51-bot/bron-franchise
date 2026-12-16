import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadEnv, need } from './env.mjs';
import { databaseConfig } from './database-config.mjs';
import { moscowMoment, readMoySkladRows } from './moysklad-pages.mjs';
import { attachPurchaseRates } from './moysklad-cbr-rates.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const moment = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const counterpartyUrl = 'https://api.moysklad.ru/api/remap/1.2/entity/counterparty/';

const isRuble = currency => currency?.isoCode === 'RUB' ||
  (!currency?.isoCode && String(currency?.code) === '643');

function documentInRubles(rate, currencies) {
  if (rate == null) return currencies.defaultRuble;
  const currency = rate.currency;
  if (currency?.isoCode || currency?.code) return isRuble(currency);
  return currencies.rubleReferences.has(currency?.meta?.href);
}

export async function readPurchaseCurrencies(token) {
  const rows = await readMoySkladRows(token, 'entity/currency', {});
  const defaults = rows.filter(r => r.default === true && !r.archived);
  return {
    defaultRuble: defaults.length === 1 && isRuble(defaults[0]),
    rubleReferences: new Set(rows.filter(r => isRuble(r) && r.meta?.href).map(r => r.meta.href)),
  };
}

export async function readPurchaseDocuments(token, scope, through, currencies) {
  if (!uuid.test(scope.counterparty_id) || !date.test(scope.starts_on) || !moment.test(through)) {
    throw new Error('Invalid MoySklad purchase period or counterparty');
  }
  const agent = `${counterpartyUrl}${scope.counterparty_id}`;
  const from = `${scope.starts_on} 00:00:00`;
  if (from > through) return [];
  const query = {
    filter: `agent=${agent};applicable=true;moment>=${from};moment<=${through}`,
    expand: 'rate.currency', order: 'moment,asc;id,asc',
  };
  const result = [];
  for (const kind of ['demand', 'salesreturn']) {
    const rows = await readMoySkladRows(token, `entity/${kind}`, query);
    for (const row of rows) {
      if (!uuid.test(row.id ?? '') || row.applicable !== true || row.agent?.meta?.href !== agent ||
          !documentInRubles(row.rate, currencies) || !Number.isSafeInteger(row.sum) || row.sum < 0 ||
          !moment.test(row.moment ?? '') || row.moment.slice(0, 19) < from || row.moment.slice(0, 19) > through ||
          typeof row.name !== 'string' || row.name.trim().length === 0 || row.name.length > 160) {
        throw new Error(`Invalid or out-of-scope MoySklad ${kind} document; last successful snapshot retained`);
      }
      result.push({ id: row.id, kind, document_number: row.name.trim(),
        document_day: row.moment.slice(0, 10), amount_minor: row.sum });
    }
  }
  return result;
}

export async function collectPurchaseExpenses(token, scopes, fetchedAt) {
  const through = moscowMoment(fetchedAt);
  const currencies = await readPurchaseCurrencies(token);
  const batch = [];
  for (const scope of scopes) {
    const documents = await readPurchaseDocuments(token, scope, through, currencies);
    batch.push({ ...scope, documents });
  }
  await attachPurchaseRates(batch);
  return batch;
}

export async function collectPurchaseCounterparties(token) {
  const rows = await readMoySkladRows(token, 'entity/counterparty', {});
  return rows.map(({ id, name, archived }) => {
    if (!uuid.test(id ?? '') || typeof name !== 'string' || name.trim().length === 0 || name.length > 500) {
      throw new Error('Invalid MoySklad counterparty');
    }
    return { id, name: name.trim(), archived: archived === true };
  });
}

export async function syncPurchaseCounterparties(db, token, fetchedAt = new Date()) {
  const counterparties = await collectPurchaseCounterparties(token);
  await db.query('select app_private.purchase_counterparty_store($1::jsonb,$2)',
    [JSON.stringify(counterparties), fetchedAt.toISOString()]);
  return counterparties.length;
}

export async function syncPurchaseExpenses(db, token, fetchedAt = new Date()) {
  const { rows: scopes } = await db.query(`
    select s.counterparty_id, s.partner_id, s.starts_on::text, p.currency
    from app_private.purchase_expense_scope s join public.partner p on p.id=s.partner_id
    where s.sync_enabled
    order by s.counterparty_id
  `);
  if (!scopes.length) return { scopes: 0, documents: 0, updated: false };
  const batch = await collectPurchaseExpenses(token, scopes, fetchedAt);
  const documents = batch.reduce((total, row) => total + row.documents.length, 0);
  const { rows: [result] } = await db.query('select app_private.purchase_expense_store($1::jsonb,$2) as updated',
    [JSON.stringify(batch), fetchedAt.toISOString()]);
  return { scopes: scopes.length, documents, updated: result.updated };
}

export function timewebDatabaseConfig() {
  const { target_db_id, target_db_image } = JSON.parse(readFileSync('/etc/bron-release/config.json', 'utf8'));
  const [id, image, pid, health] = execFileSync('docker',
    ['inspect', '--format', '{{.Id}} {{.Image}} {{.State.Pid}} {{.State.Health.Status}}', 'supabase-db'],
    { encoding: 'utf8', timeout: 10_000 }).trim().split(/\s+/);
  if (id !== target_db_id || image !== target_db_image || health !== 'healthy' || !/^[1-9]\d*$/.test(pid ?? '')) {
    throw new Error('Выгрузка остановлена: рабочая база Timeweb не прошла проверку');
  }
  const host = `/proc/${pid}/root/var/run/postgresql`;
  if (!statSync(`${host}/.s.PGSQL.5432`).isSocket()) throw new Error('Локальный сокет PostgreSQL недоступен');
  return { host, user: 'supabase_admin', database: 'postgres', ssl: false, connectionTimeoutMillis: 15_000 };
}

async function main() {
  const [arg, ...extra] = process.argv.slice(2);
  if (extra.length || (arg && arg !== '--timeweb')) throw new Error('Допустимый параметр: --timeweb');
  loadEnv();
  const token = need('MOYSKLAD_READ_TOKEN');
  const db = new pg.Client({
    ...(arg === '--timeweb' ? timewebDatabaseConfig() : databaseConfig(need('TARGET_DATABASE_URL'))),
    statement_timeout: 30_000, query_timeout: 35_000, application_name: 'bron-moysklad-purchase-expenses',
  });
  try {
    await db.connect();
    const fetchedAt = new Date();
    const counterparties = await syncPurchaseCounterparties(db, token, fetchedAt);
    console.log(JSON.stringify({ counterparties, ...await syncPurchaseExpenses(db, token, fetchedAt) }));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.code ? `MoySklad purchase expenses: PostgreSQL ${error.code}` : error.message);
    process.exitCode = 1;
  });
}
