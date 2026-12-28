import { useQuery } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import { useSession } from '../../platform/session';

export interface PlanDay {
  day: string;
  available: boolean;
  working: boolean;
  target_minor: string | null;
  fact_minor: string | null;
  confirmed: boolean;
}

export interface LocationPlan {
  location_id: string;
  location_name: string;
  currency: string;
  month: string;
  today: string;
  plan_minor: string | null;
  version: string | null;
  fact_minor: string;
  forecast_minor: string | null;
  work_weekdays: number[];
  planned_days_off: string[];
  staff_visible: boolean;
  confirmed_days: number;
  missing_days: number;
  days: PlanDay[];
}

export interface PlanSuggestion {
  location_id: string;
  location_name: string;
  partner_name: string;
  currency: string;
  current_plan_minor: string | null;
  proposed_minor: string | null;
  previous_plan_minor: string | null;
  history: (string | null)[];
  version: string | null;
  last_month: string;
  preliminary: boolean;
  reason: 'drop' | 'incomplete' | 'opening' | 'review' | 'missing_opening' | null;
  review: boolean;
  estimate_minor: string | null;
}

export interface PlanDraft {
  location_id: string;
  currency: string;
  version: string | null;
  amount_minor: string;
  automatic?: boolean;
  review?: boolean;
  reason?: PlanSuggestion['reason'];
}

export function useDailyPlans(month: string, locations: string[]) {
  const { me, scopeRevision } = useSession();
  const userId = me?.user.id;
  const ids = [...new Set(locations)].sort();
  return useQuery({
    queryKey: ['revenue', 'daily-plans', userId, scopeRevision, month, ids],
    enabled: Boolean(userId && ids.length),
    refetchInterval: 120_000,
    queryFn: async () => {
      const session = await captureSession(userId);
      return command<LocationPlan[]>('revenue_daily_plans', { locations: ids, month }, { accessToken: session.access_token });
    },
  });
}

export const planSuggestions = (month: string, growthBp: number | null) =>
  command<{ growth_bp: number; rows: PlanSuggestion[] }>('revenue_monthly_board', { month, growth_bp: growthBp });

export async function saveMonthlyPlans(month: string, plans: PlanDraft[], growth?: { bp: number; previous: number }) {
  const session = await captureSession();
  const args = { month, plans, growth_bp: growth?.bp ?? null, expected_growth_bp: growth?.previous ?? null };
  const key = await operationKey(session.user.id, 'revenue_monthly_save', args);
  await command('revenue_monthly_save', { ...args, operation: key.id }, { accessToken: session.access_token });
  key.complete();
}
