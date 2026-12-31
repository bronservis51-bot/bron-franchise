import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error — серверный модуль на JS
import { reminderState, syncReminders } from '../../scripts/royalty-reminder.mjs';

let db: TestDb;
const clock = (at: string) => db.admin("select set_config('test.royalty_now',$1,false)", [at]);
beforeAll(async () => {
  db = await createTestDb({ users: false });
  await db.db.exec(`
    create or replace function app_private.current_month() returns date language sql stable as $$
      select date_trunc('month',current_setting('test.royalty_now')::timestamptz at time zone 'Europe/Moscow')::date
    $$;
    create or replace function app_private.local_today(p_location uuid) returns date language sql stable as $$
      select (current_setting('test.royalty_now')::timestamptz at time zone timezone)::date
      from public.location where id=p_location
    $$;
  `);
  await clock('2027-01-03 00:00+03');
});
afterAll(async () => db.db.close());

async function partner(code: string) {
  const [{ id }] = await db.admin<{id: string}>(`insert into public.partner(code,name,country,currency)
    values ($1,$1,'RU','RUB') returning id`, [code]);
  const [{ id: site }] = await db.admin<{id: string}>(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
    values ($1,$1,$2,'Тест','Europe/Moscow','RUB','2026-12-30') returning id`, [code,id]);
  await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    select $1,$2,day,'RUB',100000 from generate_series(date '2026-12-30',date '2026-12-31',interval '1 day') day`, [id,site]);
  return id;
}

it('5.1, 5.6 — только с 3-го числа у последней точки, включая смену года и частичную оплату', async () => {
  const id = await partner('DUE');
  const state = () => reminderState(db.db,id);
  await clock('2027-01-02 23:59+03');
  expect(await state()).toBeNull();
  await clock('2027-01-03 00:00+03');
  expect(await state()).toBe(true);
  await db.admin(`insert into public.location(code,name,partner_id,city,timezone,currency,opened_on)
    values ('WEST','WEST',$1,'Тест','Europe/Kaliningrad','RUB','2027-01-01')`,[id]);
  expect(await state()).toBeNull();
  await clock('2027-01-03 01:00+03');
  expect(await state()).toBe(true);
  const pay = (amount: number) => db.admin(`insert into public.royalty_payment(partner_id,month,amount_minor)
    values ($1,'2026-12-01',$2)`,[id,amount]);
  await pay(13999);
  await clock('2027-02-01 01:00+03');
  expect(await state()).toBe(true);
  await pay(1);
  expect(await state()).toBe(false);
  await clock('2027-01-03 00:00+03');
});

it('5.6 — за январь срок наступает 3 февраля, оплаченный декабрь не мешает', async () => {
  const id = await partner('FEB');
  await db.admin("insert into public.royalty_payment(partner_id,month,amount_minor) values ($1,'2026-12-01',14000)",[id]);
  await db.admin(`insert into public.daily_revenue(partner_id,location_id,day,currency,cash_minor)
    select l.partner_id,l.id,d.day,'RUB',100000 from public.location l
    cross join generate_series(date '2027-01-01',date '2027-01-31',interval '1 day') d(day)
    where l.partner_id=$1`,[id]);
  await clock('2027-02-02 23:59+03');
  expect(await reminderState(db.db,id)).toBe(false);
  await clock('2027-02-03 00:00+03');
  expect(await reminderState(db.db,id)).toBe(true);
  await clock('2027-01-03 00:00+03');
});

it('5.1, 5.2, 5.6 — оба вида каникул, окончание среди месяца, открытый и неизвестный период', async () => {
  const id = await partner('HOLIDAY');
  const state = () => reminderState(db.db,id);
  await db.admin(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
    values ($1,null,100,'Без месяца','past_debt'),($1,'2027-01-01',100,'Январь','correction')`, [id]);
  await db.admin("update public.partner set royalty_holiday_from='2026-11-01' where id=$1",[id]);
  expect(await state()).toBe(false);
  await db.admin("update public.partner set royalty_holiday_from='2026-10-31' where id=$1",[id]);
  expect(await state()).toBe(true);
  await db.admin("update public.partner set royalty_extra_holidays=array[daterange('2026-12-31','2027-01-01')] where id=$1",[id]);
  expect(await state()).toBe(false);
});

it('5.2, 5.6 — оплата одного долга не снимает другой, при пропусках нужна сверка', async () => {
  const id = await partner('MULTI');
  await db.admin(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind)
    values ($1,'2026-11-01',100,'Ноябрь','past_debt')`,[id]);
  await db.admin("delete from public.daily_revenue where partner_id=$1 and day='2026-12-30'",[id]);
  expect(await reminderState(db.db,id)).toBe(true);
  await db.admin("insert into public.royalty_payment(partner_id,month,amount_minor) values ($1,'2026-11-01',100)",[id]);
  expect(await reminderState(db.db,id)).toBeNull();
  await db.admin("update public.partner set is_demo=true where id=$1",[id]);
  expect(await reminderState(db.db,id)).toBeNull();
  expect(await reminderState(db.db,crypto.randomUUID())).toBeNull();
});

it('5.6 — только согласованный ID, повтор без записи, отключение после оплаты и повторная сверка', async () => {
  const partnerId = await partner('SYNC');
  const config = { login:'test', password:'fixture', links:[{partnerId,leaderId:9002}] };
  let enabled = false;
  const writes: string[] = [];
  let reads = 0;
  let expired = true;
  const request = async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error');
    if (url === 'https://bswork.pro/Login/AuthLogin') {
      expect(JSON.parse(String(init.body))).toEqual({login:'test',password:'fixture',save:false});
      return Response.json({value:{result:1,isSuccess:true,resultObject:{role:'moderator',token:'fixture'}}});
    }
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture');
    if (url === 'https://bswork.pro/Moderator/GetLeader') {
      if (expired) { expired = false; return new Response(null,{status:401}); }
      reads++;
      return Response.json({ value:[
        {id:9002,name:'Точка',canSetRoyaltyReminder:true,royaltyReminderEnabled:enabled},
        {id:9003,name:'Точка',canSetRoyaltyReminder:true,royaltyReminderEnabled:true},
      ] });
    }
    expect(url).toBe('https://bswork.pro/Moderator/Leaders/9002/RoyaltyReminder');
    expect(init.method).toBe('PUT');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
    writes.push(String(init.body));
    enabled = JSON.parse(String(init.body));
    return Response.json({ enabled });
  };
  const sync = (apply = false) => syncReminders(db.db,config,{apply,request});
  expect(await sync()).toMatchObject({mode:'preview',enable:1});
  expect(writes).toEqual([]);
  expect(await sync(true)).toMatchObject({enable:1});
  expect(await sync(true)).toMatchObject({unchanged:1});
  await db.admin("insert into public.royalty_payment(partner_id,month,amount_minor) values ($1,'2026-12-01',14000)",[partnerId]);
  expect(await sync(true)).toMatchObject({disable:1});
  expect(writes).toEqual(['true','false']);
  expect(reads).toBe(6);
});

it('5.6 — полностью пропущенная выручка, закрытая точка и неактивный партнёр не приводят к записи', async () => {
  const id = await partner('SKIP');
  await db.admin('delete from public.daily_revenue where partner_id=$1',[id]);
  expect(await reminderState(db.db,id)).toBeNull();
  await db.admin("update public.location set status='closed' where partner_id=$1",[id]);
  expect(await reminderState(db.db,id)).toBeNull();
  await db.admin("update public.location set status='active' where partner_id=$1",[id]);
  await db.admin("update public.partner set status='suspended' where id=$1",[id]);
  expect(await reminderState(db.db,id)).toBeNull();
});
