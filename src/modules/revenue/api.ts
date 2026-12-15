import { command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import { sendOrQueue } from '../../platform/outbox';

export interface DayEntry { revision: number; employee_id: string | null; employee_name: string | null; cash_minor: number; card_minor: number; total_minor: number; comment: string | null }
export interface DayRow { day_version?: string; reported_total_minor?: number | null; reported_cash_minor?: number | null; reported_card_minor?: number | null; unallocated_minor?: number; day: string; cash_minor: number; card_minor: number; total_minor: number; return_minor?: number; comment: string | null; updated_at: string; entries: DayEntry[] }

export interface LocationMonth {
  location_id: string; location_name: string; city: string; currency: string; status: string;
  partner_id: string; partner_name: string;
  month: string; today: string;
  opened_on?: string | null; editable_days?: string[];
  plan_minor: number | null; fact_minor: number; cash_minor: number; card_minor: number; pct: number | null;
  days_in_month: number; days_left: number; need_per_day_minor: number | null;
  missing_days: string[]; days_off?: string[]; last_day: string | null; fx_rub: number | null;
}

export interface MonthDetail extends LocationMonth {
  editable_from: string | null; days: DayRow[];
  return_minor?: number;
  prev_month_total_minor: number; prev_same_period_minor: number; same_period_minor: number;
  weekday_avg: { dow: number; avg_minor: number }[];
  staff: { user_id: string; full_name: string }[];
}

export function canEditRevenueDay(m: LocationMonth & { editable_from?: string | null }, day: string) {
  if (m.editable_days) return m.editable_days.includes(day);
  return m.status === 'active' && day <= m.today && (!m.opened_on || day >= m.opened_on)
    && (!m.editable_from || day >= m.editable_from);
}

export interface Overview { month: string; rows: LocationMonth[]; fact_rub_minor: number | null; plan_rub_minor: number | null; missing_fx: string[] }

export type RoyaltyHomeTask =
  | { state: 'missing'; month: string; missing_days: number; location_id: string; day: string }
  | { state: 'preparing' | 'review'; month: string; amount_minor: string }
  | { state: 'pay'; month: string; amount_minor: string; payment_url: string; expires_at: string };

export const royaltyHome = () => command<RoyaltyHomeTask | null>('royalty_home');

export const revenueOverview = (month: string) => command<Overview>('revenue_overview', { month });
export const revenueMonth = (location: string, month: string) => command<MonthDetail>('revenue_month', { location, month });
export const revenueDayOffSet = (location: string, day: string, dayOff: boolean) =>
  command('revenue_day_off_set', { location, day, day_off: dayOff });
/** Сохранить выручку дня (без сети — в очередь на устройстве). employee = null — запись самого франчайзи. */
export const revenueSave = async (userId: string, location: string, day: string, cash: string, card: string, comment: string | null, employee: string | null, expected_revision: number) => {
  const args = { location, day, cash, card, comment, employee, expected_revision };
  const receipt = await operationKey(userId, 'revenue_save_checked', args);
  const result = await sendOrQueue(userId, 'revenue_save_checked', { ...args, operation: receipt.id });
  receipt.complete();
  return result;
};
export const revenueDelete = (location: string, day: string, employee: string | null) => command('revenue_delete', { location, day, employee });

export const WEEKDAY_SHORT = ['', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export const revenueSplitSet = async (userId: string, location: string, day: string, cash: string, card: string,
  expected_version: string, comment: string | null) => {
  const args = { location, day, cash, card, expected_version, comment };
  const receipt = await operationKey(userId, 'revenue_split_set', args);
  const result = await sendOrQueue(userId, 'revenue_split_set', { ...args, operation: receipt.id });
  receipt.complete();
  return result;
};

/** Исторический итог без разбивки можно добавить только в пустой день. */
export const revenueHistoricalTotalSet = async (userId: string, location: string, day: string, total: string, comment: string | null) => {
  const args = { location, day, total, expected_version: 'empty', comment };
  const receipt = await operationKey(userId, 'revenue_total_set', args);
  const result = await sendOrQueue(userId, 'revenue_total_set', { ...args, operation: receipt.id });
  receipt.complete();
  return result;
};
