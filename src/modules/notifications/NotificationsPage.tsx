import { ChevronRight, X } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { toAppError } from '../../platform/backend';
import { formatDate, formatDateTime } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, DataState, EmptyState, Money, PageHeader } from '../../ui';
import { markNotificationsRead, useNotificationFeed, type ShiftCorrectionNotice } from './api';
import { ReleaseUpdateDetails, ReleaseUpdates, type ReleaseUpdate } from './ReleaseUpdates';
import './notifications.css';

type OpenNotice = { opener: HTMLButtonElement } & (
  { kind: 'shift'; item: ShiftCorrectionNotice } | { kind: 'update'; update: ReleaseUpdate }
);

function NotificationSheet({ title, opener, onClose, children }: {
  title: string; opener: HTMLButtonElement; onClose: () => void; children: ReactNode;
}) {
  const { t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pointerOnBackdrop = useRef(false);
  const titleId = useId();
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    const sheet = dialog.current;
    if (!sheet) return;
    const fallback = opener.closest('.notification-section')?.querySelector<HTMLElement>('h2');
    const content = sheet.closest('.content');
    const page = document.scrollingElement;
    const contentTop = content?.scrollTop ?? 0;
    const pageTop = page?.scrollTop ?? 0;
    const restoreScroll = () => {
      if (content) content.scrollTop = contentTop;
      if (page) page.scrollTop = pageTop;
    };
    sheet.showModal();
    heading.current?.focus({ preventScroll: true });
    restoreScroll();
    return () => {
      if (sheet.open) sheet.close();
      (opener.isConnected ? opener : fallback)?.focus({ preventScroll: true });
      restoreScroll();
    };
  }, [opener]);

  useEffect(() => {
    if (!closing) return;
    // Close even if the animation was interrupted.
    const timer = window.setTimeout(onClose, 240);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  const requestClose = () => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) onClose();
    else setClosing(true);
  };
  const isBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return false;
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };

  return <dialog ref={dialog} className="dialog notification-sheet" data-closing={closing || undefined} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); requestClose(); }}
    onPointerDown={event => { pointerOnBackdrop.current = isBackdrop(event); }}
    onPointerCancel={() => { pointerOnBackdrop.current = false; }}
    onClick={event => {
      if (pointerOnBackdrop.current && isBackdrop(event)) requestClose();
      pointerOnBackdrop.current = false;
    }}
    onAnimationEnd={event => {
      if (closing && event.target === event.currentTarget && event.animationName === 'notification-sheet-out') onClose();
    }}>
    <div className="dialog-frame">
      <header className="notification-sheet-header">
        <h2 id={titleId} ref={heading} tabIndex={-1}>{title}</h2>
        <button type="button" className="notification-sheet-close" onClick={requestClose} aria-label={t('Закрыть', 'Kapat')}>
          <X size={20} aria-hidden />
        </button>
      </header>
      <div className="dialog-body" tabIndex={0}>{children}</div>
    </div>
  </dialog>;
}

function ShiftCorrectionCard({ item, onOpen }: { item: ShiftCorrectionNotice; onOpen: (opener: HTMLButtonElement) => void }) {
  const { t, locale } = useLocale();
  return <button type="button" className="notification-card notification-event" aria-haspopup="dialog"
    onClick={event => onOpen(event.currentTarget)}>
    <span className="notification-card-copy">
      <strong className="notification-card-title">{t('Исправлена выручка смены', 'Vardiya cirosu düzeltildi')}</strong>
      <span className="notification-card-description">{item.employee_name} · {item.location_name}</span>
      <span className="notification-card-meta">
        <time dateTime={item.shift_day}>{formatDate(item.shift_day, locale)}</time>
        {item.read_at === null && <span className="notification-unread">{t('Непрочитано', 'Okunmadı')}</span>}
      </span>
    </span>
    <ChevronRight className="notification-card-arrow" size={18} aria-hidden />
  </button>;
}

function ShiftCorrectionDetails({ item }: { item: ShiftCorrectionNotice }) {
  const { t, locale } = useLocale();
  const amounts = [
    { label: t('Выручка', 'Ciro'), before: item.before_minor, after: item.after_minor },
    { label: t('Наличные', 'Nakit'), before: item.before_cash_minor, after: item.after_cash_minor },
    { label: t('Картой', 'Kart'), before: item.before_card_minor, after: item.after_card_minor },
  ];

  return <div className="notification-amounts">
    <p className="notification-detail-subject"><strong>{item.employee_name}</strong> · {item.location_name}</p>
    <p className="notification-detail-time">
      <span>{t('Смена', 'Vardiya')} <time dateTime={item.shift_day}>{formatDate(item.shift_day, locale)}</time></span>
      <span>{t('Исправлено', 'Düzeltme')} <time dateTime={item.created_at}>{formatDateTime(item.created_at, locale)}</time></span>
    </p>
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
  </div>;
}

export function NotificationsPage() {
  const { t } = useLocale();
  const [selected, setSelected] = useState<OpenNotice | null>(null);
  const close = useCallback(() => setSelected(null), []);
  const { feed, queryKey, userId } = useNotificationFeed();
  const feedBlocked = !!feed.error && ['forbidden', 'unauthenticated'].includes(toAppError(feed.error).code);
  const qc = useQueryClient();
  const pendingReads = useRef(new Set<string>());
  const markRead = useMutation({
    scope: { id: `notifications-read:${userId}` },
    mutationFn: ({ account, ids }: { account: string; ids: string[] }) => markNotificationsRead(account, ids),
    onSuccess: () => qc.invalidateQueries({ queryKey, exact: true }),
    onSettled: (_data, _error, { ids }) => ids.forEach(id => pendingReads.current.delete(id)),
  });
  const mark = (ids: string[]) => {
    if (!userId || !feed.isSuccess) return;
    const unreadIds = ids.filter(id => !pendingReads.current.has(id));
    if (!unreadIds.length) return;
    unreadIds.forEach(id => pendingReads.current.add(id));
    markRead.mutate({ account: userId, ids: unreadIds });
  };
  useEffect(() => {
    if (selected?.kind === 'shift' && feedBlocked) close();
  }, [selected, feedBlocked, close]);
  const openShift = (item: ShiftCorrectionNotice, opener: HTMLButtonElement) => {
    setSelected({ kind: 'shift', item, opener });
    if (item.read_at === null) mark([item.id]);
  };
  const unread = feed.isSuccess ? feed.data.items.filter(item => item.read_at === null).map(item => item.id) : [];
  const sheet = selected?.kind === 'shift' && feedBlocked ? null : selected;
  const sheetError = sheet?.kind === 'shift' && markRead.variables?.ids.includes(sheet.item.id) ? markRead.error : null;

  return <div className="notifications-page">
    <PageHeader title={t('Уведомления', 'Bildirimler')} />
    <section className="notification-section" aria-labelledby="notification-events-title">
      <div className="notification-section-heading">
        <h2 id="notification-events-title" tabIndex={-1}>{t('По сменам', 'Vardiyalar')}</h2>
        {unread.length > 0 && <Button size="sm" loading={markRead.isPending}
          onClick={() => mark(unread)}>{t('Отметить прочитанными', 'Okundu işaretle')}</Button>}
      </div>
      {!sheetError && <ActionError error={markRead.error} />}
      <DataState query={feed} skeleton={2}>{data => {
        // Reading an open item should not move it under the remaining unread items.
        const items = [...data.items].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
        return items.length ? <div className="notification-list">
          {items.map(item => <ShiftCorrectionCard key={item.id} item={item} onOpen={opener => openShift(item, opener)} />)}
        </div> : <EmptyState title={t('Уведомлений по сменам пока нет', 'Henüz vardiya bildirimi yok')} />;
      }}</DataState>
    </section>
    <ReleaseUpdates onOpen={(update, opener) => setSelected({ kind: 'update', update, opener })} />
    {sheet && <NotificationSheet opener={sheet.opener} onClose={close}
      title={sheet.kind === 'shift' ? t('Исправлена выручка смены', 'Vardiya cirosu düzeltildi') : t(...sheet.update.title)}>
      {sheet.kind === 'shift' ? <>
        <ActionError error={sheetError} />
        <ShiftCorrectionDetails item={sheet.item} />
      </> : <ReleaseUpdateDetails update={sheet.update} />}
    </NotificationSheet>}
  </div>;
}
