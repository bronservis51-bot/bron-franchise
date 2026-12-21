// Run on the trusted server. Only GET requests are made to MoySklad.
import pg from 'pg';
import { loadEnv, need } from './env.mjs';
import { databaseConfig } from './database-config.mjs';
import { moscowMoment, readMoySkladRows } from './moysklad-pages.mjs';
import { normalizeProfitRows } from './supply-lib.mjs';

async function readReport(token, month, periodTo) {
  const rows = await readMoySkladRows(token, 'report/profit/bycounterparty', {
    momentFrom: `${month}-01 00:00:00`, momentTo: periodTo,
  });
  return normalizeProfitRows(rows);
}

async function storeReport(config, month, periodTo, fetchedAt, rows) {
  const db = new pg.Client({ ...config, statement_timeout: 30_000, query_timeout: 35_000, application_name: 'bron-moysklad-sync' });
  await db.connect();
  try {
    await db.query('begin');
    await db.query('select app_private.supply_store($1,$2::jsonb,$3,$4)', [`${month}-01`, JSON.stringify(rows), fetchedAt, periodTo]);
    await db.query('commit');
  } catch {
    await db.query('rollback');
    throw new Error('Could not store MoySklad report');
  } finally {
    await db.end();
  }
}

loadEnv();
const token = need('MOYSKLAD_READ_TOKEN');
// A delayed run keeps its original observation time and cannot replace a newer snapshot.
const startedAt = new Date();
const moscowNow = moscowMoment(startedAt);
const currentMonth = moscowNow.slice(0, 7);
const [arg, ...extraArgs] = process.argv.slice(2);
const timeweb = arg === '--recent' && extraArgs.length === 1 && extraArgs[0] === '--timeweb';
const month = arg?.startsWith('--month=') ? arg.slice(8) : currentMonth;
if ((extraArgs.length && !timeweb) || (arg && arg !== '--recent' && !arg.startsWith('--month=')) ||
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > currentMonth) {
  throw new Error('Use --month=YYYY-MM or --recent [--timeweb], no future months');
}
const previousMonthEnd = new Date(`${currentMonth}-01T00:00:00Z`);
previousMonthEnd.setUTCDate(0);
const months = arg === '--recent' ? [currentMonth, previousMonthEnd.toISOString().slice(0, 7)] : [month];
const config = timeweb
  ? (await import('./sync-moysklad-purchase-expenses.mjs')).timewebDatabaseConfig()
  : databaseConfig(need(arg === '--recent' ? 'TARGET_DATABASE_URL' : 'DATABASE_URL'));

const failed = [];
for (const selectedMonth of months) {
  const monthEnd = new Date(`${selectedMonth}-01T00:00:00Z`);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const periodTo = selectedMonth === currentMonth ? moscowNow : `${monthEnd.toISOString().slice(0, 10)} 23:59:59`;
  let rows;
  try {
    rows = await readReport(token, selectedMonth, periodTo);
  } catch (error) {
    console.error(`${selectedMonth}: ${error.message}`);
    failed.push(selectedMonth);
    continue;
  }
  try {
    await storeReport(config, selectedMonth, periodTo, startedAt.toISOString(), rows);
    console.log(`Synced ${selectedMonth}: ${rows.length} counterparties, through ${periodTo} MSK, RUB, returns included`);
  } catch {
    console.error(`${selectedMonth}: could not store the MoySklad report`);
    failed.push(selectedMonth);
  }
}
if (failed.length) throw new Error(`MoySklad sync failed: ${failed.join(', ')}`);
