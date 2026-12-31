import { useQuery } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
import { useSession } from '../../platform/session';

type Amount = number | string;

export interface ShiftCorrectionNotice {
  id: string;
  created_at: string;
  employee_name: string;
  actor_name?: string | null;
  location_name: string;
  shift_day: string;
  currency: string;
  before_minor: Amount;
  after_minor: Amount;
  before_cash_minor: Amount;
  after_cash_minor: Amount;
  before_card_minor: Amount;
  after_card_minor: Amount;
  read_at: string | null;
}

export interface MonthFinanceNotice {
  partner_id: string;
  partner_name: string;
  month: string;
  missing_days: number;
  missing_purchase: boolean;
  unread: boolean;
}

interface NotificationFeed {
  unread_count: number;
  items: ShiftCorrectionNotice[];
  team_notices?: { id: string; location: string; day: string; count: number; owner: boolean; included: boolean; unread: boolean }[];
  opening_notices?: { id: string; partner_id: string; partner_name: string; city: string; place: string; unread: boolean }[];
  month_finance_notices?: MonthFinanceNotice[];
  month_finance_unread_count?: number;
}

export function useNotificationFeed() {
  const { me, scopeRevision } = useSession();
  const userId = me?.user.id;
  const queryKey = ['notifications', userId, scopeRevision] as const;
  const feed = useQuery({
    queryKey,
    enabled: Boolean(userId && me?.assignments.length),
    staleTime: 60_000,
    refetchInterval: 120_000,
    queryFn: async () => {
      const session = await captureSession(userId);
      return command<NotificationFeed>('notifications_list', {}, { accessToken: session.access_token });
    },
  });
  return { feed, queryKey, userId };
}

export async function markNotificationsRead(userId: string, ids: string[]) {
  const session = await captureSession(userId);
  return command<void>('notifications_read', { ids }, { accessToken: session.access_token });
}

export async function markMonthFinanceNoticeRead(userId: string, item: MonthFinanceNotice) {
  const session = await captureSession(userId);
  return command<void>('month_finance_notice_read', {
    partner: item.partner_id, month: item.month,
  }, { accessToken: session.access_token });
}

export async function markOpeningRead(userId: string, request: string) {
  const session = await captureSession(userId);
  return command<void>('opening_read', { request }, { accessToken: session.access_token });
}
