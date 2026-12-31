import { Bell } from 'lucide-react';
import { NavLink } from 'react-router';
import { toAppError } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
import { useNotificationFeed } from './api';
import './notification-bell.css';

export function NotificationBell() {
  const { t } = useLocale();
  const { feed } = useNotificationFeed();
  const error = feed.error && toAppError(feed.error).code;
  const count = error === 'unauthenticated' || error === 'forbidden' ? 0
    : (feed.data?.unread_count ?? 0) + (feed.data?.month_finance_unread_count ?? 0)
      + (feed.data?.team_notices?.filter(item => item.unread).length ?? 0)
      + (feed.data?.opening_notices?.filter(item => item.unread).length ?? 0);
  const label = count > 0 ? t(`Уведомления, непрочитанных: ${count}`, `Bildirimler, okunmamış: ${count}`)
    : t('Уведомления', 'Bildirimler');

  return <NavLink className="icon-btn notification-bell" to="/notifications" aria-label={label} title={label}>
    <Bell size={20} aria-hidden />
    {count > 0 && <span className="notification-bell-count" aria-hidden>{count > 99 ? '99+' : count}</span>}
  </NavLink>;
}
