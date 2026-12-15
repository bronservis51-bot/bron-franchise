import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin, Target, TrendingUp } from 'lucide-react';
import { captureSession, command } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
import { formatMoneyShort, toBigInt } from '../../platform/money';
import { Field, Money, Select } from '../../ui';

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

function PointName({ name }: { name: string }) {
  return <div className="staff-goal-point"><MapPin size={17} aria-hidden />{name}</div>;
}

export function StaffDailyGoal({ userId, scopeRevision, activePoint, pointName }: {
  userId: string; scopeRevision: number; activePoint?: string; pointName?: string;
}) {
  const { t, locale } = useLocale();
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
  if (!goal) return pointName ? <PointName name={pointName} /> : null;
  const target = toBigInt(goal.target_minor);
  const fact = toBigInt(goal.fact_minor);
  const hasTarget = goal.working && target > 0n;
  const percentage = hasTarget ? Number((fact < target ? fact : target) * 100n / target) : 0;
  const remaining = target - fact;
  const remainingMoney = remaining > 0n ? formatMoneyShort(remaining, goal.currency, locale) : '';

  return <section className="staff-daily-plan" aria-label={t('План смены', 'Vardiya hedefi')}>
    {!activePoint && points.length > 1 ? <Field label={t('Точка', 'Şube')}>{id => (
      <Select id={id} value={goal.location_id} onChange={event => setPicked(event.target.value)}>
        {points.map(point => <option key={point.location_id} value={point.location_id}>{point.location_name}</option>)}
      </Select>
    )}</Field> : <PointName name={goal.location_name} />}
    <div className="staff-goal-feature">
      <dl className="staff-goal-revenue">
        <dt>{t('Выручка сегодня', 'Bugünkü satış geliri')}</dt>
        <dd>{goal.fact_minor === null ? '—' : <Money minor={goal.fact_minor} currency={goal.currency} short strong />}</dd>
      </dl>
      <Target className="staff-goal-icon" size={19} aria-hidden />
      {hasTarget && <progress max={100} value={percentage} aria-label={t('Выполнение плана на сегодня', 'Bugünkü hedefe ulaşma oranı')} />}
      <div className="staff-goal-meter">
        <dl><dt>{t('Цель дня', 'Günlük hedef')}</dt><dd>{goal.working
          ? <Money minor={goal.target_minor} currency={goal.currency} short strong /> : t('Выходной', 'Kapalı')}</dd></dl>
        {hasTarget && goal.fact_minor !== null && <strong>{new Intl.NumberFormat(locale, { style: 'percent' }).format(percentage / 100)}</strong>}
      </div>
      {hasTarget && goal.fact_minor !== null && <p className="staff-goal-remaining">{remaining > 0n
        ? t(`До цели ${remainingMoney}`, `Hedefe ${remainingMoney} kaldı`) : t('Цель выполнена', 'Hedefe ulaşıldı')}</p>}
    </div>
    <dl className="staff-goal-forecast">
      <dt><TrendingUp size={18} aria-hidden />{t('Прогноз месяца', 'Ay tahmini')}</dt>
      <dd>{goal.forecast_minor === null ? t('Пока недоступен', 'Henüz mevcut değil')
        : <Money minor={goal.forecast_minor} currency={goal.currency} short strong />}</dd>
    </dl>
  </section>;
}
