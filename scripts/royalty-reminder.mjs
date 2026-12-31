import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { databaseConfig } from './database-config.mjs';

// Subtract the first two days before truncating to a month. An older
// unpaid period remains due across the month boundary, including January.
export async function reminderState(db, partnerId) {
  const { rows } = await db.query(`
    with scope as (
      select p.id, date_trunc('month', min(app_private.local_today(l.id)) - 2)::date as cutoff
      from public.partner p join public.location l on l.partner_id=p.id
      where p.id=$1 and p.status='active' and not p.is_demo and l.status='active' and not l.is_demo
      group by p.id
      having min(app_private.local_today(l.id)) >= date '2027-01-03'
    ), periods as (
      select g.debt_minor, exists (
        select from app_private.royalty_revenue_gaps(s.id,g.month)
      ) as incomplete
      from scope s cross join lateral app_private.royalty_ledger(s.id) g
      where not g.is_open and g.month < s.cutoff
        and (g.debt_minor > 0 or g.month = (s.cutoff - interval '1 month')::date)
    )
    select case
      when exists (select from periods where debt_minor > 0 and not incomplete) then true
      when exists (select from periods where incomplete) then null
      when not exists (select from periods) and exists (
        select from app_private.royalty_revenue_gaps(scope.id,(scope.cutoff - interval '1 month')::date)
      ) then null
      else false end as enabled
    from scope
  `, [partnerId]);
  return rows[0]?.enabled ?? null;
}

function checkConfig({ login, password, links }) {
  if (typeof login !== 'string' || !login.trim() || typeof password !== 'string' || !password ||
      !Array.isArray(links) || !links.length) throw new Error('Invalid profile');
  const partners = new Set();
  const leaders = new Set();
  for (const { partnerId, leaderId } of links) {
    if (typeof partnerId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(partnerId) ||
        !Number.isSafeInteger(leaderId) || leaderId <= 0 || partners.has(partnerId) || leaders.has(leaderId))
      throw new Error('Invalid mapping');
    partners.add(partnerId);
    leaders.add(leaderId);
  }
  return leaders;
}

function bswork({ login, password }, leaders, request) {
  let token;
  async function call(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await request('https://bswork.pro' + path, {
      method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) throw new Error('BSWork HTTP ' + response.status, { cause: response.status });
    return response.json();
  }
  return {
    async authenticate() {
      token = undefined;
      const { value } = await call('POST', '/Login/AuthLogin', { login, password, save: false });
      const user = value?.resultObject;
      if (value?.result !== 1 || value.isSuccess !== true || user?.role !== 'moderator' ||
          typeof user.token !== 'string' || !user.token.trim()) throw new Error('Moderator access required');
      token = user.token;
    },
    async read() {
      // The response contains private fields. Retain only the permitted flags.
      const { value } = await call('GET', '/Moderator/GetLeader');
      if (!Array.isArray(value)) throw new Error('Invalid leader list');
      const states = new Map();
      for (const row of value) {
        if (!leaders.has(row?.id)) continue;
        if (states.has(row.id) || row.canSetRoyaltyReminder !== true || typeof row.royaltyReminderEnabled !== 'boolean')
          throw new Error('Invalid leader');
        states.set(row.id, row.royaltyReminderEnabled);
      }
      if (states.size !== leaders.size) throw new Error('Incomplete leader list');
      return states;
    },
    async write(id, enabled) {
      if (!leaders.has(id) || typeof enabled !== 'boolean') throw new Error('Invalid reminder');
      const result = await call('PUT', '/Moderator/Leaders/' + id + '/RoyaltyReminder', enabled);
      if (result?.enabled !== enabled) throw new Error('Reminder not confirmed');
    },
  };
}

export async function syncReminders(db, config, { apply = false, request = fetch } = {}) {
  const api = bswork(config, checkConfig(config), request);
  if (typeof apply !== 'boolean') throw new Error('Invalid mode');
  await api.authenticate();
  for (let attempt = 0; ; attempt++) {
    try {
      const counts = { enable: 0, disable: 0, unchanged: 0, review: 0 };
      const changed = new Map();
      const current = await api.read();
      for (const { partnerId, leaderId } of config.links) {
        const enabled = await reminderState(db, partnerId);
        if (enabled === null) { counts.review++; continue; }
        if (current.get(leaderId) === enabled) { counts.unchanged++; continue; }
        if (apply) {
          await api.write(leaderId, enabled);
          changed.set(leaderId, enabled);
        }
        counts[enabled ? 'enable' : 'disable']++;
      }
      if (changed.size) {
        const saved = await api.read();
        for (const [id, enabled] of changed)
          if (saved.get(id) !== enabled) throw new Error('Reminder verification failed');
      }
      return { mode: apply ? 'apply' : 'preview', ...counts };
    } catch (error) {
      if (attempt || error.cause !== 401) throw error;
      await api.authenticate();
      // Start again from current flags and fresh balances, never replay a PUT.
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });
  const read = name => readFileSync(join(process.env.CREDENTIALS_DIRECTORY, name), 'utf8').trim();
  const config = JSON.parse(read('bron-bswork'));
  const db = new pg.Client({
    ...databaseConfig(read('bron-reminder-db')), application_name: 'bron-royalty-reminder',
    options: '-c default_transaction_read_only=on', statement_timeout: 30000,
  });
  try {
    await db.connect();
    const { rows: [lock] } = await db.query("select pg_try_advisory_lock(hashtextextended('bron.royalty.reminder',0)) as acquired");
    if (!lock.acquired) return;
    console.log(JSON.stringify(await syncReminders(db, config, values)));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Сверка напоминаний не завершена. Проверьте доступ, привязки и доступность сервисов.');
    process.exitCode = 1;
  });
}
