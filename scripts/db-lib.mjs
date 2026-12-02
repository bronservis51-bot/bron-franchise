// Общая сборка локальной БД на PGlite: эмуляция Supabase + миграции + seed (ADR-0006).
// Используется тестами, генератором контракта и локальным бэкендом разработки.
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const demoUsers = JSON.parse(readFileSync(join(root, 'supabase/seed/demo-users.json'), 'utf8'));
const pointPayrollCutover = '20261202130005_port_staff_pay_to_points.sql';

export function migrationFiles() {
  const dir = join(root, 'supabase/migrations');
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(dir, f));
}

async function run(db, file, label) {
  try {
    await db.exec(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${label}: ${e.message}${e.detail ? ` (${e.detail})` : ''}`);
  }
}

/** Собирает локальную БД в памяти или в dataDir. Исторический режим доступен только в памяти. */
export async function createDb({ dataDir, seed = true, users = true, onUser, prePointPayroll = false } = {}) {
  if (prePointPayroll && dataDir) throw new Error('Историческая схема оплаты поддерживается только в тестовой БД в памяти');
  const extensions = { pg_trgm, pgcrypto };
  const db = dataDir ? new PGlite(dataDir, { extensions }) : new PGlite({ extensions });
  await run(db, join(root, 'supabase/tests-shim/00_supabase_shim.sql'), 'Эмуляция Supabase');
  for (const file of migrationFiles()) {
    const name = basename(file);
    if (prePointPayroll && name >= pointPayrollCutover) break;
    await run(db, file, `Миграция ${name}`);
  }
  if (seed) {
    await run(db, join(root, 'supabase/seed/seed.sql'), 'Seed');
    if (users) {
      for (const u of demoUsers) {
        const r = await db.query(
          `insert into auth.users(email, raw_user_meta_data, raw_app_meta_data) values ($1, $2, $3) returning id`,
          [u.email, JSON.stringify({ full_name: u.name }), JSON.stringify({ demo_seed: true })],
        );
        if (onUser) await onUser(db, u, r.rows[0].id);
      }
      await run(db, join(root, 'supabase/seed/seed_after_users.sql'), 'Seed после пользователей');
      await db.transaction(async (tx) => {
        if (prePointPayroll) await tx.exec("set local app_private.demo_pre_point_payroll = 'on'");
        await run(tx, join(root, 'supabase/seed/seed_staff.sql'), 'Seed: сотрудники, смены, вопросы');
      });
      await run(db, join(root, 'supabase/seed/seed_kb_videos.sql'), 'Seed: видео в базе знаний');
      await run(db, join(root, 'supabase/seed/seed_kb_structure.sql'), 'Seed: структура базы знаний');
    }
  }
  return db;
}

/** Описание клиентских команд из pg_proc: имена аргументов, типы и форма результата. */
export async function readContract(db) {
  const r = await db.query(`
    select p.proname as name,
      coalesce(p.proargnames[1:p.pronargs], '{}') as args,
      array(select format_type(x, null) from unnest(p.proargtypes) x) as types,
      p.pronargdefaults as defaults,
      case when p.proretset then 'set'
           when t.typname = 'void' then 'void'
           when t.typtype = 'c' then 'single'
           else 'scalar' end as returns
    from app_private.client_command c
    join pg_proc p on p.oid = c.fn
    join pg_type t on t.oid = p.prorettype
    order by p.proname`);
  return r.rows;
}
