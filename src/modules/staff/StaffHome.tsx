// Экран сотрудника: закрытие смены с выручкой и личные начисления.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown } from 'lucide-react';
import { calculatePay } from './Motivation';
import { addDays, dayLabel, formatDate, monthLabel, monthStart, shiftMonth } from '../../platform/dates';
import { localized, useLocale, type Language } from '../../platform/locale';
import { formatMoneyShort, sumMinor, type MinorInput } from '../../platform/money';
import { useSession } from '../../platform/session';
import { ActionError, Alert, Button, ConfirmDialog, DataState, DateInput, EmptyState, Field, Input, Money, MoneyInput, Checkbox, Select } from '../../ui';
import { MissingRevenue } from '../../ui/MissingRevenue';
import { onOutboxChange, queuedOperationState, queuedOps } from '../../platform/outbox';
import { shiftCancel, shiftClose, shiftSubmit, staffHome, type CloseResult, type Shift, type StaffHomeData } from './api';
import { MonthNav } from '../revenue/components';
import { useOwnPartnerLifecycle } from '../revenue/partnerLifecycle';
import { ShiftReturnField, validShiftReturn } from './ShiftReturnField';
import { recordShiftReturn } from './shiftReturns';
import { PayrollSchedule } from './PayrollSchedule';
import { splitPayroll } from './payrollPeriods';
import './shift-home.css';

/** Advisory UI only: the server checks its clock after locking the shift. */
function canCorrect(shift: Shift) {
  return shift.status === 'closed' && !!shift.closed_at && Date.now() < Date.parse(shift.closed_at) + 5 * 60_000;
}

function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => { const h = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(h); }, [ms]);
}

type ShiftPoint = StaffHomeData['locations'][number];
type ClosePoint = ShiftPoint & { dates: string[] };
type ShiftSubmission = {
  response: CloseResult | { queued: true }; earned: bigint | null; key: string; currency: string; day: string; pointName?: string;
  correction?: Shift;
};
const maxShiftTotal = 100_000_000_000n;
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

function CloseDialog({ userId, shift, points, initialPoint, initialDay, home, lastSaved, readOnly, blocked, correctionBlocked, currency: homeCurrency, onClose, onCorrect, onDone }: {
  userId: string; shift?: Shift; points: ClosePoint[]; initialPoint?: string; initialDay?: string; home: StaffHomeData; readOnly: boolean; blocked: (key: string) => boolean;
  lastSaved?: Shift; correctionBlocked: (shift: Shift) => boolean; onCorrect: (shift: Shift) => void;
  currency: string; onClose: () => void;
  onDone: (submission: ShiftSubmission) => void;
}) {
  const qc = useQueryClient();
  const { t, locale, language } = useLocale();
  const editing = shift?.status === 'closed';
  const initialCash = editing ? String(shift.cash_minor) : '';
  const initialCard = editing ? String(shift.card_minor) : '';
  const onlyPoint = points.length === 1 ? points[0] : undefined;
  const [locationId, setLocationId] = useState(initialPoint ?? onlyPoint?.location_id ?? '');
  const [selectedDay, setSelectedDay] = useState(() => initialDay ?? defaultShiftDay(onlyPoint));
  const dateWasChosen = useRef(initialDay !== undefined);
  const [cash, setCash] = useState(initialCash);
  const [card, setCard] = useState(initialCard);
  const [confirmCorrection, setConfirmCorrection] = useState(false);
  const initialReturn = shift?.return_minor ? String(shift.return_minor) : null;
  const [returned, setReturned] = useState<string | null>(initialReturn);
  const [returnValid, setReturnValid] = useState(true);
  const returnAmount = returned || null;
  const returnChanged = returnAmount !== initialReturn;
  const [cashValid,setCashValid]=useState(true); const [cardValid,setCardValid]=useState(true); const [zero,setZero]=useState(false);
  const [comment, setComment] = useState(shift?.comment ?? '');
  const cardInput = useRef<HTMLInputElement>(null);
  const commentInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const total = sumMinor([cash || '0', card || '0']);
  const hasSalesInput = cash !== '' || card !== '';
  const exceedsLimit = total > maxShiftTotal;
  const point = points.find(item => item.location_id === locationId);
  const day = shift?.day ?? selectedDay;
  const targetMonth = day && `${day.slice(0, 7)}-01`;
  const history = useQuery({
    queryKey: ['staff', 'history', userId, targetMonth],
    queryFn: () => staffHome(targetMonth),
    enabled: Boolean(!shift && point && day && targetMonth !== home.month && !shiftDateRestriction(point, day)),
  });
  const monthData = targetMonth === home.month ? home : history.data;
  const datePoint = monthData?.locations.find(item => item.location_id === locationId) ?? point;
  const matchesSelection = (item: Shift) => item.status === 'closed' && item.day === day && item.location_id === locationId;
  const closedShift = !shift && [
    point?.my_today, point?.my_yesterday, point?.recent_corrections?.find(matchesSelection),
    datePoint?.my_today, datePoint?.my_yesterday,
    datePoint?.recent_corrections?.find(matchesSelection),
    monthData?.shifts.find(matchesSelection), lastSaved,
  ].reduce<Shift | undefined>((latest, item) =>
    item && matchesSelection(item) && (!latest || item.revision > latest.revision) ? item : latest, undefined);
  const key = shift?.id ?? (point && day ? targetKey(point.location_id, day) : '');
  const restriction = !shift && datePoint && day && (
    (closedShift && t('Ваша смена на этой точке за эту дату уже сдана.', 'Bu mağazadaki vardiyanız bu tarih için zaten kaydedildi.')) ||
    shiftDateRestriction(datePoint, day, language) ||
    (blocked(key) && t('Проверяем статус отправки смены.', 'Vardiyanın gönderim durumu kontrol ediliyor.')));
  const correctionExpired = editing && !canCorrect(shift);
  const correctionPointUnavailable = editing && !home.locations.some(item => item.location_id === shift.location_id);
  const selectedCorrectionAvailable = closedShift && !readOnly && canCorrect(closedShift) && !correctionBlocked(closedShift);
  const contactSupervisor = t('Обратитесь к руководителю за исправлением. Выручку может изменить франчайзи или менеджер по франшизе.',
    'Düzeltme için yöneticinize başvurun. İşletme sahibi veya franchise yöneticisi ciroyu düzeltebilir.');
  const currency = point?.currency ?? homeCurrency;
  const pointTerms = datePoint && (day === datePoint.today ? datePoint.pay_today :
    day === addDays(datePoint.today, -1) ? datePoint.pay_yesterday : undefined);
  const snapshot = shift ? shift.pay_policy : !closedShift ? pointTerms : undefined;
  const missingScheme = snapshot?.point_pay_error === 'missing_scheme'
    || (!shift && snapshot?.point_pay_error === 'automatic_fallback_mismatch');
  const terms = snapshot && !snapshot.point_pay_error && (shift || snapshot.point_pay?.location_id === locationId) ? snapshot : null;
  const rate = shift?.rate_bp;
  const fee = shift?.shift_fee_minor;
  const showEstimate = Boolean(terms) || (!snapshot && rate != null && fee != null);
  const automatic = terms && 'tiers' in terms && Boolean(terms.automatic);
  const earned = showEstimate && !exceedsLimit && !automatic ? calculatePay(total, rate ?? 0, fee ?? 0, terms) : null;
  const m = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      const note = comment.trim() || null;
      const target = shift ? { shiftId: shift.id, revision: shift.revision } : { locationId, day };
      const amounts = { cash: cash || '0', card: card || '0' };
      const response = returnChanged
        ? await recordShiftReturn(userId, target, { ...amounts, returned: returnAmount ?? '0', comment: note })
        : shift ? await shiftClose(userId, shift.id, amounts.cash, amounts.card, note, shift.revision)
          : await shiftSubmit(userId, locationId, day, amounts.cash, amounts.card, note);
      return { response, key, currency, earned, day, pointName: point?.location_name ?? shift?.location_name,
        correction: editing ? shift : undefined };
    },
    onSuccess: onDone,
    onError:()=>void qc.invalidateQueries({queryKey:['staff']}),
    onSettled: () => { submitting.current = false; },
  });
  const queued = editing ? correctionBlocked(shift) : blocked(key);
  const canSave = !readOnly && Boolean(key) && !restriction && !correctionExpired && !queued && hasSalesInput && cashValid && cardValid
    && !exceedsLimit && validShiftReturn(returned, returnValid) && (total !== 0n || zero);
  const submit = () => {
    if (!canSave || m.isPending || submitting.current || (editing && !canCorrect(shift))) return;
    submitting.current = true;
    m.mutate();
  };
  const dirty = cash !== initialCash || card !== initialCard || !cashValid || !cardValid || returnChanged || !returnValid || zero || comment !== (shift?.comment ?? '');
  const openCorrection = () => {
    if (closedShift && selectedCorrectionAvailable && !m.isPending && canCorrect(closedShift)) {
      onCorrect({ ...closedShift, location_name: point?.location_name ?? closedShift.location_name });
    }
  };
  return (<>
    <ConfirmDialog open className="staff-close-dialog" title={editing ? t('Исправить смену', 'Vardiyayı düzelt') : t('Закрыть смену', 'Vardiyayı kapat')} confirmLabel={editing ? t('Сохранить', 'Kaydet') : t('Закрыть смену', 'Vardiyayı kapat')} busy={m.isPending} error={m.error}
      disabled={!canSave} dirty={dirty} onClose={onClose} onConfirm={submit}>
      {readOnly && <p role="status">{correctionPointUnavailable
        ? t('У вас больше нет доступа к этой точке. За исправлением обратитесь к руководителю.', 'Bu mağazaya erişiminiz artık yok. Düzeltme için yöneticinizle görüşün.')
        : t('Кабинет доступен для просмотра. Отправка смен приостановлена.', 'Hesap görüntülemeye açık. Vardiya gönderimi durduruldu.')}</p>}
      {shift ? <p className="muted">{dayLabel(shift.day, locale)}{shift.location_name ? `, ${shift.location_name}` : ''}</p> : <>
        {(points.length > 1 || (!point && points.length > 0)) ? <Field label={t('Торговая точка', 'Mağaza')} required>{id => (
          <Select id={id} value={point ? locationId : ''} disabled={m.isPending} onChange={event => {
            const id = event.target.value;
            setLocationId(id);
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
            }} />
        )}</Field>}
        {closedShift && (canCorrect(closedShift)
          ? <Button size="sm" disabled={!selectedCorrectionAvailable || m.isPending}
              onClick={() => { if (dirty) setConfirmCorrection(true); else openCorrection(); }}>
              {t('Исправить смену', 'Vardiyayı düzelt')}
            </Button>
          : <p className="faint" role="status">{contactSupervisor}</p>)}
        {points.length === 0 && <p className="muted">{t('Доступных дат для сдачи смены больше нет. Проверьте статус точки.', 'Vardiya girebileceğiniz tarih kalmadı. Mağazanın durumunu kontrol edin.')}</p>}
      </>}
      <div className="staff-payments">
        <Field label={t('Наличные', 'Nakit')} error={!cashValid ? t('Укажите сумму наличными.', 'Nakit tutarını girin.') : undefined}>{(id, describedBy) => (
          <MoneyInput id={id} describedBy={describedBy} value={cash} onChange={value => { setCash(value); setZero(false); }} preserveBlank onValidityChange={setCashValid} onEnter={() => cardInput.current?.focus()} enterKeyHint="next" currency={currency} placeholder="0" disabled={m.isPending || readOnly} />
        )}</Field>
        <Field label={t('Картой', 'Kart')} error={!cardValid ? t('Укажите сумму по карте.', 'Kart tutarını girin.') : undefined}>{(id, describedBy) => (
          <MoneyInput id={id} inputRef={el => { cardInput.current = el; }} describedBy={describedBy} value={card} onChange={value => { setCard(value); setZero(false); }} preserveBlank onValidityChange={setCardValid} onEnter={() => commentInput.current?.focus()} enterKeyHint="next" currency={currency} placeholder="0" disabled={m.isPending || readOnly} />
        )}</Field>
      </div>
      <ShiftReturnField currency={currency} value={returned} onChange={setReturned} valid={returnValid}
        onValidityChange={setReturnValid} busy={m.isPending || readOnly} />
      {hasSalesInput && cashValid && cardValid && total === 0n && <Checkbox label={t('Продаж за смену не было', 'Bu vardiyada satış yapılmadı')} checked={zero} onChange={setZero} />}
      {editing && <p className="faint">{correctionExpired ? contactSupervisor
        : t('Выручку можно исправить в течение 5 минут после первой сдачи. Позже обратитесь к руководителю.', 'Ciroyu ilk kayıttan sonraki 5 dakika içinde düzeltebilirsiniz. Bu süreden sonra yöneticinizle görüşün.')}</p>}
      {exceedsLimit ? <p className="danger-text" role="alert">{t(`Сумма смены не может превышать ${formatMoneyShort(maxShiftTotal, currency, locale)}.`, `Vardiya tutarı en fazla ${formatMoneyShort(maxShiftTotal, currency, locale)} olabilir.`)}</p> :
        <div className="day-total-line"><span>{t('Выручка смены', 'Vardiya cirosu')}</span><Money minor={total} currency={currency} strong /></div>}
      {(shift?.counts_as_exit === false || snapshot?.additional_point) && <p className="faint">{t('Выход за эту дату уже учтён на другой точке.', 'Bu tarihin vardiya ücreti başka bir mağazada hesaplandı.')}</p>}
      {missingScheme ? <p className="faint" role="status">{t('Схема оплаты точки не назначена. Выручку можно сдать.',
        'Mağazanın ücret planı henüz atanmamış. Ciroyu gönderebilirsiniz.')}</p>
        : automatic && <p className="faint">{t('Заработок рассчитывается по общей кассе дня и составу смены.', 'Kazanç günlük toplam ciro ve çalışan sayısına göre hesaplanır.')}</p>}
      {earned !== null && <div className="earn-line"><span>{t('Ожидаемое начисление', 'Tahmini kazanç')}</span><Money minor={earned} currency={currency} strong /></div>}
      <Field label={t('Комментарий', 'Not')}>{(id) => <Input id={id} ref={commentInput} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t('Необязательно', 'İsteğe bağlı')} />}</Field>
    </ConfirmDialog>
    {confirmCorrection && <ConfirmDialog open
      title={t('Перейти к исправлению?', 'Düzeltmeye geçilsin mi?')}
      confirmLabel={t('Перейти к исправлению', 'Düzeltmeye geç')}
      cancelLabel={t('Вернуться', 'Geri dön')}
      disabled={!selectedCorrectionAvailable} onClose={() => setConfirmCorrection(false)} onConfirm={openCorrection}>
      <p>{t('Введённые суммы и комментарий в новой форме не сохранятся.', 'Yeni formdaki tutarlar ve not kaydedilmeyecek.')}</p>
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

function ShiftReceipt({ day, pointName, amount, currency, queued = false, missingScheme = false, announce = false, confirmedClose = false, children }: {
  day: string; pointName?: string; amount: MinorInput | null; currency: string; queued?: boolean; missingScheme?: boolean;
  announce?: boolean; confirmedClose?: boolean; children?: ReactNode;
}) {
  const { t, locale } = useLocale();
  const receipt = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!announce) return;
    receipt.current?.focus({ preventScroll: true });
    receipt.current?.scrollIntoView({ block: 'nearest' });
  }, [announce]);
  return <article ref={receipt} tabIndex={announce ? -1 : undefined} className="shift-receipt"
    data-state={queued ? 'queued' : 'closed'} data-close-confirmation={confirmedClose || undefined}>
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
    const corrections = [point.my_yesterday, ...(point.recent_corrections ?? [])].filter(shift => shift && canCorrect(shift));
    for (const shift of [point.my_today, ...corrections]) {
      if (shift?.status === 'closed' && (receipts.get(shift.id)?.shift.revision ?? -1) <= shift.revision) {
        receipts.set(shift.id, { shift, currency: point.currency, pointName: point.location_name });
      }
    }
  }
  if (saved && (receipts.get(saved.shift.id)?.shift.revision ?? -1) < saved.shift.revision) receipts.set(saved.shift.id, saved);
  return [...receipts.values()].sort((a, b) => b.shift.day.localeCompare(a.shift.day));
}

type CorrectionAction = (shift: Shift) => ReactNode;

function ShiftHistory({ userId, current, pointRevenue, correctionAction }: {
  userId: string; current?: StaffHomeData; pointRevenue?: PointRevenue; correctionAction?: CorrectionAction;
}) {
  const { t } = useLocale();
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const currentMonth = current?.month ?? monthStart();
  const firstOfMonth = current?.today?.endsWith('-01');
  const defaultMonth = firstOfMonth ? shiftMonth(currentMonth, -1) : currentMonth;
  const month = selectedMonth ?? defaultMonth;
  const currentView = month === currentMonth;
  const history = useQuery({
    queryKey: ['staff', 'history', userId, month],
    enabled: !currentView,
    queryFn: () => staffHome(month),
    refetchInterval: 120_000,
  });
  const visibleMonth = currentView ? current : history.data;
  const compact = Boolean(pointRevenue);
  return <details className="home-disclosure staff-period">
    <summary data-tour-target="payroll-history">
      <span className="staff-disclosure-label">
        <strong>{compact ? t('Итоги месяца', 'Ay özeti') : t('Смены и начисления', 'Vardiya ve kazanç')}</strong>
        {visibleMonth && <span className="staff-period-preview"><Money minor={visibleMonth.month_earned_minor} currency={visibleMonth.currency} short /></span>}
      </span>
      <ChevronDown size={18} aria-hidden />
    </summary>
    <div className="home-disclosure-body">
      <MonthNav month={month} max={currentMonth} onChange={setSelectedMonth} />
      {currentView ? current && <ShiftMonth data={current} current compact={compact} correctionAction={correctionAction} /> : history.isPaused && !history.data
        ? <p className="faint" role="status">{t('Для загрузки этого месяца нужна связь.', 'Bu ayı yüklemek için internet bağlantısı gerekiyor.')}</p>
        : <DataState query={history}>{(data) => <ShiftMonth data={data} compact={compact} correctionAction={correctionAction} />}</DataState>}
      {pointRevenue?.(month)}
    </div>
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

function ShiftMonth({ data: d, current, compact, correctionAction }: {
  data: StaffHomeData; current?: boolean; compact: boolean; correctionAction?: CorrectionAction;
}) {
  const { t, locale } = useLocale();
  const shiftCount = `${d.month_shifts} ${d.month_shifts % 10 === 1 && d.month_shifts % 100 !== 11 ? 'смена' : [2, 3, 4].includes(d.month_shifts % 10) && ![12, 13, 14].includes(d.month_shifts % 100) ? 'смены' : 'смен'}`;
  const revenue = formatMoneyShort(d.month_revenue_minor, d.currency, locale);
  const activity = t(`${shiftCount}, выручка смен ${revenue}`, `${d.month_shifts} vardiya, ciro ${revenue}`);
  const terms = current && d.locations.length > 0 && t('По точке смены', 'Vardiyanın mağazasına göre');
  const shifts = d.shifts.length ? (<>
    {correctionAction && <p className="faint">{t('Выручку можно исправить в течение 5 минут после сдачи смены. Позже обратитесь к руководителю.',
      'Ciroyu vardiyayı kaydettikten sonraki 5 dakika içinde düzeltebilirsiniz. Bu süreden sonra yöneticinizle görüşün.')}</p>}
    <ul className="staff-history-list">
      {d.shifts.map((s) => (
        <li key={s.id} className="staff-history-row">
          <div className="staff-history-details">
            <strong>{dayLabel(s.day, locale)}</strong>
            {s.location_name && <span>{s.location_name}</span>}
            <span>{t('Выручка', 'Ciro')} <Money minor={s.total_minor} currency={d.currency} short /></span>
            {s.counts_as_exit === false && <span>{t('Дополнительная точка', 'Ek mağaza')}</span>}
            {s.return_minor ? <span>{t('Возврат', 'İade')} <Money minor={s.return_minor} currency={d.currency} short /></span> : null}
          </div>
          {s.earned_minor === null ? <span>{s.pay_policy?.point_pay_error === 'missing_scheme'
            ? t('Схема оплаты точки не назначена', 'Mağazanın ücret planı henüz atanmamış')
            : t('Ожидает расчёта', 'Hesaplama bekleniyor')}</span>
            : <Money minor={s.earned_minor} currency={d.currency} short strong />}
          {correctionAction?.(s)}
        </li>
      ))}
    </ul>
  </>) : <p className="faint">{t('Закрытых смен в этом месяце пока нет.', 'Bu ay henüz kapanmış vardiya yok.')}</p>;
  const schedule = <PayrollSchedule month={d.month} amounts={splitPayroll(d.month, d.shifts)} currency={d.currency} />;
  if (compact) return <div className="stack">
    <MonthlyDetails label={t('Мои начисления', 'Kazancım')} total={d.month_earned_minor} currency={d.currency}>
      {(d.month_shifts > 0 || d.shifts.length > 0) && <p className="faint">{activity}</p>}
      {terms && <p className="faint">{terms}</p>}
      {shifts}
    </MonthlyDetails>
    {schedule}
  </div>;
  return (
    <>
      <div className="earn-card staff-month-summary" aria-label={t('Начислено за месяц', 'Aylık kazanç')}>
        <div className="staff-month-total">
          <span>{t(`Начислено за ${monthLabel(d.month, false)}`, `${monthLabel(d.month, false, locale)} ayı kazancı`)}</span>
          <Money minor={d.month_earned_minor} currency={d.currency} short strong />
        </div>
        {(d.month_shifts > 0 || d.shifts.length > 0) && <span className="faint">{activity}</span>}
        {terms && <span className="faint">{terms}</span>}
      </div>
      {schedule}
      {d.shifts.length ? <details className="staff-history-fold"><summary>{t('Смены за месяц', 'Aylık vardiyalar')}</summary>{shifts}</details> : shifts}
    </>
  );
}

function StaffShifts({ userId, pointRevenue }: { userId: string; pointRevenue?: PointRevenue }) {
  const qc = useQueryClient();
  const { can } = useSession();
  const { t, locale, language } = useLocale();
  const { readOnly: partnerPaused } = useOwnPartnerLifecycle();
  const mayCloseShifts = can('shift.work');
  const readOnly = partnerPaused || !mayCloseShifts;
  useTick(10_000);
  const q = useQuery({ queryKey: ['staff', 'home', userId], queryFn: () => staffHome(null), refetchInterval: 120_000 });
  const [cancelling,setCancelling]=useState<Shift|null>(null);
  const queueKey = ['staff', 'pending', userId];
  const pending = useQuery({
    queryKey: queueKey,
    queryFn: () => queuedOps(userId),
    networkMode: 'always',
    structuralSharing: false,
  });
  useEffect(()=>onOutboxChange(()=>void qc.invalidateQueries({queryKey:['staff']})),[qc]);
  const queuedShift = (key: string) => pending.data?.some(op => (op.kind === 'shift_submit' ||
    (op.kind === 'shift_record_with_return' && !op.payload.shift))
    ? targetKey(String(op.payload.location), String(op.payload.day)) === key : op.payload.shift === key);
  const [closing, setClosing] = useState<{ shift?: Shift; locationId?: string; day?: string } | null>(null);
  const [result, setResult] = useState<ShiftResult | null>(null);
  const [confirmedClose, setConfirmedClose] = useState<Shift | null>(null);
  useEffect(() => {
    if (!confirmedClose) return;
    const timer = setTimeout(() => setConfirmedClose(null), 200);
    return () => clearTimeout(timer);
  }, [confirmedClose]);
  const queuedResult = result?.queued;
  // A cached empty queue can predate the write. Only a later successful read can retire this result.
  const queueResolved = !!queuedResult && pending.isSuccess && pending.data !== queuedResult.previousQueue && !queuedShift(queuedResult.key);
  const shiftRefreshed = queueResolved && !q.isFetching && (!queuedResult.correction || (q.isSuccess && !q.isPaused));
  useEffect(() => {
    if (shiftRefreshed) setResult(current => current?.queued === queuedResult ? null : current);
  }, [shiftRefreshed, queuedResult]);
  const shownQueued = queueResolved ? undefined : queuedResult;
  const queuedCorrection = queuedResult?.correction && !shiftRefreshed ? queuedResult : undefined;
  const latestCorrectionShift = queuedCorrection?.correction && q.data?.shifts.find(shift =>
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
  const canEdit = (shift: Shift) => !readOnly && Boolean(assignedPoint(shift)) && canCorrect(shift);
  const openCorrection = (shift: Shift) => {
    if (canEdit(shift) && !correctionBlocked(shift)) {
      setClosing({ shift: { ...shift, location_name: assignedPoint(shift)?.location_name ?? shift.location_name } });
    }
  };
  const historyCorrection = (shift: Shift) => {
    const receipt = receipts.find(({ shift: latest }) => latest.id === shift.id && latest.revision > shift.revision);
    const target = receipt?.shift ?? shift;
    return canEdit(target) && <Button size="sm" disabled={correctionBlocked(target)} onClick={() => openCorrection(target)}>
      {t('Исправить выручку', 'Ciroyu düzelt')}
    </Button>;
  };
  const available = q.data?.locations.map(point => ({ ...point, dates: availableDates(point, q.data.shifts, dateBlocked) }))
    .filter(point => !point.awaiting_opening_date && (!point.opened_on || point.opened_on <= point.today)) ?? [];
  const cancel = useMutation({ mutationFn: shiftCancel, onSuccess: () => {setCancelling(null);void qc.invalidateQueries({ queryKey: ['staff'] });} });

  return (
    <div className="home staff-home">
      <header className="home-head">
        <div className="home-date">{new Date(q.data?.today ? `${q.data.today}T12:00:00Z` : Date.now()).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', ...(q.data?.today ? { timeZone: 'UTC' } : {}) })}</div>
        <h1>{t('Смена', 'Vardiya')}</h1>
      </header>

      <div className="home-body">
        <DataState query={q} skeleton={4}>
          {(d) => {
            const openShift = d.open_shift?.id === saved?.shift.id ? null : d.open_shift;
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
            const submittedToday = receipts.some(({ shift }) =>
              d.locations.some(point => point.location_id === shift.location_id && point.today === shift.day));
            const canSubmitAnotherToday = submittedToday && available.some(point => point.dates.includes(point.today));
            const renderReceipt = ({ shift, currency, pointName }: SavedShift) => {
              const notice = correctionNotice(shift.id);
              return <ShiftReceipt key={shift.id} day={shift.day} pointName={pointName} amount={shift.earned_minor}
                currency={currency} announce={saved?.shift.id === shift.id}
                confirmedClose={confirmedClose?.id === shift.id && confirmedClose.revision === shift.revision}
                missingScheme={shift.earned_minor === null && shift.pay_policy?.point_pay_error === 'missing_scheme'}>
                {notice && <p className="faint" role="status">{notice}</p>}
                {canEdit(shift) && <Button size="sm" disabled={correctionBlocked(shift)}
                  onClick={() => openCorrection(shift)}>{t('Исправить смену', 'Vardiyayı düzelt')}</Button>}
                {shift.earned_minor === null && shift.pay_policy && 'tiers' in shift.pay_policy && shift.pay_policy.automatic
                  && <p className="faint">{t('Начисление появится после подтверждения общей кассы и состава.', 'Kazanç toplam ciro ve çalışanlar onaylandıktan sonra görünür.')}</p>}
              </ShiftReceipt>;
            };
            return (
              <>
                {readOnly ? <div className="alert tone-info" role="status">
                  <div className="alert-body">{mayCloseShifts
                    ? t('Кабинет доступен для просмотра. Отправка смен приостановлена.', 'Hesap görüntülemeye açık. Vardiya gönderimi durduruldu.')
                    : t('Вы можете смотреть свои начисления. Для закрытия смен обратитесь к франчайзи.', 'Kazancınızı görüntüleyebilirsiniz. Vardiyayı kapatmak için işletme sahibinizle görüşün.')}
                  {openShift && <p>{t('Открытая смена', 'Açık vardiya')}, {formatDate(openShift.day, locale)}. {openShift.location_name}</p>}
                  </div>
                </div> : openShift ? (
                  <section className="shift-card" aria-label={t('Открытая смена', 'Açık vardiya')}>
                    <Button variant="primary" block className="btn-lg" data-tour-target="shift-close" disabled={shiftBlocked(openShift.id)} onClick={() => setClosing({ shift: openShift })}>
                      {t('Закрыть смену', 'Vardiyayı kapat')}
                    </Button>
                    <div className="shift-label">{t('Незакрытая смена', 'Açık vardiya')}</div>
                    <div className="staff-open-details"><span>{dayLabel(openShift.day, locale)}</span><span>{openShift.location_name}</span></div>
                    {d.locations.find(l => l.location_id === openShift.location_id)?.today !== openShift.day && <p className="danger-text">{t('Сдайте выручку за указанную дату.', 'Belirtilen tarihin cirosunu girin.')}</p>}
                    <button type="button" className="link-btn" disabled={shiftBlocked(openShift.id)} onClick={() => setCancelling(openShift)}>{t('Отменить открытие', 'Vardiyayı iptal et')}</button>
                  </section>
                ) : d.locations.length ? (
                  <section className="stack" aria-label={t('Смены сегодня', 'Bugünkü vardiyalar')}>
                    {available.length > 0 && <Button disabled={!pending.isSuccess} variant="primary" block className="btn-lg" data-tour-target="shift-close" onClick={() => setClosing({})}>
                      {canSubmitAnotherToday ? t('Закрыть смену на другой точке', 'Başka mağazada vardiyayı kapat') : t('Закрыть смену', 'Vardiyayı kapat')}
                    </Button>}
                    {d.locations.map(point => {
                      if (available.some(item => item.location_id === point.location_id)) return null;
                      const restriction = shiftDateRestriction(point, point.today, language) ?? shiftDateRestriction(point, addDays(point.today, -1), language);
                      return restriction && <p key={point.location_id} className="muted">{point.location_name} · {restriction}</p>;
                    })}
                  </section>
                ) : <EmptyState title={t('Вам пока не назначены точки', 'Henüz atanmış mağazanız yok')} text={t('Попросите франчайзи добавить вас на точку.', 'İşletme sahibinizden sizi bir mağazaya atamasını isteyin.')} />}

                {queuedReceipt && <ShiftReceipt day={queuedReceipt.day} pointName={queuedReceipt.pointName}
                  amount={queuedReceipt.earned} currency={queuedReceipt.currency} queued announce />}
                {!readOnly && !openShift && <>
                  {primaryReceipt && renderReceipt(primaryReceipt)}
                  {otherReceipts.length > 0 && <details className="home-disclosure">
                    <summary><strong>{t('Другие закрытые смены', 'Diğer kapanan vardiyalar')}</strong><ChevronDown size={18} aria-hidden /></summary>
                    <div className="home-disclosure-body">{otherReceipts.map(renderReceipt)}</div>
                  </details>}
                </>}

                {!readOnly && <MissingRevenue hint={openShift ? t('Сначала закройте открытую смену.', 'Önce açık vardiyayı kapatın.')
                  : t('Выберите дату, если вы работали в этот день.', 'Çalıştığınız günü seçin.')}
                  points={d.locations.map(point => ({ id: point.location_id, name: point.location_name, count: point.missing_count,
                    dates: (point.missing_periods ?? []).map(({ from, until }) => {
                      const label = formatDate(from, locale) + (until === from ? '' : ` – ${formatDate(until, locale)}`);
                      if (openShift || !available.some(item => item.location_id === point.location_id)) return { label };
                      return { label, disabled: !pending.isSuccess, onSelect: () => setClosing({ locationId: point.location_id, day: from }) };
                    }),
                  }))} />}

                <ActionError error={cancel.error} />
                {pending.isError && <Alert tone="danger" title={t('Не удалось проверить очередь смен', 'Vardiya kuyruğu kontrol edilemedi')}
                  action={<Button size="sm" onClick={() => void pending.refetch()}>{t('Повторить', 'Tekrar dene')}</Button>} />}
                {typeof missingCorrectionReceipt === 'string' && <p role="status">{correctionNotice(missingCorrectionReceipt)}</p>}
                {!queuedClose && pending.data?.some(op => (op.kind === 'shift_submit' ||
                  (op.kind === 'shift_record_with_return' && !op.payload.shift) ||
                  op.payload.shift === d.open_shift?.id && d.open_shift) && !op.lastError) && <p role="status">{t('Итог ожидает отправки. Экран обновится после подтверждения сервера.', 'Vardiya gönderilmeyi bekliyor. Sunucu onayladığında ekran güncellenecek.')}</p>}

                {!pointRevenue && <ShiftHistory userId={userId} current={d} correctionAction={readOnly ? undefined : historyCorrection} />}
              </>
            );
          }}
        </DataState>
        {pointRevenue && <ShiftHistory userId={userId} current={q.data} pointRevenue={pointRevenue}
          correctionAction={readOnly ? undefined : historyCorrection} />}
      </div>
      {cancelling && <ConfirmDialog open title={t('Отменить ошибочное открытие?', 'Yanlış açılan vardiya iptal edilsin mi?')}
        confirmLabel={t('Отменить открытие', 'Vardiyayı iptal et')} cancelLabel={t('Вернуться', 'Geri dön')}
        busy={cancel.isPending} disabled={readOnly} error={cancel.error} onClose={() => setCancelling(null)} onConfirm={() => cancel.mutate(cancelling.id)}>
        <p>{cancelling.location_name} · {dayLabel(cancelling.day, locale)}</p>
        <p>{t('Можно отменить пустую открытую смену. Учтённая выручка сохранится.', 'Yalnızca boş ve açık bir vardiya iptal edilebilir. Kayıtlı ciro korunur.')}</p>
      </ConfirmDialog>}
      {closing && q.data && (
        <CloseDialog key={closing.shift?.id ?? 'new'} userId={userId} shift={closing.shift} initialPoint={closing.locationId} initialDay={closing.day}
          home={q.data} lastSaved={saved?.shift} readOnly={readOnly || Boolean(closing.shift?.status === 'closed' && !assignedPoint(closing.shift))}
          points={closing.shift ? [] : available} blocked={dateBlocked} correctionBlocked={correctionBlocked}
          currency={q.data.locations.find(point => point.location_id === closing.shift?.location_id)?.currency ?? q.data.currency}
          onClose={() => setClosing(null)}
          onCorrect={openCorrection}
          onDone={({ response, ...submitted }) => {
            setClosing(null);
            setConfirmedClose(!submitted.correction && !('queued' in response) && response.shift.status === 'closed' ? response.shift : null);
            setResult('queued' in response
              ? { queued: { ...submitted, previousQueue: qc.getQueryData<QueueSnapshot>(queueKey) } }
              : { saved: { shift: response.shift, currency: response.currency ?? submitted.currency, pointName: response.shift.location_name ?? submitted.pointName } });
            for (const name of ['staff', 'staff-list', 'automatic-pay-days', 'team-revenue', 'revenue', 'finance', 'manager-economy', 'royalty', 'rating']) {
              void qc.invalidateQueries({ queryKey: [name] });
            }
          }} />
      )}
    </div>
  );
}
