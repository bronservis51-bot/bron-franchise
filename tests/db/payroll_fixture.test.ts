import { expect, it } from 'vitest';
import { createTestDb } from './harness';

const demoPointPolicies = `
  select l.code, v.policy, s.active and s.version = v.scheme_version and s.policy = v.policy as template_matches
  from app_private.location_pay_policy_version v
  join public.location l on l.id = v.location_id
  left join app_private.pay_scheme s on s.id = v.scheme_id
  where l.code in ('ALPHA-1', 'ALPHA-2')
  order by l.code`;

it('3.4 seeds explicit point terms for both demo assignments and keeps their pay formula', async () => {
  const { db, admin } = await createTestDb();
  try {
    expect(await admin(demoPointPolicies)).toEqual([
      { code: 'ALPHA-1', policy: { name: 'Демо: фикс + процент', mode: 'legacy', rate_bp: 1500, fee_minor: 100000 }, template_matches: true },
      { code: 'ALPHA-2', policy: { name: 'Демо: фикс + процент', mode: 'legacy', rate_bp: 1500, fee_minor: 100000 }, template_matches: true },
    ]);
    const [closed] = await admin<{ total: number; priced: number }>(`
      select count(*)::int as total,
        count(*) filter (where w.earned_minor = 100000 + (w.total_minor * 1500 + 5000) / 10000)::int as priced
      from public.work_shift w
      join public.location l on l.id = w.location_id
      where l.code = 'ALPHA-1' and w.status = 'closed'`);
    expect(closed.total).toBeGreaterThan(0);
    expect(closed.priced).toBe(closed.total);
  } finally {
    await db.close();
  }
});

it('3.4 keeps the historical payroll fixture on employee terms', async () => {
  const { db, admin } = await createTestDb({ prePointPayroll: true });
  try {
    expect(await admin(demoPointPolicies)).toEqual([]);
  } finally {
    await db.close();
  }
});
