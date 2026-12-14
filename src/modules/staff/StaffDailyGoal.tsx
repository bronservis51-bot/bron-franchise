import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
import { toBigInt } from '../../platform/money';
import { Field, Money, Select } from '../../ui';
import '../revenue/revenue-plan.css';

interface StaffPointGoal {
  location_id: string;
  location_name: string;
  currency: string;
  day: string;
  working: boolean;
  target_minor: string | null;
  fact_minor: string | null;
  forecast_minor: string | null;
}

export function StaffDailyGoal({ userId, scopeRevision, activePoint }: { userId: string; scopeRevision: number; activePoint?: string }) {
  const { t } = useLocale();
  const [picked, setPicked] = useState<string>();
  const q = useQuery({
    queryKey: ['staff', 'daily-plan', userId, scopeRevision],
    refetchInterval: 120_000,
    queryFn: async () => {
      const session = await captureSession(userId);
      return command<StaffPointGoal[]>('staff_daily_plan', {}, { accessToken: session.access_token });
    },
  });
  const points = Array.isArray(q.data) && !q.isError ? q.data : [];
  const goal = activePoint ? points.find(point => point.location_id === activePoint)
    : points.find(point => point.location_id === picked) ?? points[0];
  if (!goal) return null;
  const target = toBigInt(goal.target_minor);
  const percentage = target > 0n ? Math.min(100, Number(toBigInt(goal.fact_minor) * 100n / target)) : 0;
  return <section className="staff-daily-plan" aria-label={t('План смены', 'Vardiya hedefi')}>
    {!activePoint && points.length === 1 && <div className="daily-plan-location">{goal.location_name}</div>}
    {!activePoint && points.length > 1 && <Field label={t('Точка', 'Şube')}>{id => (
      <Select id={id} value={goal.location_id} onChange={event => setPicked(event.target.value)}>
        {points.map(point => <option key={point.location_id} value={point.location_id}>{point.location_name}</option>)}
      </Select>
    )}</Field>}
    <dl className="daily-plan-metrics">
      <div><dt>{t('План сегодня', 'Bugünkü hedef')}</dt><dd>{goal.working ? <Money minor={goal.target_minor} currency={goal.currency} short strong />
        : t('Выходной', 'Kapalı')}</dd></div>
      <div><dt>{t('Выручка сегодня', 'Bugünkü satış geliri')}</dt><dd>{goal.fact_minor === null ? '—' : <Money minor={goal.fact_minor} currency={goal.currency} short />}</dd></div>
    </dl>
    {target > 0n && <progress max={100} value={percentage} aria-label={t('Выполнение плана на сегодня', 'Bugünkü hedefe ulaşma oranı')} />}
    {goal.forecast_minor === null ? <p className="daily-plan-status">{t('Прогноз пока недоступен', 'Tahmin henüz mevcut değil')}</p>
      : <dl className="daily-plan-metrics"><div><dt>{t('Прогноз месяца', 'Ay tahmini')}</dt>
        <dd><Money minor={goal.forecast_minor} currency={goal.currency} short strong /></dd></div></dl>}
  </section>;
}
