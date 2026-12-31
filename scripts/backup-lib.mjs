// Логический экспорт и восстановление бизнес-данных (COST-13, OPS-06, AT-15).
// Работает с любым клиентом с методом query(sql, params) → { rows } (node-postgres или PGlite).
// Пользователи переносятся по email: в новой установке их создают заново (seed-users / консоль), id сопоставляются.

/** Таблицы public в порядке зависимостей (циклические ссылки восстанавливаются вторым проходом). */
async function tablesInOrder(db) {
  const tables = (await db.query(`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' order by c.relname`)).rows.map((r) => r.name);
  const fks = (await db.query(`select replace(c.conrelid::regclass::text, 'public.', '') as child, replace(c.confrelid::regclass::text, 'public.', '') as parent,
      bool_and(not a.attnotnull) as nullable
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and n.nspname = 'public' group by 1, 2, c.oid`)).rows;
  const order = [];
  const left = new Set(tables);
  const pending = (t, onlyRequired) => fks.filter((f) => f.child === t && f.parent !== t && left.has(f.parent) && (!onlyRequired || !f.nullable));
  while (left.size) {
    let progressed = false;
    for (const t of [...left]) {
      if (!pending(t, false).length) { order.push(t); left.delete(t); progressed = true; }
    }
    if (!progressed) {
      // Цикл: берём таблицу, у которой незакрытые ссылки только необязательные (восстанавливаются вторым проходом)
      const t = [...left].find((x) => !pending(x, true).length) ?? [...left][0];
      order.push(t);
      left.delete(t);
    }
  }
  return order;
}

/** Private business tables only; command/permission registries are rebuilt by migrations.
 * procurement_* includes shop settings, verified partner configuration, personal price
 * snapshots, immutable order outbox and worker key HASH (never the plaintext key).
 */
async function privateTablesInOrder(db) {
  const tables = (await db.query(`select c.relname as name from pg_class c
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='app_private' and c.relkind='r'
      and (c.relname in ('supply_snapshot','supply_counterparty','operation_receipt','motivation_scheme',
        'purchase_expense_scope','purchase_expense_snapshot','purchase_expense_adjustment','purchase_counterparty_catalog',
        'shift_team_setting','shift_team','shift_team_notice','automatic_pay_basis','shift_pay_correction','shift_correction_notification','month_finance_notice_seen','expense_repeat_schedule','expense_repeat_omission',
        'company_revenue_report','plan_policy','plan_opening_review','learning_config','learning_task','revenue_day_off','partner_launch_task','opening_request','opening_seen','opening_plan','opening_outline','opening_category','opening_product','opening_product_state',
        'royalty_invoice','royalty_invoice_pilot',
        'location_pay_policy_version','staff_location_pay_version',
        'pay_scheme','team_pay_version','employee_pay_version','employee_daily_exit','lead_recontact')
        or c.relname ~ '^(procurement|learning)_[a-z_]+$') order by c.relname`)).rows.map(r => r.name);
  const fks = (await db.query(`select child.relname as child, parent.relname as parent
    from pg_constraint f join pg_class child on child.oid=f.conrelid
    join pg_class parent on parent.oid=f.confrelid
    join pg_namespace cn on cn.oid=child.relnamespace
    join pg_namespace pn on pn.oid=parent.relnamespace
    where f.contype='f' and cn.nspname='app_private' and pn.nspname='app_private'`)).rows;
  const result = [], left = new Set(tables);
  while (left.size) {
    const ready = [...left].filter(t => !fks.some(f => f.child === t && f.parent !== t && left.has(f.parent)));
    if (!ready.length) throw new Error('Циклические зависимости приватных таблиц: требуется отдельный порядок восстановления');
    for (const t of ready) { result.push(t); left.delete(t); }
  }
  return result;
}

async function columns(db, table) {
  return (await db.query(`select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attgenerated <> '' as generated,
      a.attidentity <> '' as identity
    from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`, [table.includes('.') ? table : `public.${table}`])).rows;
}

export async function exportData(db) {
  const tables = await tablesInOrder(db);
  const data = {};
  for (const t of tables) {
    data[t] = (await db.query(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) as rows from public.${JSON.stringify(t)} x`)).rows[0].rows;
  }
  const users = (await db.query(`select u.id, u.email, u.full_name, u.status, u.is_demo from public.app_user u order by u.email`)).rows;
  const migrationTable = (await db.query("select to_regclass('app_private.schema_migration') is not null as present")).rows[0].present;
  const migrations = migrationTable
    ? (await db.query(`select coalesce(jsonb_agg(name order by name), '[]'::jsonb) as m from app_private.schema_migration`)).rows[0].m
    : [];
  const private_tables = {};
  for (const name of await privateTablesInOrder(db)) {
    const row = ['royalty_invoice','purchase_expense_adjustment','company_revenue_report'].includes(name)
      ? "to_jsonb(x) || jsonb_build_object('amount_minor', x.amount_minor::text)" : 'to_jsonb(x)';
    private_tables[name] = (await db.query(`select coalesce(jsonb_agg(${row}), '[]'::jsonb) as rows from app_private.${name} x`)).rows[0].rows;
  }
  const auth_users = (await db.query(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) as rows from auth.users x`)).rows[0].rows;
  return { format: 'bron-backup', version: 1, private_tables, auth_users, exported_at: new Date().toISOString(), migrations, users, tables: data };
}

/**
 * Восстановление в установку с применёнными миграциями и созданными пользователями (по email).
 * Справочники миграций (роли, валюты…) не дублируются: строки с существующим первичным ключом пропускаются.
 */
export async function restoreData(db, dump, { log = () => {}, wipe = false } = {}) {
  if (dump.format !== 'bron-backup') throw new Error('Неизвестный формат резервной копии');
  if (!wipe) throw new Error('Восстановление заменяет бизнес-данные целевой установки: передайте wipe: true (CLI: --confirm-wipe)');
  const current = new Map((await db.query('select id, email from public.app_user')).rows.map((r) => [r.email, r.id]));
  const userMap = new Map();
  const missing = [];
  for (const u of dump.users) {
    if (current.has(u.email)) userMap.set(u.id, current.get(u.email));
    else missing.push(u.email);
  }
  if (missing.length) throw new Error(`В целевой установке нет пользователей: ${missing.join(', ')}. Создайте их (npm run seed:users) и повторите.`);

  // The external sales integration must be paired again after a restore.
  if ((await db.query("select to_regclass('app_private.lead_api_access') is not null as present")).rows[0].present) {
    await db.query('delete from app_private.lead_api_access');
  }

  // Recovery belongs to the target installation. Require new proof after
  // a logical restore and discard any links sent before it.
  const recovery = await db.query("select to_regclass('app_private.manager_recovery_job') is not null as present");
  if (recovery.rows[0].present) {
    await db.query('delete from app_private.manager_recovery_job');
    await db.query(`update app_private.manager_recovery_account set enabled=false,reset_enabled=false,verified_at=null,
      last_confirm_requested_at=null,last_reset_requested_at=null`);
  }

  // Restore profile facts/timestamps too; Auth identity/password migration is separate.
  for (const u of dump.tables.app_user ?? []) {
    const target = userMap.get(u.id);
    if (target) await db.query('update public.app_user set full_name=$1,status=$2,is_demo=$3,created_at=$4,updated_at=$5 where id=$6',
      [u.full_name,u.status,u.is_demo,u.created_at,u.updated_at,target]);
  }
  const userCols = (await db.query(`select replace(c.conrelid::regclass::text, 'public.', '') as tbl, a.attname as col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.confrelid in ('public.app_user'::regclass, 'auth.users'::regclass)`)).rows;
  const isUserCol = (t, c) => userCols.some((x) => x.tbl === t && x.col === c);
  const pk = async (t) => (await db.query(`select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
    where i.indrelid = $1::regclass and i.indisprimary`, [`public.${t}`])).rows.map((r) => r.attname);
  const fkCols = (await db.query(`select replace(conrelid::regclass::text, 'public.', '') as child, replace(confrelid::regclass::text, 'public.', '') as parent, a.attname as col
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey) join pg_namespace n on n.oid = c.connamespace
    where c.contype = 'f' and n.nspname = 'public'`)).rows;

  const order = await tablesInOrder(db);
  // Целевая установка очищается (кроме профилей пользователей, созданных заново): справочники тоже берутся из копии
  const wipeList = order.filter((t) => t !== 'app_user').map((t) => `public.${JSON.stringify(t)}`).join(', ');
  const privateOrder = await privateTablesInOrder(db);
  const privateDump = dump.private_tables ?? {};
  const privateWipe = privateOrder.map(t => `app_private.${JSON.stringify(t)}`).join(', ');
  await db.query(`truncate table ${privateWipe}, ${wipeList} restart identity`);
  // Ссылка откладывается, если указывает на эту же или ещё не восстановленную таблицу (цикл)
  const later = (t, col) => fkCols.some((f) => f.child === t && f.col === col && (f.parent === t || order.indexOf(f.parent) > order.indexOf(t)));
  const deferred = [];
  const inserted = {};
  for (const t of order) {
    const rows = dump.tables[t] ?? [];
    if (t === 'app_user' || !rows.length) continue; // пользователи уже созданы в целевой установке
    const cols = (await columns(db, t)).filter((c) => !c.generated);
    const keys = await pk(t);
    const identity = cols.some((c) => c.identity);
    await db.query(`alter table public.${JSON.stringify(t)} disable trigger user`);
    let n = 0;
    for (const sourceRow of rows) {
      // Pre-tier backups retain their historical individual pay mode.
      const row = t === 'staff_member' && !Object.hasOwn(sourceRow,'use_partner_motivation') ? {...sourceRow,use_partner_motivation:false} : sourceRow;
      const rowCols = cols.filter(c => Object.hasOwn(row,c.name));
      const values = rowCols.map((c) => {
        let v = row[c.name];
        if (v !== null && v !== undefined && isUserCol(t, c.name)) v = userMap.get(v) ?? null;
        // Audit has no actor FK so events survive account removal. Keep those historic IDs.
        if (t === 'audit_event' && c.name === 'actor_id') v = userMap.get(v) ?? v;
        // ссылки на ещё не восстановленные строки (циклы) — вторым проходом
        if (v !== null && v !== undefined && later(t, c.name) && !isUserCol(t, c.name)) {
          deferred.push({ t, keys, row, col: c.name, value: v });
          return null;
        }
        if (c.type === 'bytea' && typeof v === 'string' && /^\\x[0-9a-f]*$/i.test(v)) return Buffer.from(v.slice(2), 'hex');
        if (Array.isArray(v) && c.type.endsWith('[]')) return `{${v.map((x) => (x === null ? 'NULL' : `"${String(x).replace(/["\\]/g, '\\$&')}"`)).join(',')}}`;
        if (v !== null && typeof v === 'object') return JSON.stringify(v);
        return v ?? null;
      });
      const sql = `insert into public.${JSON.stringify(t)} (${rowCols.map((c) => JSON.stringify(c.name)).join(', ')})
        ${identity ? 'overriding system value' : ''} values (${rowCols.map((c, i) => `$${i + 1}::${c.type}`).join(', ')})
        ${keys.length ? `on conflict (${keys.map((k) => JSON.stringify(k)).join(', ')}) do nothing` : ''}`;
      const r = await db.query(sql, values);
      n += r.affectedRows ?? r.rowCount ?? 0;
    }
    await db.query(`alter table public.${JSON.stringify(t)} enable trigger user`);
    inserted[t] = n;
    log(`  ${t}: ${n}/${rows.length}`);
  }
  // второй проход: восстановить отложенные ссылки
  for (const d of deferred) {
    await db.query(`alter table public.${JSON.stringify(d.t)} disable trigger user`);
    await db.query(`update public.${JSON.stringify(d.t)} set ${JSON.stringify(d.col)} = $1 where ${d.keys.map((k, i) => `${JSON.stringify(k)}::text = $${i + 2}`).join(' and ')}`,
      [d.value, ...d.keys.map((k) => String(d.row[k]))]);
    await db.query(`alter table public.${JSON.stringify(d.t)} enable trigger user`);
  }
  // идентификационные последовательности — после максимальных значений
  for (const t of order) {
    for (const c of (await columns(db, t)).filter((x) => x.identity)) {
      await db.query(`select setval(pg_get_serial_sequence('public.${t}', '${c.name}'), greatest((select max(${JSON.stringify(c.name)}) from public.${JSON.stringify(t)}), 1))`);
    }
  }
  for (const name of privateOrder) {
    const cols = (await columns(db, `app_private.${name}`)).filter(c => !c.generated);
    for (const row of privateDump[name] ?? []) {
      const rowCols = cols.filter(c => Object.hasOwn(row,c.name));
      const values = rowCols.map(c => {
        let v = row[c.name] ?? null;
        if (v !== null && isUserCol(`app_private.${name}`, c.name)) v = userMap.get(v) ?? v;
        if (name === 'shift_team') {
          if (c.name === 'members' || c.name === 'former') v = v.map(id => userMap.get(id) ?? id).sort();
          if (c.name === 'issues') v = Object.fromEntries(Object.entries(v).map(([id, reason]) => [userMap.get(id) ?? id, reason]));
        }
        if (c.type === 'bytea' && typeof v === 'string' && /^\\x[0-9a-f]*$/i.test(v)) return Buffer.from(v.slice(2), 'hex');
        if (Array.isArray(v) && c.type.endsWith('[]')) return `{${v.map((x) => (x === null ? 'NULL' : `"${String(x).replace(/["\\]/g, '\\$&')}"`)).join(',')}}`;
        return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
      });
      await db.query(`insert into app_private.${name} (${rowCols.map(c => JSON.stringify(c.name)).join(',')}) ${rowCols.some(c => c.identity) ? 'overriding system value' : ''} values (${rowCols.map((c,i) => `$${i+1}::${c.type}`).join(',')})`,values);
    }
    for (const c of cols.filter(c => c.identity)) {
      await db.query(`select setval(pg_get_serial_sequence('app_private.${name}', '${c.name}'),
        coalesce((select max(${JSON.stringify(c.name)}) from app_private.${name}), 1),
        exists(select 1 from app_private.${name}))`);
    }
  }
  // Older exports predate pay timelines and the per-day guarantee reservation.
  // Rebuild their baselines from restored rows without rewriting accepted shifts.
  const missingHistory = name => privateOrder.includes(name) && !Object.hasOwn(privateDump, name);
  if (missingHistory('team_pay_version')) {
    await db.query(`insert into app_private.team_pay_version(partner_id,effective_from,policy)
      select partner_id,'-infinity',policy from app_private.motivation_scheme`);
  }
  if (missingHistory('employee_pay_version')) {
    await db.query(`insert into app_private.employee_pay_version(employee_id,effective_from,terms)
      select s.user_id,'-infinity',app_private.employee_pay_fields(s) from public.staff_member s`);
  }
  if (missingHistory('employee_daily_exit')) {
    await db.query(`insert into app_private.employee_daily_exit(employee_id,day,location_id)
      select distinct on (employee_id,day) employee_id,day,location_id from public.work_shift where status='closed'
      order by employee_id,day,counts_as_exit desc,closed_at,opened_at,id`);
  }
  return inserted;
}
