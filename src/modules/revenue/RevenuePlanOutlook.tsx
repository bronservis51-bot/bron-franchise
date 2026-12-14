import { dayLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { formatMoneyShort, sumMinor } from '../../platform/money';
import { Money } from '../../ui';
import { useDailyPlans, type LocationPlan } from './plans';
import './revenue-plan.css';

function PlanDays({ plan }: { plan: LocationPlan }) {
  const { t, locale } = useLocale();
  return <table className="daily-plan-table">
    <thead><tr><th scope="col">{t('День', 'Gün')}</th><th scope="col">{t('План', 'Hedef')}</th><th scope="col">{t('Факт', 'Gerçekleşen')}</th></tr></thead>
    <tbody>{plan.days.filter(day => day.working || day.fact_minor !== null).map(day => (
      <tr key={day.day} data-plan-day={day.day} aria-current={day.day === plan.today ? 'date' : undefined}>
        <th scope="row">{dayLabel(day.day, locale)}</th>
        <td>{day.target_minor === null ? '—' : <Money minor={day.target_minor} currency={plan.currency} short />}</td>
        <td>{day.fact_minor !== null ? <Money minor={day.fact_minor} currency={plan.currency} short />
          : day.day < plan.today ? t('Не внесено', 'Girilmedi') : '—'}</td>
      </tr>
    ))}</tbody>
  </table>;
}

export function RevenuePlanOutlook({ month, locations, combine = true }: { month: string; locations: string[]; combine?: boolean }) {
  const { t, locale } = useLocale();
  const q = useDailyPlans(month, locations);
  const plans = q.data?.filter(plan => plan.plan_minor !== null) ?? [];
  if (!plans.length || q.isError) return null;
  const first = plans[0];
  const current = plans.some(plan => plan.today.startsWith(plan.month.slice(0, 7)));
  const sameCurrency = plans.every(plan => plan.currency === first.currency);
  const wholeScope = plans.length === new Set(locations).size;
  const combined = combine && sameCurrency && wholeScope;
  const forecast = combined && plans.every(plan => plan.forecast_minor !== null) ? sumMinor(plans.map(plan => plan.forecast_minor)) : null;
  const difference = forecast === null ? null : forecast - sumMinor(plans.map(plan => plan.plan_minor));
  return <section className="daily-plan-outlook" aria-label={t('Дневные цели и прогноз', 'Günlük hedefler ve aylık tahmin')}>
    {combined && current && (forecast !== null ? <dl className="daily-plan-metrics">
      <div><dt>{t('Прогноз месяца', 'Ay tahmini')}</dt><dd><Money minor={forecast} currency={first.currency} short strong /></dd></div>
      {difference !== null && <div><dt>{t('Отклонение от плана', 'Hedeften sapma')}</dt>
        <dd className={difference < 0n ? 'danger-text' : undefined}>{difference > 0n && '+'}{formatMoneyShort(difference, first.currency, locale)}</dd></div>}
    </dl> : <p className="daily-plan-status">{t('Прогноз пока недоступен', 'Tahmin henüz mevcut değil')}</p>)}
    {plans.map(plan => <details className="daily-plan-days" key={plan.location_id}>
      <summary><span>{plans.length === 1 && combined ? t('План по дням', 'Günlük hedefler') : plan.location_name}</span>
        {forecast === null && plan.today.startsWith(plan.month.slice(0, 7)) && plan.forecast_minor !== null &&
          <span>{t('Прогноз', 'Tahmin')} <Money minor={plan.forecast_minor} currency={plan.currency} short /></span>}
      </summary>
      {plan.days.some(day => day.working) ? <PlanDays plan={plan} /> : <p className="daily-plan-status">{t('В месяце нет рабочих дней для плана', 'Bu ay için planlanmış çalışma günü yok')}</p>}
    </details>)}
  </section>;
}
