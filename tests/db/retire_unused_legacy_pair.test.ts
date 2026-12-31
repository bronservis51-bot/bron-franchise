import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createTestDb } from './harness';

const sql = readFileSync(new URL('../../supabase/migrations/20261231233000_retire_unused_legacy_pair.sql', import.meta.url), 'utf8');
const owner = 'alpha.owner@demo.example.com';

it('2.4: only the approved pair can be retired, atomically, retaining both audit trails', async () => {
  const d = await createTestDb();
  try {
    const [point] = await d.admin<{id:string;partner_id:string}>("select id,partner_id from location where code='ALPHA-3'");
    const create = async (login:string, manager:boolean) => (await d.as<{id:string}>(owner,
      "select staff_account_create($1,'Продавец',$2,'fixture-password',array[$3::uuid],$4) id",
      [point.partner_id,login,point.id,manager]))[0].id;
    const first = await create('fixture.first',true);
    const second = await create('fixture.second',false);
    const other = await create('fixture.other',false);
    const ids = [first,second];
    for (const id of [...ids,other]) await d.as(owner,'select staff_set_active($1,false)',[id]);
    const [fresh] = await d.as<{id:string}>(owner,
      "select staff_account_create_phone($1,'Продавец','79995551029','fixture-password',array[$2::uuid],false) id",
      [point.partner_id,point.id]);

    const created = Date.UTC(2026,11,30)/1000;
    const closed = created+86400;
    const times = [closed,created,closed+12,created];
    const batch = times.reduce((n,t)=>(n*4294967311n+BigInt(t))%2305843009213693951n,0n);
    const fixture = sql.replace(/batch_key constant numeric := \d+;/, 'batch_key constant numeric := '+batch+';');
    for (const [i,id] of ids.entries()) {
      await d.admin(`update audit_event set at=to_timestamp(case when action='staff.create' then $2::float8 else $3::float8 end)
        where entity_id=$1 and action in ('staff.create','staff.remove','team.active')`,[id,created,times[2*i]]);
    }
    const original = () => d.admin("select * from audit_event where entity_id=any($1) and action<>'staff.retire_unused' order by id",[ids]);
    const audit = await original();
    expect(audit).toHaveLength(4);
    const counts = async () => (await d.admin(`select
      (select count(*)::int from staff_member where user_id=any($1)) staff,
      (select count(*)::int from app_user where id=any($1)) profiles,
      (select count(*)::int from auth.users where id=any($1)) accounts,
      (select count(*)::int from auth.identities where user_id=any($1)) identities,
      (select count(*)::int from role_assignment where user_id=any($1)) assignments`,[ids]))[0];
    const before = await counts();
    expect(before).toEqual({staff:2,profiles:2,accounts:2,identities:2,assignments:3});
    await d.db.exec(sql);
    expect(await counts()).toEqual(before);
    await d.db.exec('create table retained_reference (employee uuid references public.app_user(id))');
    for (const blocker of [
      "update app_user set phone='79995551030' where id=$1",
      "update role_assignment set revoked_at=null where user_id=$1",
      "insert into app_private.employee_daily_exit(employee_id,day,location_id) select user_id,current_date,location_ids[1] from staff_member where user_id=$1",
      "insert into app_private.shift_team(location_id,day,cashier,members,automatic) select location_ids[1],date '2040-01-01',user_id,array[user_id],false from staff_member where user_id=$1",
      "insert into public.work_shift(employee_id,location_id,partner_id,day) select user_id,location_ids[1],partner_id,current_date from staff_member where user_id=$1",
      "insert into retained_reference values ($1)",
      "insert into auth.sessions(user_id) values ($1)",
      "insert into audit_event(actor_id,action,entity_type) values ($1,'fixture.activity','fixture')",
      "insert into audit_event(at,actor_id,action,entity_type,entity_id,partner_id) select at,actor_id,action,entity_type,entity_id,partner_id from audit_event where entity_id=$1 and action='staff.create'",
    ]) {
      await d.db.exec('begin');
      await d.admin(blocker,[second]);
      await d.db.exec(fixture);
      expect(await counts(),blocker).toEqual(before);
      await d.db.exec('rollback');
    }
    await d.db.exec(fixture);
    await d.db.exec(fixture);
    expect(await counts()).toEqual({staff:0,profiles:0,accounts:0,identities:0,assignments:0});
    expect(await original()).toEqual(audit);
    expect(await d.admin("select to_regprocedure('app_private.staff_retire_unused_legacy_pair()') as fn")).toEqual([{fn:null}]);
    expect(await d.admin("select id from audit_event where entity_id=any($1) and action='staff.retire_unused'",[ids])).toHaveLength(2);
    expect(await d.admin('select user_id from staff_member where (user_id=$1 and active) or (user_id=$2 and not active)',[fresh.id,other])).toHaveLength(2);
  } finally { await d.db.close(); }
}, 120000);
