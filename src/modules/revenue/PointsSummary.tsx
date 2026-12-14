import { useQueries } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import { useLocale } from '../../platform/locale';
import { formatMoneyShort } from '../../platform/money';
import { Button } from '../../ui';
import { canEditRevenueDay, revenueMonth, type DayRow, type LocationMonth, type MonthDetail } from './api';
import { PlanCard } from './components';
import { RevenuePlanOutlook } from './RevenuePlanOutlook';

const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

export function PointsSummary({ points, month, onPick, onEnter }: {
  points: LocationMonth[]; month: string; onPick: (id: string) => void;
  onEnter?: (point: LocationMonth, detail: MonthDetail, day: string, row?: DayRow) => void;
}) {
  const { t, locale } = useLocale();
  const details = useQueries({ queries: onEnter ? points.map((p) => ({
    queryKey: ['revenue', 'month', p.location_id, month],
    queryFn: () => revenueMonth(p.location_id, month),
    enabled: p.status === 'active' && monthOf(p.today) === month,
  })) : [] });
  const first = points[0];
  if (!first) return null;
  let total: LocationMonth | null = null;
  if (points.every(point => point.currency === first.currency)) {
    const sum = (read: (point: LocationMonth) => number | null) =>
      points.reduce((total, point) => total + Number(read(point) ?? 0), 0);
    const plan = points.every(point => point.plan_minor !== null) ? sum(point => point.plan_minor) : null;
    const fact = sum(point => point.fact_minor);
    total = {
      ...first, month, today: points.find(point => monthOf(point.today) === month)?.today ?? first.today,
      fact_minor: fact, plan_minor: plan, pct: plan ? Math.round((fact * 1000) / plan) / 10 : null,
    };
  }
  return (
    <>
      {total && <PlanCard m={total} locations={points.map(point => point.location_id)} />}
      {!total?.plan_minor && <RevenuePlanOutlook month={month}
        locations={points.filter(point => point.plan_minor).map(point => point.location_id)} combine={false} />}
      <section aria-label={t('Точки', 'Şubeler')}>
        <ul className="point-list">
          {points.map((point, index) => {
            const detail = details[index]?.data;
            const today = detail?.days.find((row) => row.day === detail.today);
            const todayOff = detail?.days_off?.includes(detail.today);
            const pct = Number(point.pct ?? 0);
            return (
              <li key={point.location_id} className="point-row">
                <button type="button" className="point-main" onClick={() => onPick(point.location_id)}>
                  <span className="point-name">{point.location_name}</span>
                  <span className="point-nums"><strong className="num">{formatMoneyShort(point.fact_minor, point.currency, locale)}</strong>
                    <span className="faint">{point.plan_minor ? ` / ${formatMoneyShort(point.plan_minor, point.currency, locale)} · ${pct.toLocaleString(locale)} %` : ''}</span></span>
                  {point.plan_minor ? <span className="point-bar" aria-hidden><span style={{ width: `${Math.min(100, pct)}%` }} /></span> : null}
                </button>
                {onEnter && point.status === 'active' && detail && canEditRevenueDay(detail, detail.today) && monthOf(detail.today) === month && (today
                  ? <button type="button" className="point-today ok" onClick={() => onEnter(point, detail, detail.today, today)}><Check size={15} aria-hidden />{formatMoneyShort(today.total_minor, point.currency, locale)}</button>
                  : todayOff ? <Button size="sm" onClick={() => onEnter(point, detail, detail.today)}>{t('Выходной', 'Kapalı gün')}</Button>
                  : <Button size="sm" variant="primary" onClick={() => onEnter(point, detail, detail.today)}><Plus size={15} aria-hidden />{t('Внести', 'Gelir gir')}</Button>)}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
