import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPin, TrendingUp } from 'lucide-react';
import { captureSession, command } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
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
  if (!goal) return pointName ? <PointName name={pointName} /> : null;
  return <section className="staff-daily-plan" aria-label={t('Выручка и прогноз', 'Ciro ve tahmin')}>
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
    </div>
    <dl className="staff-goal-forecast">
      <dt><TrendingUp size={18} aria-hidden />{t('Прогноз месяца', 'Ay tahmini')}</dt>
      <dd>{goal.forecast_minor === null ? t('Пока недоступен', 'Henüz mevcut değil')
        : <Money minor={goal.forecast_minor} currency={goal.currency} short strong />}</dd>
    </dl>
  </section>;
}
