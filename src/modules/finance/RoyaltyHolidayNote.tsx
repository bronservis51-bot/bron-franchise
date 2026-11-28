import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Money } from '../../ui';
import { royaltyHolidayDates, type RoyaltyHolidayPeriod } from './financeReport';

export function RoyaltyHolidayNote({ currency, waived, until, accrualFrom, periods = [] }: {
  currency: string; waived?: number; until?: string | null; accrualFrom?: string | null; periods?: RoyaltyHolidayPeriod[];
}) {
  const { t, locale } = useLocale();
  if (!until && !periods.length) return null;
  return <small className="royalty-holiday-note">
    <span>{periods.length ? `${t('Каникулы', 'Muafiyet')} · ${royaltyHolidayDates(periods, locale)}`
      : `${t('Каникулы · начисление с', 'Muafiyet · tahakkuk başlangıcı')} ${formatDate(accrualFrom ?? until, locale)}`}</span>
    {Number(waived) > 0 && <span>{t('По ставке за дни каникул', 'Muafiyet günlerinin tutarı')} <s><Money minor={waived!} currency={currency} short /></s></span>}
  </small>;
}
