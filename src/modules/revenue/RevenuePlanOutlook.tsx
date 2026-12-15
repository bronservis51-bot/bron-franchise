import { dayLabel, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { formatMoneyShort, sumMinor, toBigInt, type MinorInput } from '../../platform/money';
import { Money } from '../../ui';
import { useDailyPlans, type LocationPlan } from './plans';
import './revenue-plan.css';

function MonthlyForecast({ month, forecast, target, currency }: {
  month: string; forecast: MinorInput; target: MinorInput; currency: string;
}) {
  const { t, locale } = useLocale();
  const period = monthLabel(month, false, locale);
  const difference = toBigInt(forecast) - toBigInt(target);
  const delta = formatMoneyShort(difference < 0n ? -difference : difference, currency, locale);
  const direction = difference > 0n ? 'above' : difference < 0n ? 'below' : 'on-target';
  const comparison = difference > 0n ? t(`Прогноз на ${delta} выше плана`, `Tahmin hedefin ${delta} üzerinde`)
    : difference < 0n ? t(`Прогноз на ${delta} ниже плана`, `Tahmin hedefin ${delta} altında`)
      : t('Прогноз на уровне плана', 'Tahmin hedefle aynı');

  return <div className="daily-plan-forecast">
    <dl className="daily-plan-metrics">
      <div><dt>{t(`Прогноз на ${period}`, `${period} ayı tahmini`)}</dt>
        <dd><Money minor={forecast} currency={currency} short strong /></dd></div>
      <div><dt>{t('План месяца', 'Aylık hedef')}</dt><dd><Money minor={target} currency={currency} short /></dd></div>
    </dl>
    <p className="daily-plan-comparison" data-direction={direction}>{comparison}</p>
  </div>;
}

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
  const { t } = useLocale();
  const q = useDailyPlans(month, locations);
  const plans = q.data?.filter(plan => plan.plan_minor !== null) ?? [];
  if (!plans.length || q.isError) return null;
  const first = plans[0];
  const current = plans.some(plan => plan.today.startsWith(plan.month.slice(0, 7)));
  const sameCurrency = plans.every(plan => plan.currency === first.currency);
  const wholeScope = plans.length === new Set(locations).size;
  const combined = combine && sameCurrency && wholeScope;
  const forecast = combined && plans.every(plan => plan.forecast_minor !== null) ? sumMinor(plans.map(plan => plan.forecast_minor)) : null;
  return <section className="daily-plan-outlook" aria-label={t('Дневные цели и прогноз', 'Günlük hedefler ve aylık tahmin')}>
    {combined && current && (forecast === null ? <p className="daily-plan-status">{t('Прогноз пока недоступен', 'Tahmin henüz mevcut değil')}</p>
      : <MonthlyForecast month={month} forecast={forecast} target={sumMinor(plans.map(plan => plan.plan_minor))} currency={first.currency} />)}
    {plans.map(plan => {
      const showPointForecast = forecast === null && plan.today.startsWith(plan.month.slice(0, 7)) && plan.forecast_minor !== null;
      return <details className="daily-plan-days" key={plan.location_id}>
        <summary><span>{plans.length === 1 && combined ? t('План по дням', 'Günlük hedefler') : plan.location_name}</span>
          {showPointForecast && <span>{t('Прогноз', 'Tahmin')} <Money minor={plan.forecast_minor} currency={plan.currency} short /></span>}
        </summary>
        {showPointForecast && <MonthlyForecast month={plan.month} forecast={plan.forecast_minor} target={plan.plan_minor} currency={plan.currency} />}
        {plan.days.some(day => day.working) ? <PlanDays plan={plan} /> : <p className="daily-plan-status">{t('В месяце нет рабочих дней для плана', 'Bu ay için planlanmış çalışma günü yok')}</p>}
      </details>;
    })}
  </section>;
}
