import { ChevronDown } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { formatDate, formatDateTime } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, DataState, EmptyState, Money, PageHeader } from '../../ui';
import { markNotificationsRead, useNotificationFeed, type ShiftCorrectionNotice } from './api';
import { ReleaseUpdates } from './ReleaseUpdates';
import './notifications.css';

function ShiftCorrection({ item, onRead }: { item: ShiftCorrectionNotice; onRead: () => void }) {
  const { t, locale } = useLocale();
  const amounts = [
    { label: t('Выручка', 'Ciro'), before: item.before_minor, after: item.after_minor },
    { label: t('Наличные', 'Nakit'), before: item.before_cash_minor, after: item.after_cash_minor },
    { label: t('Картой', 'Kart'), before: item.before_card_minor, after: item.after_card_minor },
  ];

  return <details className="card notification-event" onToggle={event => {
    if (event.currentTarget.open && item.read_at === null) onRead();
  }}>
    <summary className="notification-summary">
      <span className="notification-summary-main">
        <strong>{t('Исправлена выручка смены', 'Vardiya cirosu düzeltildi')}</strong>
        <span>{item.employee_name} · {item.location_name}</span>
        <span className="faint">{t('Смена', 'Vardiya')} <time dateTime={item.shift_day}>{formatDate(item.shift_day, locale)}</time></span>
      </span>
      <span className="notification-summary-side">
        <time className="faint" dateTime={item.created_at}>{formatDateTime(item.created_at, locale)}</time>
        {item.read_at === null && <span className="notification-unread">{t('Непрочитано', 'Okunmadı')}</span>}
      </span>
      <ChevronDown size={18} aria-hidden />
    </summary>
    <div className="notification-amounts">
      {item.actor_name != null && <p className="notification-actor">
        {t('Изменил(а)', 'Düzelten')} <strong>{item.actor_name}</strong>
      </p>}
      <table aria-label={t('Как изменилась выручка', 'Ciro değişikliği')}>
        <thead><tr><th scope="col">{t('Показатель', 'Kalem')}</th><th scope="col">{t('Было', 'Önce')}</th><th scope="col">{t('Стало', 'Sonra')}</th></tr></thead>
        <tbody>{amounts.map(({ label, before, after }) => <tr key={label}>
          <th scope="row">{label}</th>
          <td><Money minor={before} currency={item.currency} short /></td>
          <td><Money minor={after} currency={item.currency} short /></td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>;
}

export function NotificationsPage() {
  const { t } = useLocale();
  const { feed, queryKey, userId } = useNotificationFeed();
  const qc = useQueryClient();
  const markRead = useMutation({
    scope: { id: `notifications-read:${userId}` },
    mutationFn: ({ account, ids }: { account: string; ids: string[] }) => markNotificationsRead(account, ids),
    onSuccess: () => qc.invalidateQueries({ queryKey, exact: true }),
  });
  const mark = (ids: string[]) => {
    if (userId && feed.isSuccess && ids.length) markRead.mutate({ account: userId, ids });
  };
  const unread = feed.isSuccess ? feed.data.items.filter(item => item.read_at === null).map(item => item.id) : [];

  return <div className="notifications-page">
    <PageHeader title={t('Уведомления', 'Bildirimler')} />
    <section className="notification-section" aria-labelledby="notification-events-title">
      <div className="notification-section-heading">
        <h2 id="notification-events-title">{t('По сменам', 'Vardiyalar')}</h2>
        {unread.length > 0 && <Button size="sm" loading={markRead.isPending}
          onClick={() => mark(unread)}>{t('Отметить прочитанными', 'Okundu işaretle')}</Button>}
      </div>
      <ActionError error={markRead.error} />
      <DataState query={feed} skeleton={2}>{data => {
        // Reading an open item should not move it under the remaining unread items.
        const items = [...data.items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
        return items.length ? <div className="notification-list">
          {items.map(item => <ShiftCorrection key={item.id} item={item} onRead={() => mark([item.id])} />)}
        </div> : <EmptyState title={t('Уведомлений по сменам пока нет', 'Henüz vardiya bildirimi yok')} />;
      }}</DataState>
    </section>
    <ReleaseUpdates />
  </div>;
}
