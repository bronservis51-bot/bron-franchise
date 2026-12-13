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

interface NotificationFeed {
  unread_count: number;
  items: ShiftCorrectionNotice[];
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
