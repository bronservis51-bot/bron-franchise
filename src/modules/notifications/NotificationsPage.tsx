import { ChevronRight } from 'lucide-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { toAppError } from '../../platform/backend';
import { formatDate, formatDateTime, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { toBigInt } from '../../platform/money';
import { useSession } from '../../platform/session';
import { ActionError, Button, DataState, EmptyState, Money, PageHeader } from '../../ui';
import { markNotificationsRead, updateMonthlyReview, useNotificationFeed, type MonthlyReviewNotice, type ShiftCorrectionNotice } from './api';
import { ReleaseUpdateDetails, ReleaseUpdates, type ReleaseUpdate } from './ReleaseUpdates';
import './notifications.css';

type OpenNotice = { opener: HTMLButtonElement } & (
  { kind: 'shift'; item: ShiftCorrectionNotice } | { kind: 'review'; item: MonthlyReviewNotice } | { kind: 'update'; update: ReleaseUpdate }
);

type SheetDrag = { pointerId: number; x: number; y: number; height: number; offset: number; moved: boolean };

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const shiftEmoji = '🧾';
const reviewEmoji = '📊';
const movementTolerance = 6;

function NotificationSheet({ title, emoji, opener, onClose, children }: {
  title: string; emoji: string; opener: HTMLButtonElement; onClose: () => void; children: ReactNode;
}) {
  const { t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const pointerOnBackdrop = useRef(false);
  const drag = useRef<SheetDrag | null>(null);
  const skipClick = useRef(false);
  const titleId = useId();
  const handleHintId = useId();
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
    handle.current?.focus({ preventScroll: true });
    restoreScroll();
    return () => {
      if (sheet.open) sheet.close();
      (opener.isConnected ? opener : fallback)?.focus({ preventScroll: true });
      restoreScroll();
    };
  }, [opener]);

  useEffect(() => {
    if (!closing) return;
    if (reduceMotion()) {
      // Let the browser finish the touch before removing its capture target.
      const frame = window.requestAnimationFrame(onClose);
      return () => window.cancelAnimationFrame(frame);
    }
    // Close even if the animation was interrupted.
    const timer = window.setTimeout(onClose, 240);
    return () => window.clearTimeout(timer);
  }, [closing, onClose]);

  const requestClose = () => {
    const sheet = dialog.current;
    if (!sheet || closing) return;
    drag.current = null;
    if (!reduceMotion()) {
      sheet.style.setProperty('--sheet-exit-transform', getComputedStyle(sheet).transform);
      sheet.style.setProperty('--sheet-drag-height', `${sheet.getBoundingClientRect().height}px`);
      sheet.dataset.dragging = 'true';
      sheet.getAnimations().forEach(animation => animation.cancel());
    }
    setClosing(true);
  };
  const settle = (expanded: boolean) => {
    const sheet = dialog.current;
    if (!sheet || closing) return;
    const before = sheet.getBoundingClientRect();
    sheet.getAnimations().forEach(animation => animation.cancel());
    delete sheet.dataset.dragging;
    sheet.style.removeProperty('--sheet-drag-height');
    sheet.style.removeProperty('--sheet-drag-offset');
    if (expanded) sheet.dataset.expanded = 'true';
    else delete sheet.dataset.expanded;
    const after = sheet.getBoundingClientRect();
    const offset = before.bottom - after.bottom;
    if (reduceMotion() || (before.height === after.height && !offset)) return;
    sheet.animate([
      { height: `${before.height}px`, maxHeight: 'none', transform: `translateY(${offset}px)` },
      { height: `${after.height}px`, maxHeight: 'none', transform: 'translateY(0)' },
    ], { duration: 220, easing: 'ease-out' });
  };
  const startDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const sheet = dialog.current;
    if (!sheet || closing || !event.isPrimary || event.button !== 0 || drag.current) return;
    skipClick.current = false;
    const transform = getComputedStyle(sheet).transform;
    drag.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      height: sheet.getBoundingClientRect().height,
      offset: transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const sheet = dialog.current;
    const current = drag.current;
    if (!sheet || !current || current.pointerId !== event.pointerId) return;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (Math.hypot(event.clientX - current.x, dy) < movementTolerance) return;
      current.moved = true;
      sheet.getAnimations().forEach(animation => animation.cancel());
      sheet.dataset.dragging = 'true';
    }
    const offset = current.offset + dy;
    sheet.style.setProperty('--sheet-drag-height', `${current.height - Math.min(0, offset)}px`);
    sheet.style.setProperty('--sheet-drag-offset', `${Math.max(0, offset)}px`);
  };
  const finishDrag = (event: PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const sheet = dialog.current;
    const current = drag.current;
    if (!sheet || !current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      if (!cancelled && event.pointerType === 'touch' && Math.hypot(event.clientX - current.x, dy) < movementTolerance) {
        skipClick.current = true;
        requestClose();
      }
      return;
    }
    skipClick.current = true;
    const expanded = sheet.dataset.expanded === 'true';
    if (cancelled) {
      settle(expanded);
      return;
    }
    const dismissDistance = Math.min(112, Math.max(72, current.height * 0.28));
    if (dy >= dismissDistance) requestClose();
    else settle(dy < -36 || (expanded && dy < 36));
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
    <button ref={handle} type="button" className="notification-sheet-handle" aria-label={t('Закрыть подробности', 'Ayrıntıları kapat')}
      aria-describedby={handleHintId} aria-keyshortcuts="ArrowUp ArrowDown"
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
      onPointerCancel={event => finishDrag(event, true)} onLostPointerCapture={event => finishDrag(event, true)}
      onKeyDown={event => {
        if (drag.current || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        if (event.key === 'ArrowUp') settle(true);
        else if (dialog.current?.dataset.expanded === 'true') settle(false);
        else requestClose();
      }}
      onClick={event => {
        if (skipClick.current && event.detail > 0) skipClick.current = false;
        else requestClose();
      }}>
      <span aria-hidden />
    </button>
    <span id={handleHintId} className="sr-only">{t('Потяните полоску или нажмите стрелку вверх, чтобы развернуть, и вниз, чтобы свернуть.',
      'Genişletmek için tutamacı yukarı, küçültmek için aşağı sürükleyin veya ok tuşlarını kullanın.')}</span>
    <div className="dialog-frame" tabIndex={0}>
      <header className="notification-sheet-header">
        <span className="notification-emoji" aria-hidden>{emoji}</span>
        <h2 id={titleId}>{title}</h2>
      </header>
      <div className="dialog-body">{children}</div>
    </div>
  </dialog>;
}

function EventCard({ emoji, title, description, unread, onOpen }: {
  emoji: string; title: string; description: ReactNode; unread: boolean; onOpen: (opener: HTMLButtonElement) => void;
}) {
  const { t } = useLocale();
  return <button type="button" className="notification-card notification-event" aria-haspopup="dialog"
    onClick={event => onOpen(event.currentTarget)}>
    <span className="notification-emoji" aria-hidden>{emoji}</span>
    <span className="notification-card-copy">
      <strong className="notification-card-title">{title}</strong>
      <span className="notification-card-description">{description}</span>
    </span>
    <span className="notification-card-end">
      {unread && <>
        <span className="notification-unread" aria-hidden />
        <span className="notification-unread-label sr-only">{t('Непрочитано', 'Okunmadı')}</span>
      </>}
      <ChevronRight className="notification-card-arrow" size={14} aria-hidden />
    </span>
  </button>;
}

function ShiftCorrectionCard({ item, onOpen }: { item: ShiftCorrectionNotice; onOpen: (opener: HTMLButtonElement) => void }) {
  const { t, locale } = useLocale();
  return <EventCard emoji={shiftEmoji} title={t('Исправлена выручка смены', 'Vardiya cirosu düzeltildi')}
    unread={item.read_at === null} onOpen={onOpen} description={<>
      <time dateTime={item.shift_day}>{formatDate(item.shift_day, locale)}</time> · {item.employee_name} · {item.location_name}
    </>} />;
}

const reviewKey = (item: MonthlyReviewNotice) => `${item.partner_id}:${item.month}`;

function MonthlyReviewDetails({ item, onConfirm, waiting }: { item: MonthlyReviewNotice; onConfirm: () => void; waiting: boolean }) {
  const { t, locale } = useLocale();
  const { me } = useSession();
  const companyPermissions = new Set(me?.assignments.filter(assignment => assignment.scope_type === 'company')
    .flatMap(assignment => assignment.permissions));
  const financeLink = companyPermissions.has('org.manage') && companyPermissions.has('revenue.read')
    ? `/partners/${item.partner_id}?section=finance&month=${item.month}` : `/finance?month=${item.month}`;
  const purchaseStatus = item.purchase_state === 'unlinked'
    ? t('МойСклад не подключён на этот месяц', 'Bu ay için MoySklad bağlı değil')
    : item.purchase_state === 'pending' ? t('Ожидает обновления', 'Güncelleme bekleniyor') : null;
  return <div className="notification-month-review">
    <p className="notification-detail-subject"><strong>{item.partner_name}</strong> · {monthLabel(item.month, true, locale)}</p>
    <dl className="notification-review-figures">
      <div><dt>{t('Выручка', 'Ciro')}</dt><dd><Money minor={item.revenue_minor} currency={item.currency} short /></dd></div>
      <div><dt>{t('Дней без выручки', 'Cirosu eksik gün')}</dt><dd>{item.missing_days}</dd></div>
      <div><dt>{t('Закуп', 'Satın alma')}</dt><dd>
        {item.purchase_minor !== null && <Money minor={item.purchase_minor} currency={item.currency} short />}
        {purchaseStatus && <small>{purchaseStatus}</small>}
      </dd></div>
    </dl>
    <dl className="notification-delta">
      <dt>{t('Чистая прибыль', 'Net kâr')}</dt><dd><Money minor={item.net_minor} currency={item.currency} short /></dd>
    </dl>
    <div className="notification-review-actions">
      <Link to={financeLink} className="btn btn-secondary">{t('Открыть ОПиУ', 'Gelir tablosunu aç')}</Link>
      {item.confirmed ? <span className="faint">{t('Сверено', 'Kontrol edildi')}</span>
        : <Button variant="primary" loading={waiting} onClick={onConfirm}>{t('Подтвердить сверку', 'Kontrolü onayla')}</Button>}
    </div>
  </div>;
}

function ShiftCorrectionDetails({ item }: { item: ShiftCorrectionNotice }) {
  const { t, locale } = useLocale();
  const change = toBigInt(item.after_minor) - toBigInt(item.before_minor);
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
    <dl className="notification-delta">
      <dt>{t('Изменение выручки', 'Ciro farkı')}</dt>
      <dd>{change > 0n && '+'}<Money minor={change} currency={item.currency} short /></dd>
    </dl>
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
  const { t, locale } = useLocale();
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
  const review = useMutation({
    scope: { id: `notifications-review:${userId}` },
    mutationFn: ({ account, item, confirm }: { account: string; item: MonthlyReviewNotice; confirm: boolean }) =>
      updateMonthlyReview(account, item, confirm),
    onSuccess: (_data, { item, confirm }) => {
      if (confirm) setSelected(current => current?.kind === 'review' && reviewKey(current.item) === reviewKey(item) ? null : current);
    },
    onSettled: () => qc.invalidateQueries({ queryKey, exact: true }),
  });
  const mark = (ids: string[]) => {
    if (!userId || !feed.isSuccess) return;
    const unreadIds = ids.filter(id => !pendingReads.current.has(id));
    if (!unreadIds.length) return;
    unreadIds.forEach(id => pendingReads.current.add(id));
    markRead.mutate({ account: userId, ids: unreadIds });
  };
  useEffect(() => {
    if (selected && selected.kind !== 'update' && feedBlocked) close();
  }, [selected, feedBlocked, close]);
  const openShift = (item: ShiftCorrectionNotice, opener: HTMLButtonElement) => {
    setSelected({ kind: 'shift', item, opener });
    if (item.read_at === null) mark([item.id]);
  };
  const saveReview = (item: MonthlyReviewNotice, confirm: boolean) => {
    if (userId && !feedBlocked) review.mutate({ account: userId, item, confirm });
  };
  const reviewTitle = (item: MonthlyReviewNotice) => item.changed
    ? t('Итоги месяца изменились', 'Ayın sonuçları değişti') : t('Сверка за месяц', 'Aylık kontrol');
  const reviews = feed.isSuccess ? feed.data.month_reviews ?? [] : [];
  const unread = feed.isSuccess ? feed.data.items.filter(item => item.read_at === null).map(item => item.id) : [];
  const sheet = selected?.kind !== 'update' && feedBlocked ? null : selected;
  const sheetError = sheet?.kind === 'shift' && markRead.variables?.ids.includes(sheet.item.id) ? markRead.error : null;
  const reviewItem = sheet?.kind === 'review' ? reviews.find(item => reviewKey(item) === reviewKey(sheet.item)) ?? sheet.item : null;
  const activeReviewMutation = reviewItem && review.variables && reviewKey(review.variables.item) === reviewKey(reviewItem);

  return <div className="notifications-page">
    <PageHeader title={t('Уведомления', 'Bildirimler')} />
    {reviews.length > 0 && <section className="notification-section" aria-labelledby="notification-reviews-title">
      <div className="notification-section-heading">
        <h2 id="notification-reviews-title" tabIndex={-1}>{t('Финансы', 'Finans')}</h2>
      </div>
      <div className="notification-list">
        {reviews.map(item => <EventCard key={reviewKey(item)} emoji={reviewEmoji} title={reviewTitle(item)} unread={item.unread}
          description={<>{item.partner_name} · {monthLabel(item.month, true, locale)}{item.confirmed && <> · {t('Сверено', 'Kontrol edildi')}</>}</>}
          onOpen={opener => {
            setSelected({ kind: 'review', item, opener });
            if (item.unread) saveReview(item, false);
          }} />)}
      </div>
    </section>}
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
      emoji={sheet.kind === 'shift' ? shiftEmoji : sheet.kind === 'review' ? reviewEmoji : sheet.update.emoji}
      title={sheet.kind === 'shift' ? t('Исправлена выручка смены', 'Vardiya cirosu düzeltildi')
        : sheet.kind === 'review' ? reviewTitle(reviewItem ?? sheet.item) : t(...sheet.update.title)}>
      {sheet.kind === 'shift' ? <>
        <ActionError error={sheetError} />
        <ShiftCorrectionDetails item={sheet.item} />
      </> : sheet.kind === 'update' ? <ReleaseUpdateDetails update={sheet.update} /> : reviewItem && <>
        <ActionError error={activeReviewMutation ? review.error : null} />
        <MonthlyReviewDetails item={reviewItem} waiting={Boolean(activeReviewMutation && review.isPending && review.variables?.confirm)}
          onConfirm={() => saveReview(reviewItem, true)} />
      </>}
    </NotificationSheet>}
  </div>;
}
