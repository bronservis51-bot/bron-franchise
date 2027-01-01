// Экран сотрудника: закрытие смены с выручкой и личные начисления.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, Check, ChevronDown, ChevronRight } from 'lucide-react';
import { calculatePay } from './Motivation';
import { toAppError } from '../../platform/backend';
import { addDays, dayLabel, formatDate, monthLabel, monthStart, shiftMonth } from '../../platform/dates';
import { localized, useLocale, type Language } from '../../platform/locale';
import { formatMoneyShort, sumMinor, type MinorInput } from '../../platform/money';
import { useSession } from '../../platform/session';
import { Alert, Badge, Button, ConfirmDialog, DataState, DateInput, EmptyState, Field, Money, MoneyInput, Checkbox, Select } from '../../ui';
import { MissingRevenue } from '../../ui/MissingRevenue';
import { onOutboxChange, queuedOperationState, queuedOps } from '../../platform/outbox';
import { TeamChoice, TeamNotice } from './ShiftTeam';
import { submitTeamShift, shiftClose, shiftSubmit, staffHome, type CloseResult, type Shift, type StaffHomeData } from './api';
import { MonthNav } from '../revenue/components';
import { useOwnPartnerLifecycle } from '../revenue/partnerLifecycle';
import { validShiftReturn } from './ShiftReturnField';
import { ShiftOptionalFields } from './ShiftOptionalFields';
import { recordShiftReturn } from './shiftReturns';
import { PayrollSchedule } from './PayrollSchedule';
import { splitPayroll } from './payrollPeriods';
import { StaffDailyGoal } from './StaffDailyGoal';
import './shift-home.css';

type ShiftPoint = StaffHomeData['locations'][number];
type ClosePoint = ShiftPoint & { dates: string[] };
type ShiftSubmission = {
  response: CloseResult | { queued: true }; earned: bigint | null; key: string; currency: string; day: string; pointName?: string;
  correction?: Shift;
};
const maxShiftTotal = 100_000_000_000n;
const revenueEntryLabel = ['Внести выручку', 'Ciroyu gir'] as const;
const targetKey = (location: string, day: string) => `${location}:${day}`;

function shiftDateRestriction(point: ShiftPoint, day: string, language: Language = 'ru') {
  if (day > point.today) return localized(language, 'Нельзя сдать смену за будущий день.', 'İleri bir tarih için vardiya girilemez.');
  if (point.awaiting_opening_date) return localized(language, 'Дата открытия ещё не указана. Обратитесь к руководителю.', 'Açılış tarihi henüz belirtilmedi. Yöneticinizle görüşün.');
  if (point.opened_on && day < point.opened_on) return localized(language, `Сдать смену можно с ${formatDate(point.opened_on)}.`, `${formatDate(point.opened_on, 'tr-TR')} tarihinden itibaren vardiya girebilirsiniz.`);
  if (point.days_off?.includes(day)) return localized(language, 'Точка не работала. Если это ошибка, обратитесь к руководителю.', 'Mağaza o gün kapalıydı. Bir hata varsa yöneticinizle görüşün.');
  return null;
}

function availableDates(point: ShiftPoint, history: Shift[], blocked: (key: string) => boolean) {
  return [point.today, addDays(point.today, -1)].filter(day =>
    !shiftDateRestriction(point, day) &&
    !(day === point.today ? point.my_today : point.my_yesterday) &&
    !history.some(shift => shift.location_id === point.location_id && shift.day === day) &&
    !blocked(targetKey(point.location_id, day)));
}

function defaultShiftDay(point?: ClosePoint) {
  if (!point) return '';
  return shiftDateRestriction(point, point.today) ? point.dates[0] ?? '' : point.today;
}

function initialShiftFields(shift?: Shift) {
  const saved = shift?.status === 'closed';
  return {
    cash: saved ? String(shift.cash_minor) : '', card: saved ? String(shift.card_minor) : '',
    returned: shift?.return_minor ? String(shift.return_minor) : null,
    comment: shift?.comment ?? '', cashValid: true, cardValid: true, returnValid: true,
    zero: saved && shift.total_minor === 0,
  };
}

type ShiftFields = ReturnType<typeof initialShiftFields>;
type ShiftDraft = { shift?: Shift; fields: ShiftFields };

function sameShiftFields(a: ShiftFields, b: ShiftFields) {
  return a.cash === b.cash && a.card === b.card && a.returned === b.returned && a.comment === b.comment &&
    a.cashValid === b.cashValid && a.cardValid === b.cardValid && a.returnValid === b.returnValid && a.zero === b.zero;
}

function CloseDialog({ userId, shift, points, initialPoint, initialDay, home, lastSaved, readOnly, blocked, canCorrect, correctionBlocked, currency: homeCurrency, onClose, onDone }: {
  userId: string; shift?: Shift; points: ClosePoint[]; initialPoint?: string; initialDay?: string; home: StaffHomeData; readOnly: boolean; blocked: (key: string) => boolean;
  lastSaved?: Shift; canCorrect: (shift: Shift) => boolean; correctionBlocked: (shift: Shift) => boolean;
  currency: string; onClose: () => void;
  onDone: (submission: ShiftSubmission) => void;
}) {
  const qc = useQueryClient();
  const { t, locale, language } = useLocale();
  const onlyPoint = points.length === 1 ? points[0] : undefined;
  const [locationId, setLocationId] = useState(initialPoint ?? onlyPoint?.location_id ?? '');
  const [selectedDay, setSelectedDay] = useState(() => initialDay ?? defaultShiftDay(onlyPoint));
  const dateWasChosen = useRef(initialDay !== undefined);
  const [drafts, setDrafts] = useState<Record<string, ShiftDraft>>({});
  const [confirmSave, setConfirmSave] = useState(false);
  const cardInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const point = points.find(item => item.location_id === locationId);
  const day = shift?.day ?? selectedDay;
  const targetMonth = day && `${day.slice(0, 7)}-01`;
  const history = useQuery({
    queryKey: ['staff', 'history', userId, targetMonth],
    queryFn: () => staffHome(targetMonth),
    enabled: Boolean(!shift && point && day && day <= point.today && targetMonth !== home.month),
  });
  const monthData = targetMonth === home.month ? home : history.data;
  const datePoint = monthData?.locations.find(item => item.location_id === locationId) ?? point;
  const matchesSelection = (item: Shift) => item.status === 'closed' && item.day === day && item.location_id === locationId;
  const record = shift ?? [
    point?.my_today, point?.my_yesterday, point?.recent_corrections?.find(matchesSelection),
    datePoint?.my_today, datePoint?.my_yesterday,
    datePoint?.recent_corrections?.find(matchesSelection),
    monthData?.shifts.find(matchesSelection), lastSaved,
  ].reduce<Shift | undefined>((latest, item) =>
    item && matchesSelection(item) && (!latest || item.revision > latest.revision) ? item : latest, undefined);
  const currentPoint = shift ? home.locations.find(item => item.location_id === shift.location_id) : point;
  const teamDay = (datePoint ?? currentPoint)?.team_days?.find(item => item.day === day);
  const [colleagues, setColleagues] = useState<string[] | null>(null);
  const joining = !teamDay && record?.status !== 'closed' && currentPoint?.till_reported && currentPoint.today === day;
  const editing = record?.status === 'closed';
  const key = record?.id ?? (point && day ? targetKey(point.location_id, day) : '');
  const draftKey = record?.id ?? 'new';
  const draft = drafts[draftKey];
  const original = draft ? draft.shift : record;
  const initial = initialShiftFields(original);
  const { cash, card, returned, comment, cashValid, cardValid, returnValid, zero } = draft?.fields ?? initial;
  const updateFields = (patch: Partial<ShiftFields>) => setDrafts(previous => {
    const active = previous[draftKey];
    // Keep the revision from the start of editing, even if a background read finds a newer one.
    const base = active ? active.shift : record;
    const originalFields = initialShiftFields(base);
    const fields = { ...(active?.fields ?? originalFields), ...patch };
    if (!sameShiftFields(fields, originalFields)) return { ...previous, [draftKey]: { shift: base, fields } };
    if (!active) return previous;
    const remaining = { ...previous };
    delete remaining[draftKey];
    return remaining;
  });
  const draftKeys = Object.keys(drafts);
  const returnAmount = returned || null;
  const returnChanged = returnAmount !== initial.returned;
  const total = sumMinor([cash || '0', card || '0']);
  const hasSalesInput = cash !== '' || card !== '';
  const exceedsLimit = total > maxShiftTotal;
  const restriction = !record && datePoint && day && (
    shiftDateRestriction(datePoint, day, language) ||
    (blocked(key) && t('Проверяем статус отправки смены.', 'Vardiyanın gönderim durumu kontrol ediliyor.')));
  const viewOnly = readOnly || (!!teamDay && !editing) || (editing && !canCorrect(record));
  const checkingDay = !record && history.isLoading;
  const currency = point?.currency ?? homeCurrency;
  const pointTerms = datePoint && (day === datePoint.today ? datePoint.pay_today :
    day === addDays(datePoint.today, -1) ? datePoint.pay_yesterday : undefined);
  const snapshot = original ? original.pay_policy : pointTerms;
  const missingScheme = snapshot?.point_pay_error === 'missing_scheme'
    || (!original && snapshot?.point_pay_error === 'automatic_fallback_mismatch');
  const terms = snapshot && !snapshot.point_pay_error && (original || snapshot.point_pay?.location_id === locationId) ? snapshot : null;
  const rate = original?.rate_bp;
  const fee = original?.shift_fee_minor;
  const showEstimate = Boolean(terms) || (!snapshot && rate != null && fee != null);
  const automatic = terms && 'tiers' in terms && Boolean(terms.automatic);
  const candidates = currentPoint?.colleagues ?? [];
  const teamEntry = !editing && !joining && !teamDay && (candidates.length > 0 || colleagues !== null);
  const validTeam = !teamEntry || (colleagues != null && colleagues.every(id => candidates.some(person => person.id === id)));
  const size = (colleagues?.length ?? 0) + 1;
  const ladder = terms && 'tiers' in terms && terms.automatic && size > 1
    ? terms.automatic.staffing[size as 2 | 3] : undefined;
  const estimate = teamEntry && validTeam && hasSalesInput && !exceedsLimit && cashValid && cardValid &&
    terms && 'tiers' in terms && terms.automatic && (size === 1 || ladder)
    ? calculatePay(total,0,0,{...terms, tiers:ladder ?? terms.tiers}) : null;
  const earned = showEstimate && !exceedsLimit && !automatic ? calculatePay(total, rate ?? 0, fee ?? 0, terms) : null;
  const m = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (joining && currentPoint) {
        const response = await shiftSubmit(userId, currentPoint.location_id, day, '0', '0', null);
        return { response, key, currency, earned: null, day, pointName: currentPoint.location_name, correction: undefined };
      }
      const note = comment.trim() || null;
      const target = original ? { shiftId: original.id, revision: original.revision } : { locationId, day };
      const amounts = { cash: cash || '0', card: card || '0' };
      const response = teamEntry && currentPoint && colleagues
        ? await submitTeamShift(userId,currentPoint.location_id,day,colleagues,amounts.cash,amounts.card,returnAmount ?? '0',note)
        : returnChanged
        ? await recordShiftReturn(userId, target, { ...amounts, returned: returnAmount ?? '0', comment: note })
        : original ? await shiftClose(userId, original.id, amounts.cash, amounts.card, note, original.revision)
          : await shiftSubmit(userId, locationId, day, amounts.cash, amounts.card, note);
      return { response, key, currency, earned, day, pointName: point?.location_name ?? record?.location_name,
        correction: editing ? original : undefined };
    },
    onSuccess: onDone,
    onError:()=>void qc.invalidateQueries({queryKey:['staff']}),
    onSettled: () => { submitting.current = false; },
  });
  const queued = editing ? correctionBlocked(record) : blocked(key);
  const fieldsDisabled = viewOnly || checkingDay || queued || m.isPending;
  const canSave = validTeam && (!teamDay || editing) && !fieldsDisabled && Boolean(key) && !restriction && (!editing || Boolean(draft)) && (joining || (hasSalesInput && cashValid && cardValid
    && !exceedsLimit && validShiftReturn(returned, returnValid) && (total !== 0n || zero)));
  const submit = () => {
    if (!canSave || m.isPending || submitting.current) return;
    if (draftKeys.some(id => joining || id !== draftKey) && !confirmSave) {
      setConfirmSave(true);
      return;
    }
    setConfirmSave(false);
    submitting.current = true;
    m.mutate();
  };
  const entryLabel = joining ? t('Закрыть смену', 'Vardiyayı kapat') : t(...revenueEntryLabel);
  const saveLabel = editing ? t('Сохранить', 'Kaydet') : entryLabel;
  return (<>
    <ConfirmDialog open className="staff-close-dialog" title={shift?.status === 'closed' ? t('Смена', 'Vardiya') : entryLabel}
      confirmLabel={viewOnly ? undefined : saveLabel}
      cancelLabel={viewOnly ? t('Закрыть', 'Kapat') : undefined} busy={m.isPending} error={m.error}
      disabled={!canSave} dirty={draftKeys.length > 0 || colleagues !== null} onClose={onClose} onConfirm={submit}>
      {viewOnly && <p className="faint" role="status">{t('Смена доступна для просмотра.', 'Vardiya görüntülenebilir.')}</p>}
      {shift ? <p className="muted">{dayLabel(shift.day, locale)}{shift.location_name ? `, ${shift.location_name}` : ''}</p> : <>
        {(points.length > 1 || (!point && points.length > 0)) ? <Field label={t('Торговая точка', 'Mağaza')} required>{id => (
          <Select id={id} value={point ? locationId : ''} disabled={m.isPending} onChange={event => {
            const id = event.target.value;
            setLocationId(id);
            setColleagues(null);
            if (m.isError) m.reset();
            if (!dateWasChosen.current) setSelectedDay(defaultShiftDay(points.find(item => item.location_id === id)));
          }}>
            <option value="">{t('Выберите точку', 'Mağaza seçin')}</option>
            {points.map(item => <option key={item.location_id} value={item.location_id}>{item.location_name}</option>)}
          </Select>
        )}</Field> : point && <p className="muted">{point.location_name}</p>}
        {point && <Field label={t('Дата смены', 'Vardiya tarihi')} required error={restriction || undefined}>{(id, describedBy) => (
          <DateInput id={id} required aria-describedby={describedBy} value={day} min={point.opened_on ?? undefined}
            max={point.today} disabled={m.isPending} onChange={value => {
              dateWasChosen.current = true;
              setSelectedDay(value);
              setColleagues(null);
              if (m.isError) m.reset();
            }} />
        )}</Field>}
        {points.length === 0 && <p className="muted">{t('Доступных дат для сдачи смены больше нет. Проверьте статус точки.', 'Vardiya girebileceğiniz tarih kalmadı. Mağazanın durumunu kontrol edin.')}</p>}
      </>}
      {editing && <p className="staff-entered-revenue" role="status"><Badge tone="success">
        {t('Выручка за этот день внесена', 'Bu günün cirosu girildi')}
      </Badge></p>}
      {checkingDay && <p className="faint" role="status">{t('Проверяем выручку за эту дату…', 'Bu tarihin cirosu kontrol ediliyor…')}</p>}
      {editing && queued && <p className="faint" role="status">{t('Проверяем статус отправки смены.', 'Vardiyanın gönderim durumu kontrol ediliyor.')}</p>}
      {teamDay && currentPoint && !editing ? <TeamNotice team={teamDay} point={currentPoint} userId={userId} readOnly={readOnly} showPay />
      : joining || record?.shared_till ? <p role="status">{joining
        ? t('Касса точки уже внесена. Подтвердите, что сегодня работали на этой точке. Повторно выручка не добавится.',
            'Günlük ciro kaydedildi. Bugün bu mağazada çalıştığınızı doğrulayın. Ciro tekrar eklenmez.')
        : t('Вы работали на общей кассе. Выручка записана в основной смене.', 'Ortak kasada çalıştınız. Ciro ilk vardiyada kayıtlı.')}</p>
      : <div key={draftKey}>
        {teamEntry && <TeamChoice candidates={candidates} selected={colleagues} onChange={setColleagues} disabled={fieldsDisabled} />}
        {!validTeam && colleagues && <p role="alert">{t('Список изменился. Выберите коллег заново.', 'Liste değişti. Ekibi tekrar seçin.')}</p>}
        <div className="staff-payments">
          <Field label={t('Наличные', 'Nakit')} error={!cashValid ? t('Укажите сумму наличными.', 'Nakit tutarını girin.') : undefined}>{(id, describedBy) => (
            <MoneyInput id={id} describedBy={describedBy} value={cash} onChange={cash => updateFields({ cash, zero: false })} preserveBlank
              onValidityChange={cashValid => updateFields({ cashValid })} onEnter={() => cardInput.current?.focus()} enterKeyHint="next" currency={currency} placeholder="0" disabled={fieldsDisabled} />
          )}</Field>
          <Field label={t('Картой', 'Kart')} error={!cardValid ? t('Укажите сумму по карте.', 'Kart tutarını girin.') : undefined}>{(id, describedBy) => (
            <MoneyInput id={id} inputRef={el => { cardInput.current = el; }} describedBy={describedBy} value={card} onChange={card => updateFields({ card, zero: false })} preserveBlank
              onValidityChange={cardValid => updateFields({ cardValid })} onEnter={() => cardInput.current?.blur()} currency={currency} placeholder="0" disabled={fieldsDisabled} />
          )}</Field>
        </div>
        <ShiftOptionalFields currency={currency} returned={returned} comment={comment} returnValid={returnValid} disabled={fieldsDisabled}
          onReturnChange={returned => updateFields({ returned: returned || null })}
          onReturnValidityChange={returnValid => updateFields({ returnValid })} onCommentChange={comment => updateFields({ comment })} />
        {hasSalesInput && cashValid && cardValid && total === 0n && !fieldsDisabled && <Checkbox
          label={t('Продаж за смену не было', 'Bu vardiyada satış yapılmadı')} checked={zero} onChange={zero => updateFields({ zero })} />}
        {exceedsLimit ? <p className="danger-text" role="alert">{t(`Сумма смены не может превышать ${formatMoneyShort(maxShiftTotal, currency, locale)}.`, `Vardiya tutarı en fazla ${formatMoneyShort(maxShiftTotal, currency, locale)} olabilir.`)}</p> :
          <div className="day-total-line"><span>{t('Выручка смены', 'Vardiya cirosu')}</span><Money minor={total} currency={currency} strong /></div>}
        {(original?.counts_as_exit === false || snapshot?.additional_point) && <p className="faint">{t('Выход за эту дату уже учтён на другой точке.', 'Bu tarihin vardiya ücreti başka bir mağazada hesaplandı.')}</p>}
        {missingScheme ? <p className="faint" role="status">{t('Схема оплаты точки не назначена. Выручку можно сдать.',
          'Mağazanın ücret planı henüz atanmamış. Ciroyu gönderebilirsiniz.')}</p>
          : automatic && <p className="faint">{t('Заработок рассчитывается по общей кассе дня и составу смены.', 'Kazanç günlük toplam ciro ve çalışan sayısına göre hesaplanır.')}</p>}
        {estimate !== null && <div className="earn-line"><span>{t('Ваше начисление · предварительно', 'Tahmini kazancınız')}</span>
          <Money minor={estimate} currency={currency} strong /></div>}
        {earned !== null && <div className="earn-line"><span>{t('Ожидаемое начисление', 'Tahmini kazanç')}</span><Money minor={earned} currency={currency} strong /></div>}
      </div>}
    </ConfirmDialog>
    {confirmSave && <ConfirmDialog open
      title={t('Сохранить эту смену?', 'Bu vardiya kaydedilsin mi?')}
      confirmLabel={saveLabel}
      cancelLabel={t('Вернуться', 'Geri dön')}
      disabled={!canSave} onClose={() => setConfirmSave(false)} onConfirm={submit}>
      <p>{t('Сохранение этой смены отбросит остальной черновик.', 'Bu vardiyayı kaydetmek diğer taslağı siler.')}</p>
    </ConfirmDialog>}
  </>);
}

type PointRevenue = (month: string) => ReactNode;

export function StaffHome({ pointRevenue }: { pointRevenue?: PointRevenue } = {}) {
  const { me } = useSession();
  return me && <StaffShifts key={me.user.id} userId={me.user.id} pointRevenue={pointRevenue} />;
}

type QueueSnapshot = Awaited<ReturnType<typeof queuedOps>>;
type SavedShift = { shift: Shift; currency: string; pointName?: string };
type QueuedShift = Omit<ShiftSubmission, 'response'> & { previousQueue: QueueSnapshot | undefined };
type ShiftResult = { saved: SavedShift; queued?: never } | { saved?: never; queued: QueuedShift };

function ShiftReceipt({ day, pointName, amount, currency, queued = false, missingScheme = false, announce = false, children }: {
  day: string; pointName?: string; amount: MinorInput | null; currency: string; queued?: boolean; missingScheme?: boolean;
  announce?: boolean; children?: ReactNode;
}) {
  const { t, locale } = useLocale();
  const receipt = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!announce) return;
    receipt.current?.focus({ preventScroll: true });
    receipt.current?.scrollIntoView({ block: 'nearest' });
  }, [announce]);
  return <article ref={receipt} tabIndex={announce ? -1 : undefined} className="shift-receipt"
    data-state={queued ? 'queued' : 'closed'}>
    <div className="shift-receipt-summary" role={announce ? 'status' : undefined}>
      <div className="shift-receipt-identity">
        <strong>{!queued && <Check size={16} aria-hidden />}{queued ? t('Итог сохранён на телефоне', 'Vardiya bu cihazda kaydedildi')
          : missingScheme ? t('Смена принята', 'Vardiya kaydedildi') : t('Смена закрыта', 'Vardiya kapatıldı')}</strong>
        <time dateTime={day}>{dayLabel(day, locale)}</time>
        {pointName && <span>{pointName}</span>}
      </div>
      {amount !== null && <div className="shift-receipt-pay">
        <span>{queued ? t('Расчётное начисление', 'Tahmini kazanç') : t('Начислено', 'Tahakkuk eden kazanç')}</span>
        <Money minor={amount} currency={currency} short strong />
      </div>}
      {queued && <p className="faint">{t('Отправится при подключении к интернету.', 'İnternet bağlantısı kurulunca gönderilecek.')}</p>}
      {missingScheme && <p className="faint">{t('Начисление появится после назначения схемы точки.',
        'Kazanç, mağazanın ücret planı atandıktan sonra görünür.')}</p>}
    </div>
    {children}
  </article>;
}

function closedReceipts(home: StaffHomeData, saved?: SavedShift) {
  const receipts = new Map<string, SavedShift>();
  for (const point of home.locations) {
    for (const shift of [point.my_today, ...(point.recent_corrections ?? [])]) {
      if (shift?.status === 'closed' && (receipts.get(shift.id)?.shift.revision ?? -1) <= shift.revision) {
        receipts.set(shift.id, { shift, currency: point.currency, pointName: point.location_name });
      }
    }
  }
  if (saved && (receipts.get(saved.shift.id)?.shift.revision ?? -1) < saved.shift.revision) receipts.set(saved.shift.id, saved);
  return [...receipts.values()].sort((a, b) => b.shift.day.localeCompare(a.shift.day));
}

type OpenShift = (shift: Shift) => void;

function ShiftHistory({ userId, current, pointRevenue, onOpenShift, readOnly }: {
  userId: string; readOnly: boolean; current?: StaffHomeData; pointRevenue?: PointRevenue; onOpenShift: OpenShift;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState('');
  const currentMonth = current?.month ?? monthStart();
  const firstOfMonth = current?.today?.endsWith('-01');
  const defaultMonth = firstOfMonth ? shiftMonth(currentMonth, -1) : currentMonth;
  const lastDay = current?.locations.reduce((latest, point) => point.today > latest ? point.today : latest, current.today ?? '') || undefined;
  const month = selectedMonth ?? defaultMonth;
  const currentView = month === currentMonth;
  const history = useQuery({
    queryKey: ['staff', 'history', userId, month],
    enabled: expanded && !currentView,
    queryFn: () => staffHome(month),
    refetchInterval: 120_000,
  });
  return <details className="home-disclosure staff-period" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary data-tour-target="payroll-history">
      <span className="staff-disclosure-label"><CalendarDays size={20} aria-hidden /><strong>{t('Мои смены', 'Vardiyalarım')}</strong></span>
      <ChevronDown size={18} aria-hidden />
    </summary>
    {expanded && <div className="home-disclosure-body">
      <MonthNav month={month} max={lastDay ? `${lastDay.slice(0, 7)}-01` : currentMonth} onChange={next => {
        setSelectedMonth(next);
        setSelectedDay('');
      }} />
      <Field label={t('Перейти к дате смены', 'Vardiya tarihine git')}>{id => (
        <DateInput id={id} value={selectedDay} max={lastDay} onChange={day => {
          if (lastDay && day > lastDay) return;
          if (day) setSelectedMonth(`${day.slice(0, 7)}-01`);
          setSelectedDay(day);
        }} />
      )}</Field>
      {selectedDay && (currentView ? current : history.data)?.locations.map(point => {
        const team = point.team_days?.find(item => item.day === selectedDay);
        return team && <TeamNotice key={point.location_id + selectedDay} userId={userId} team={team} point={point} readOnly={readOnly} showPay />;
      })}
      {currentView ? current && <ShiftMonth data={current} current day={selectedDay} onOpenShift={onOpenShift} /> : history.isPaused && !history.data
        ? <p className="faint" role="status">{t('Для загрузки этого месяца нужна связь.', 'Bu ayı yüklemek için internet bağlantısı gerekiyor.')}</p>
        : <DataState query={history}>{(data) => <ShiftMonth data={data} day={selectedDay} onOpenShift={onOpenShift} />}</DataState>}
      {pointRevenue?.(month)}
    </div>}
  </details>;
}

export function MonthlyDetails({ label, total, currency, children }: {
  label: string; total: MinorInput; currency: string; children: ReactNode;
}) {
  return <details className="monthly-details">
    <summary>
      <span className="monthly-details-values"><span>{label}</span><Money minor={total} currency={currency} short strong /></span>
      <ChevronDown size={16} aria-hidden />
    </summary>
    {children}
  </details>;
}

function ShiftMonth({ data: d, current, day, onOpenShift }: {
  data: StaffHomeData; current?: boolean; day: string; onOpenShift: OpenShift;
}) {
  const { t, locale } = useLocale();
  const dateId = useId();
  const selectedDate = useRef<HTMLTimeElement>(null);
  const shiftCount = `${d.month_shifts} ${d.month_shifts % 10 === 1 && d.month_shifts % 100 !== 11 ? 'смена' : [2, 3, 4].includes(d.month_shifts % 10) && ![12, 13, 14].includes(d.month_shifts % 100) ? 'смены' : 'смен'}`;
  const revenue = formatMoneyShort(d.month_revenue_minor, d.currency, locale);
  const activity = t(`${shiftCount}, выручка смен ${revenue}`, `${d.month_shifts} vardiya, ciro ${revenue}`);
  const terms = current && d.locations.length > 0 && t('По точке смены', 'Vardiyanın mağazasına göre');
  const shiftsByDate = new Map<string, Shift[]>();
  for (const shift of d.shifts) {
    const shifts = shiftsByDate.get(shift.day);
    if (shifts) shifts.push(shift);
    else shiftsByDate.set(shift.day, [shift]);
  }
  const hasSelectedDate = shiftsByDate.has(day);
  useEffect(() => {
    selectedDate.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [day, d.month, hasSelectedDate]);
  return (
    <>
      {day && !hasSelectedDate && <p className="faint" role="status">{t('За эту дату закрытых смен нет.', 'Bu tarihte kapanmış vardiya yok.')}</p>}
      {shiftsByDate.size > 0 ? (
        <ul className="staff-history-list" aria-label={t('Смены за месяц', 'Aylık vardiyalar')}>
          {[...shiftsByDate].sort(([first], [second]) => second.localeCompare(first)).map(([date, shifts]) => (
            <li className="staff-history-day" key={date} data-selected={date === day}>
              <time className="staff-history-date" id={`${dateId}-${date}`} dateTime={date}
                aria-current={date === day ? 'date' : undefined} ref={date === day ? selectedDate : undefined}>
                {dayLabel(date, locale)}
              </time>
              <ul className="staff-history-entries" aria-labelledby={`${dateId}-${date}`}>
                {shifts.map(shift => <ShiftHistoryEntry key={shift.id} shift={shift} currency={d.currency}
                  dateId={`${dateId}-${date}`} onOpenShift={onOpenShift} />)}
              </ul>
            </li>
          ))}
        </ul>
      ) : !day && <p className="faint" role="status">{t('Закрытых смен в этом месяце пока нет.', 'Bu ay henüz kapanmış vardiya yok.')}</p>}
      <div className="earn-card staff-month-summary" aria-label={t('Начислено за месяц', 'Aylık kazanç')}>
        <div className="staff-month-total">
          <span>{t(`Начислено за ${monthLabel(d.month, false)}`, `${monthLabel(d.month, false, locale)} ayı kazancı`)}</span>
          <Money minor={d.month_earned_minor} currency={d.currency} short strong />
        </div>
        {(d.month_shifts > 0 || d.shifts.length > 0) && <span className="faint">{activity}</span>}
        {terms && <span className="faint">{terms}</span>}
      </div>
      <PayrollSchedule month={d.month} amounts={splitPayroll(d.month, d.shifts)} currency={d.currency} />
    </>
  );
}

function ShiftHistoryEntry({ shift, dateId, currency, onOpenShift }: {
  shift: Shift; dateId: string; currency: string; onOpenShift: OpenShift;
}) {
  const { t } = useLocale();
  return <li className="staff-history-row">
    <button type="button" className="staff-history-entry" aria-haspopup="dialog" aria-describedby={dateId} onClick={() => onOpenShift(shift)}>
      <span className="staff-history-summary">
        <span className="staff-history-details">
          {shift.location_name && <strong>{shift.location_name}</strong>}
          <span>{shift.shared_till ? t('Общая касса', 'Ortak kasa') : <>{t('Выручка', 'Ciro')} <Money minor={shift.total_minor} currency={currency} short /></>}</span>
          {shift.counts_as_exit === false && <span>{t('Дополнительная точка', 'Ek mağaza')}</span>}
          {shift.return_minor ? <span>{t('Возврат', 'İade')} <Money minor={shift.return_minor} currency={currency} short /></span> : null}
        </span>
        <span className="staff-history-pay">{shift.earned_minor === null ? (shift.pay_policy?.point_pay_error === 'missing_scheme'
          ? t('Схема оплаты точки не назначена', 'Mağazanın ücret planı henüz atanmamış')
          : shift.pay_policy && 'automatic' in shift.pay_policy && shift.pay_policy.automatic
            ? t('Ожидает сверки кассы и состава', 'Ciro ve ekip onayı bekleniyor')
            : t('Ожидает расчёта', 'Hesaplama bekleniyor'))
          : <><span>{t('Начислено', 'Kazanç')}</span><Money minor={shift.earned_minor} currency={currency} short strong /></>}</span>
      </span>
      <ChevronRight size={18} aria-hidden />
    </button>
  </li>;
}

function StaffShifts({ userId, pointRevenue }: { userId: string; pointRevenue?: PointRevenue }) {
  const qc = useQueryClient();
  const { can, scopeRevision } = useSession();
  const { t, locale, language } = useLocale();
  const { readOnly: partnerPaused } = useOwnPartnerLifecycle();
  const mayCloseShifts = can('shift.work');
  const readOnly = partnerPaused || !mayCloseShifts;
  const q = useQuery({ queryKey: ['staff', 'home', userId], queryFn: () => staffHome(null), refetchInterval: 15_000, refetchOnWindowFocus: 'always' });
  const queueKey = ['staff', 'pending', userId];
  const pending = useQuery({
    queryKey: queueKey,
    queryFn: () => queuedOps(userId),
    networkMode: 'always',
    structuralSharing: false,
  });
  useEffect(()=>onOutboxChange(()=>void qc.invalidateQueries({queryKey:['staff']})),[qc]);
  const queuedShift = (key: string) => pending.data?.some(op => (op.kind === 'shift_team_submit' || op.kind === 'shift_submit' ||
    (op.kind === 'shift_record_with_return' && !op.payload.shift))
    ? targetKey(String(op.payload.location), String(op.payload.day)) === key : op.payload.shift === key);
  const [closing, setClosing] = useState<{ shift?: Shift; locationId?: string; day?: string } | null>(null);
  const [result, setResult] = useState<ShiftResult | null>(null);
  const queuedResult = result?.queued;
  // A cached empty queue can predate the write. Only a later successful read can retire this result.
  const queueResolved = !!queuedResult && pending.isSuccess && pending.data !== queuedResult.previousQueue && !queuedShift(queuedResult.key);
  const correctionMonth = queuedResult?.correction && `${queuedResult.day.slice(0, 7)}-01`;
  const useHistoricalMonth = Boolean(correctionMonth && q.data && correctionMonth !== q.data.month);
  const correctedHistory = useQuery({
    queryKey: ['staff', 'history', userId, correctionMonth],
    queryFn: () => staffHome(correctionMonth ?? null),
    enabled: useHistoricalMonth && queueResolved,
    staleTime: 0,
  });
  const correctionData = useHistoricalMonth ? correctedHistory : q;
  const shiftRefreshed = queueResolved && !correctionData.isFetching && (!queuedResult.correction || (correctionData.isSuccess && !correctionData.isPaused));
  useEffect(() => {
    if (shiftRefreshed) setResult(current => current?.queued === queuedResult ? null : current);
  }, [shiftRefreshed, queuedResult]);
  const shownQueued = queueResolved ? undefined : queuedResult;
  const queuedCorrection = queuedResult?.correction && !shiftRefreshed ? queuedResult : undefined;
  const latestCorrectionShift = queuedCorrection?.correction && correctionData.data?.shifts.find(shift =>
    shift.id === queuedCorrection.correction?.id && shift.revision > queuedCorrection.correction.revision);
  const previousReceipt = queuedCorrection?.correction && {
    shift: latestCorrectionShift ?? queuedCorrection.correction, currency: queuedCorrection.currency, pointName: queuedCorrection.pointName,
  };
  const saved = result?.saved;
  const shiftBlocked = (key: string) => !pending.isSuccess || Boolean(queuedShift(key)) || (queuedResult?.key === key && !shiftRefreshed);
  const dateBlocked = (key: string) => shiftBlocked(key) || Boolean(saved && key === targetKey(saved.shift.location_id, saved.shift.day));
  const correctionBlocked = (shift: Shift) => shiftBlocked(shift.id) || shiftBlocked(targetKey(shift.location_id, shift.day));
  const receipts = q.data ? closedReceipts(q.data, saved ?? previousReceipt) : [];
  const assignedPoint = (shift: Shift) => q.data?.locations.find(point => point.location_id === shift.location_id);
  const canEdit = (shift: Shift) => shift.status === 'closed' && !shift.shared_till && !readOnly && Boolean(assignedPoint(shift));
  const openShiftRecord = (shift: Shift) => {
    const receipt = receipts.find(({ shift: latest }) => latest.id === shift.id && latest.revision > shift.revision);
    const target = receipt?.shift ?? shift;
    setClosing({ shift: { ...target, location_name: assignedPoint(target)?.location_name ?? target.location_name } });
  };
  const available = q.data?.locations.map(point => ({ ...point, dates: availableDates(point, q.data.shifts, dateBlocked) }))
    .filter(point => !point.awaiting_opening_date && (!point.opened_on || point.opened_on <= point.today)) ?? [];
  const openShift = q.data?.open_shift?.id === saved?.shift.id ? null : q.data?.open_shift;
  const accessDenied = q.error && ['unauthenticated', 'forbidden'].includes(toAppError(q.error).code);
  const todayPoints = openShift ? available.filter(point => point.location_id === openShift.location_id && openShift.day === point.today) : available;
  const allReported = todayPoints.length > 0 && todayPoints.every(point => point.till_reported);
  const ownPending = todayPoints.some(point => !point.team_days?.some(team => team.day === point.today)
    && (!point.my_today || point.my_today.status === 'open'));
  const showCloseAction = !readOnly && !accessDenied && (Boolean(openShift) || available.length > 0);

  return (
    <div className="home staff-home">
      <header className="home-head">
        <h1>{t('Смена', 'Vardiya')}</h1>
        <time className="home-date" dateTime={q.data?.today}>{new Date(q.data?.today ? `${q.data.today}T12:00:00Z` : Date.now()).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', ...(q.data?.today ? { timeZone: 'UTC' } : {}) })}</time>
      </header>

      <div className="home-body">
        {!accessDenied && (q.data || pointRevenue) && <ShiftHistory userId={userId} readOnly={readOnly} current={q.data} pointRevenue={pointRevenue}
          onOpenShift={openShiftRecord} />}
        <DataState query={q} skeleton={4}>
          {(d) => {
            const queuedClose = shownQueued?.correction ? undefined : shownQueued;
            const queuedConfirmed = queuedClose && receipts.some(({ shift }) => queuedClose.key === shift.id || queuedClose.key === targetKey(shift.location_id, shift.day));
            const queuedReceipt = queuedConfirmed ? undefined : queuedClose;
            const corrections = pending.data?.filter(op => (op.kind === 'shift_close_versioned' || op.kind === 'shift_record_with_return') &&
              typeof op.payload.shift === 'string' && op.payload.shift !== openShift?.id) ?? [];
            const correctionNotice = (id: string) => {
              const operation = corrections.find(op => op.payload.shift === id);
              if (operation && queuedOperationState(operation) === 'blocked') {
                return t('Исправление выручки требует сверки. Откройте очередь отправки.', 'Ciro düzeltmesini kontrol etmek için gönderim kuyruğunu açın.');
              }
              if (queuedCorrection?.key === id && queueResolved) {
                return t('Проверяем статус отправки исправления.', 'Düzeltmenin gönderim durumu kontrol ediliyor.');
              }
              if (operation || queuedCorrection?.key === id) {
                return t('Исправление выручки сохранено на телефоне. Статус обновится после ответа сервера.',
                  'Ciro düzeltmesi bu cihazda kaydedildi. Sunucu yanıt verdiğinde durum güncellenecek.');
              }
            };
            const preferredReceipt = queuedCorrection?.key ?? saved?.shift.id ?? corrections[0]?.payload.shift;
            const primaryReceipt = queuedReceipt ? undefined : receipts.find(({ shift }) => shift.id === preferredReceipt) ?? receipts[0];
            const otherReceipts = receipts.filter(receipt => receipt !== primaryReceipt);
            const missingCorrectionReceipt = [queuedCorrection?.key, ...corrections.map(op => op.payload.shift)].find(id =>
              typeof id === 'string' && (readOnly || Boolean(openShift) || !receipts.some(({ shift }) => shift.id === id)));
            const renderReceipt = ({ shift, currency, pointName }: SavedShift) => {
              const notice = correctionNotice(shift.id);
              const location = d.locations.find(item => item.location_id === shift.location_id);
              const team = location?.team_days?.find(item => item.day === shift.day);
              if (team && !team.included) return null;
              const estimate = team?.estimate ?? (location?.today === shift.day ? location.till_estimate_minor : null);
              return <ShiftReceipt key={shift.id} day={shift.day} pointName={pointName} amount={shift.earned_minor}
                currency={currency} announce={saved?.shift.id === shift.id}
                missingScheme={shift.earned_minor === null && shift.pay_policy?.point_pay_error === 'missing_scheme'}>
                {team && location && <TeamNotice team={team} point={location} userId={userId} readOnly={readOnly} />}
                {notice && <p className="faint" role="status">{notice}</p>}
                {shift.earned_minor === null && estimate != null && <p role="status">
                  {t('Предварительно за смену', 'Tahmini vardiya kazancı')} <Money minor={estimate} currency={currency} strong />
                </p>}
                {canEdit(shift) && <Button size="sm" disabled={correctionBlocked(shift)}
                  onClick={() => openShiftRecord(shift)}>{t('Исправить смену', 'Vardiyayı düzelt')}</Button>}
                {shift.earned_minor === null && shift.pay_policy && 'tiers' in shift.pay_policy && shift.pay_policy.automatic
                  && <p className="faint">{t('Начисление появится после подтверждения общей кассы и состава.', 'Kazanç toplam ciro ve çalışanlar onaylandıktan sonra görünür.')}</p>}
              </ShiftReceipt>;
            };
            return (
              <>
                {readOnly ? <div className="alert tone-info" role="status">
                  <div className="alert-body">{mayCloseShifts
                    ? t('Кабинет доступен для просмотра. Отправка смен приостановлена.', 'Hesap görüntülemeye açık. Vardiya gönderimi durduruldu.')
                    : t('Вы можете смотреть свои начисления. Для внесения выручки обратитесь к франчайзи.', 'Kazancınızı görüntüleyebilirsiniz. Ciro girmek için franchise işletmecinizle görüşün.')}
                  </div>
                </div> : <>
                  {!d.locations.length && !openShift && <EmptyState title={t('Вам пока не назначены точки', 'Henüz atanmış mağazanız yok')} text={t('Попросите франчайзи добавить вас на точку.', 'İşletme sahibinizden sizi bir mağazaya atamasını isteyin.')} />}
                  <StaffDailyGoal userId={userId} scopeRevision={scopeRevision} activePoint={openShift?.location_id}
                    pointName={openShift?.location_name ?? (d.locations.length === 1 ? d.locations[0].location_name : undefined)} />
                  {d.locations.map(point => point.team_days?.filter(team => !receipts.some(r =>
                    r.shift.location_id === point.location_id && r.shift.day === team.day && team.included)).map(team =>
                    team.day === point.today || team.disputed ? <TeamNotice key={team.day} team={team} point={point}
                      userId={userId} readOnly={readOnly} showPay /> : null))}
                  {todayPoints.filter(point => point.till_reported && !point.team_days?.some(team => team.day === point.today)
                    && point.my_today?.status !== 'closed').map(point =>
                    <p className="staff-shift-note" role="status" key={point.location_id}>
                      {todayPoints.length > 1 && point.location_name + ' · '}
                      {t('Касса за сегодня внесена. Если вы работали, закройте свою смену до конца дня.',
                        'Bugünün cirosu kaydedildi. Çalıştıysanız gün sonuna kadar vardiyanızı kapatın.')}
                    </p>)}
                  {openShift ? d.locations.find(point => point.location_id === openShift.location_id)?.today !== openShift.day && (
                    <p className="staff-shift-note" role="status">{t(`К сдаче смена за ${formatDate(openShift.day, locale)}.`, `${formatDate(openShift.day, locale)} tarihli vardiya gönderilmeyi bekliyor.`)}</p>
                  ) : d.locations.map(point => {
                    if (available.some(item => item.location_id === point.location_id)) return null;
                    const restriction = shiftDateRestriction(point, point.today, language) ?? shiftDateRestriction(point, addDays(point.today, -1), language);
                    return restriction && <p key={point.location_id} className="staff-shift-note" role="status">{point.location_name} · {restriction}</p>;
                  })}
                </>}
                {queuedReceipt && <ShiftReceipt day={queuedReceipt.day} pointName={queuedReceipt.pointName}
                  amount={queuedReceipt.earned} currency={queuedReceipt.currency} queued announce />}
                {!readOnly && !openShift && <>
                  {primaryReceipt && renderReceipt(primaryReceipt)}
                  {otherReceipts.length > 0 && <details className="home-disclosure">
                    <summary><strong>{t('Другие закрытые смены', 'Diğer kapanan vardiyalar')}</strong><ChevronDown size={18} aria-hidden /></summary>
                    <div className="home-disclosure-body">{otherReceipts.map(renderReceipt)}</div>
                  </details>}
                </>}

                {!readOnly && <MissingRevenue hint={openShift ? t(`Сначала сдайте смену за ${formatDate(openShift.day, locale)}.`, `Önce ${formatDate(openShift.day, locale)} tarihli vardiyayı gönderin.`)
                  : t('Выберите дату, если вы работали в этот день.', 'Çalıştığınız günü seçin.')}
                  points={d.locations.map(point => ({ id: point.location_id, name: point.location_name, count: point.missing_count,
                    dates: (point.missing_periods ?? []).map(({ from, until }) => {
                      const label = formatDate(from, locale) + (until === from ? '' : ` – ${formatDate(until, locale)}`);
                      if (openShift || !available.some(item => item.location_id === point.location_id)) return { label };
                      return { label, disabled: !pending.isSuccess, onSelect: () => setClosing({ locationId: point.location_id, day: from }) };
                    }),
                  }))} />}

                {pending.isError && <Alert tone="danger" title={t('Не удалось проверить очередь смен', 'Vardiya kuyruğu kontrol edilemedi')}
                  action={<Button size="sm" onClick={() => void pending.refetch()}>{t('Повторить', 'Tekrar dene')}</Button>} />}
                {typeof missingCorrectionReceipt === 'string' && <p role="status">{correctionNotice(missingCorrectionReceipt)}</p>}
                {!queuedClose && pending.data?.some(op => (op.kind === 'shift_team_submit' || op.kind === 'shift_submit' ||
                  (op.kind === 'shift_record_with_return' && !op.payload.shift) ||
                  op.payload.shift === d.open_shift?.id && d.open_shift) && !op.lastError) && <p role="status">{t('Итог ожидает отправки. Экран обновится после подтверждения сервера.', 'Vardiya gönderilmeyi bekliyor. Sunucu onayladığında ekran güncellenecek.')}</p>}
              </>
            );
          }}
        </DataState>
      </div>
      {showCloseAction && <div className="staff-shift-dock">
        <Button variant="primary" block className="btn-lg" data-tour-target="shift-close"
          disabled={openShift ? shiftBlocked(openShift.id) : !pending.isSuccess}
          onClick={() => setClosing(openShift ? { shift: openShift } : {})}>
          {allReported ? (ownPending ? t('Закрыть смену', 'Vardiyayı kapat') : t('Выбрать дату смены', 'Tarihe göre vardiya'))
            : todayPoints.some(point => point.till_reported) ? t('Выбрать точку', 'Mağaza seç') : t(...revenueEntryLabel)}
          <ArrowRight size={18} aria-hidden />
        </Button>
      </div>}
      {closing && q.data && (
        <CloseDialog key={closing.shift?.id ?? 'new'} userId={userId} shift={closing.shift} initialPoint={closing.locationId} initialDay={closing.day}
          home={q.data} lastSaved={saved?.shift} readOnly={readOnly}
          points={closing.shift ? [] : available} blocked={dateBlocked} canCorrect={canEdit} correctionBlocked={correctionBlocked}
          currency={q.data.locations.find(point => point.location_id === closing.shift?.location_id)?.currency ?? q.data.currency}
          onClose={() => setClosing(null)}
          onDone={({ response, ...submitted }) => {
            setClosing(null);
            setResult('queued' in response
              ? { queued: { ...submitted, previousQueue: qc.getQueryData<QueueSnapshot>(queueKey) } }
              : { saved: { shift: response.shift, currency: response.currency ?? submitted.currency, pointName: response.shift.location_name ?? submitted.pointName } });
            for (const name of ['staff', 'staff-list', 'team-days', 'notifications', 'automatic-pay-days', 'team-revenue', 'revenue', 'finance', 'manager-economy', 'royalty', 'rating']) {
              void qc.invalidateQueries({ queryKey: [name] });
            }
          }} />
      )}
    </div>
  );
}
