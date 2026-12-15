import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error — общий модуль на JS без деклараций типов
import { previewRoyaltyInvoice } from '../../scripts/royalty-invoice-preview.mjs';

let db: TestDb;
let partner: string;
const month = '2025-08';

beforeAll(async () => {
  db = await createTestDb();
  [{ id: partner }] = await db.admin<{ id: string }>(`
    insert into public.partner(code,name,country,currency,royalty_extra_holidays)
    values ('INVOICE-TEST','Для проверки расчёта','RU','RUB',array[daterange('2025-08-01','2025-08-02')]) returning id
  `);
  await db.admin(`insert into public.location(code,name,partner_id,city,timezone,currency)
    values ('INVOICE-1','Первая точка',$1,'Мурманск','Europe/Moscow','RUB'),
           ('INVOICE-2','Вторая точка',$1,'Мурманск','Europe/Moscow','RUB')`, [partner]);
  await db.admin(`insert into public.daily_revenue(location_id,partner_id,day,currency,cash_minor)
    select l.id,l.partner_id,v.day,l.currency,v.amount
    from public.location l join (values
      ('INVOICE-1',date '2025-08-01',95000),
      ('INVOICE-1',date '2025-08-02',150000),
      ('INVOICE-2',date '2025-08-02',50000),
      ('INVOICE-2',date '2025-09-01',300000)
    ) v(code,day,amount) on v.code=l.code where l.partner_id=$1`, [partner]);
  await db.admin(`insert into public.royalty_manual(partner_id,month,amount_minor,note,kind) values
    ($1,date '2025-08-01',2000,'За август','correction'),
    ($1,null,21000,'Без даты','past_debt')`, [partner]);
  await db.admin(`insert into public.royalty_payment(partner_id,month,amount_minor)
    values ($1,date '2025-08-01',5000)`, [partner]);
}, 180_000);

afterAll(async () => db?.db.close());

it('5.1–5.3: сверяет месячный остаток с каникулами, корректировкой и частичной оплатой', async () => {
  await expect(previewRoyaltyInvoice(db.db, partner, month)).resolves.toMatchObject({
    partner_id: partner, month, currency: 'RUB', accrued_minor: '14000', manual_minor: '2000',
    paid_minor: '5000', debt_minor: '11000', amount_minor: '11000',
  });
  await expect(previewRoyaltyInvoice(db.db, partner, '2025-07')).resolves.toMatchObject({ debt_minor: null, amount_minor: null });
  await expect(previewRoyaltyInvoice(db.db, partner, '2025-09')).resolves.toMatchObject({ debt_minor: '21000', amount_minor: '21000' });
});

it('5.2: не предлагает сумму после полной оплаты или при переплате', async () => {
  await db.db.transaction(async tx => {
    await tx.query(`insert into public.royalty_payment(partner_id,month,amount_minor) values ($1,date '2025-08-01',11000)`, [partner]);
    await expect(previewRoyaltyInvoice(tx, partner, month)).resolves.toMatchObject({ debt_minor: '0', amount_minor: null });
    await tx.query(`insert into public.royalty_payment(partner_id,month,amount_minor) values ($1,date '2025-08-01',1000)`, [partner]);
    await expect(previewRoyaltyInvoice(tx, partner, month)).resolves.toMatchObject({ debt_minor: '-1000', amount_minor: null });
    await tx.rollback();
  });
});

it('ограничивает сверку закрытым периодом и действующим франчайзи в рублях', async () => {
  const [{ current }] = await db.admin<{ current: string }>("select to_char(app_private.current_month(), 'YYYY-MM') as current");
  const [{ id: foreign }] = await db.admin<{ id: string }>("select id from public.partner where code='BETA'");
  const [{ id: demo }] = await db.admin<{ id: string }>("select id from public.partner where code='ALPHA'");
  await expect(previewRoyaltyInvoice(db.db, partner, current)).rejects.toThrow('завершившийся месяц');
  await expect(previewRoyaltyInvoice(db.db, demo, month)).rejects.toThrow('не участвует');
  await db.db.transaction(async tx => {
    await tx.query('update public.partner set is_demo=false where id=$1', [foreign]);
    await expect(previewRoyaltyInvoice(tx, foreign, month)).rejects.toThrow('сумма в рублях');
    await tx.query("update public.partner set status='suspended' where id=$1", [partner]);
    await expect(previewRoyaltyInvoice(tx, partner, month)).rejects.toThrow('не участвует');
    await tx.rollback();
  });
});
