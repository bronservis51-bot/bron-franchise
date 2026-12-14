import { useQuery } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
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
  workdays: number;
}

export interface PlanDraft {
  location_id: string;
  amount_minor: string;
  work_weekdays?: number[];
  planned_days_off?: string[];
  staff_visible?: boolean;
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

export const planSuggestions = (month: string, growthBp: number) =>
  command<PlanSuggestion[]>('revenue_plan_suggestions', { month, growth_bp: growthBp });

export const saveDailyPlans = (month: string, plans: PlanDraft[]) =>
  command('revenue_daily_plans_save', { month, plans });
