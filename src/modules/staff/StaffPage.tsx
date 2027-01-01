import { Link, useSearchParams } from 'react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { ChevronDown, Download, Pencil, Plus } from 'lucide-react';
import { command, from, rows } from '../../platform/backend';
import { addDays, dayLabel, formatDate, monthStart, shiftMonth } from '../../platform/dates';
import { formatMoneyShort, minorToDecimal, sumMinor, toBigInt, type MinorInput } from '../../platform/money';
import { useSession } from '../../platform/session';
import { ActionError, Badge, Button, Card, Checkbox, Chips, ConfirmDialog, DataState, DateInput, EmptyState, Field, Input, KV, PageHeader, Select } from '../../ui';
import { CopyCredential, CredentialFields } from '../../ui/CredentialFields';
import { useToast } from '../../ui/toast';
import { localized, useLocale, type Language } from '../../platform/locale';
import { LocationPayPanel } from './LocationPay';
import { ShiftReview, useOpenShifts } from './ShiftReview';
import { TeamReview } from './TeamReview';
import { AutomaticPayReview } from './AutomaticPayReview';
import { ClosedShiftCorrection, payrollShiftTime } from './ClosedShiftCorrection';
import { PhoneLoginDialog } from './PhoneLoginDialog';
import { MonthNav } from '../revenue/components';
import { FRANCHISEE_CARD_AMBIGUITY, franchiseePartnerCards } from '../revenue/partnerLifecycle';
import { formatPhone, randomPassword, staffList, staffSetActive, userSetPassword, type StaffAccess, type StaffPosition, type PayrollShift, type StaffRow } from './api';
import { phoneLoginDigits } from '../../platform/login';
import { NewAccountCredentials } from './NewAccountCredentials';
import { PayrollSchedule } from './PayrollSchedule';
import { PayrollRecalculationDialog, PayrollTerms, type PayrollReviewRange } from './PayrollRecalculation';
import { payrollPeriodLabel, payrollPeriods, splitPayroll } from './payrollPeriods';

interface Loc { id: string; name: string; currency: string; status: string }
const locationsOf = (partner: string) => rows<Loc>(from('location').select('id, name, currency, status').eq('partner_id', partner).order('name'));

const cardSections = [
  { id: 'profile', label: 'Основное', tr: 'Genel' },
  { id: 'login', label: 'Вход', tr: 'Giriş' },
] as const;
type CardSection = (typeof cardSections)[number]['id'];
const positionLabels: Record<StaffPosition, string> = { sales_manager: 'Менеджер продаж', trainee: 'Стажёр', manager: 'Управляющий' };
const accessKeys = ['view_staff', 'create_staff', 'procurement'] as const;
const accessLabels: Record<(typeof accessKeys)[number], string> = { view_staff: 'Видеть сотрудников', create_staff: 'Добавлять сотрудников', procurement: 'Закупки' };
const defaultAccess = { view_staff: false, create_staff: false, procurement: false };
const legacyManagerAccess = { view_staff: true, create_staff: true, procurement: true };
const turkishPositions: Record<StaffPosition, string> = { sales_manager: 'Satış danışmanı', trainee: 'Stajyer', manager: 'Mağaza yöneticisi' };
const turkishAccess: Record<(typeof accessKeys)[number], string> = {
  view_staff: 'Çalışanları görüntüle', create_staff: 'Çalışan ekle', procurement: 'Sipariş ver',
};
const positionLabel = (staff: StaffRow, language: Language) => localized(language, positionLabels[positionOf(staff)], turkishPositions[positionOf(staff)]);

function positionOf(staff?: StaffRow): StaffPosition {
  return staff?.position ?? (staff?.is_manager ? 'manager' : staff?.employee_kind === 'trainee' ? 'trainee' : 'sales_manager');
}

function focusDialogField(field: HTMLElement | null) {
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ block: 'nearest' });
}

function StaffDialog({ partnerId, locations, staff, canSetAccess, initialSection = 'profile', onClose, onChangeAccess }: {
  partnerId: string; locations: UseQueryResult<Loc[]>; staff?: StaffRow; canSetAccess: boolean;
  initialSection?: CardSection;
  onClose: () => void; onChangeAccess: (staff: StaffRow, dirty: boolean) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { t, locale, language } = useLocale();
  const [section, setSection] = useState(initialSection);
  const [showProfileErrors, setShowProfileErrors] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const pointsField = useRef<HTMLDivElement>(null);
  const internshipEndField = useRef<HTMLInputElement>(null);
  const phoneField = useRef<HTMLInputElement>(null);
  const focusNewStep = useRef(false);
  useLayoutEffect(() => {
    if (!focusNewStep.current) return;
    focusNewStep.current = false;
    focusDialogField(section === 'login' ? phoneField.current : nameField.current);
  }, [section]);
  const [loginAction, setLoginAction] = useState<'phone' | 'password' | null>(null);
  const activeLocs = (locations.data ?? []).filter((l) => l.status === 'active');
  const availableLocs = (locations.data ?? []).filter((l) => l.status === 'active' || staff?.location_ids.includes(l.id));
  const initialLocations = staff?.location_ids ?? (activeLocs.length === 1 ? [activeLocs[0].id] : []);
  const [initialPosition] = useState(() => positionOf(staff));
  const [initialAccess] = useState<StaffAccess>(() => staff?.access ?? (initialPosition === 'manager' ? legacyManagerAccess : defaultAccess));
  const [initialPassword] = useState(randomPassword);
  const [name, setName] = useState(staff?.full_name ?? '');
  const [position, setPosition] = useState(initialPosition);
  const [access, setAccess] = useState<StaffAccess>(initialAccess);
  const [start, setStart] = useState(staff?.internship_from ?? '');
  const [until, setUntil] = useState(staff?.internship_until ?? '');
  const [learningEnabled, setLearningEnabled] = useState(staff?.learning_enabled ?? true);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState(initialPassword);
  const [sel, setSel] = useState(initialLocations);
  const [created, setCreated] = useState<{ phone: string; password: string } | null>(null);
  const digits = phoneLoginDigits(phone);
  const selectedLocations = sel.filter(id => availableLocs.some(loc => loc.id === id));
  const positionChanged = position !== initialPosition;
  const managerPositionChanged = positionChanged && (position === 'manager' || initialPosition === 'manager');
  const accessChanged = accessKeys.some(key => Boolean(access[key]) !== Boolean(initialAccess[key]));
  const kind = !positionChanged && staff?.employee_kind ? staff.employee_kind : position === 'trainee' ? 'trainee' : 'employee';
  const validDates = !until || !start || until >= start;
  const validProfile = Boolean(locations.data && !locations.error && name.trim() && selectedLocations.length
    && (kind !== 'trainee' || validDates));
  const validLogin = Boolean(digits && password.length >= 6);
  const dirty = name !== (staff?.full_name ?? '') || phone !== '' || password !== initialPassword
    || sel.length !== initialLocations.length || sel.some((id) => !initialLocations.includes(id))
    || positionChanged || accessChanged || learningEnabled !== (staff?.learning_enabled ?? true)
    || (kind === 'trainee' && (start !== (staff?.internship_from ?? '') || until !== (staff?.internship_until ?? '')));
  const m = useMutation({
    mutationFn: async () => {
      const submittedPhone = digits ?? '';
      const submittedPassword = password;
      const settings = {
        employee_kind: kind, internship_from: start || null, internship_until: until || null,
        learning_enabled: learningEnabled,
        ...(canSetAccess && (!staff || positionChanged) ? { position } : {}),
        ...(canSetAccess && (!staff || managerPositionChanged || accessChanged) ? {
          access: { ...access, ...(position !== 'manager' && access.manage_pay ? { manage_pay: false } : {}) },
        } : {}),
      };
      await command('staff_roster_save_phone', {
        user: staff?.user_id ?? null, partner: partnerId, full_name: name.trim(), phone: submittedPhone,
        password: submittedPassword, locations: selectedLocations, settings,
      });
      if (!staff && submittedPhone) setCreated({ phone: formatPhone(submittedPhone), password: submittedPassword });
    },
    onSuccess: async () => {
      const staffRefresh = qc.invalidateQueries({ queryKey: ['staff-list', partnerId] });
      void qc.invalidateQueries({ queryKey: ['team', partnerId] });
      void qc.invalidateQueries({ queryKey: ['staff-access-history', partnerId] });
      if (staff) {
        await staffRefresh;
        toast(t('Карточка сотрудника сохранена', 'Çalışan kartı kaydedildi'));
        onClose();
      }
    },
  });
  if (created) return <NewAccountCredentials title={t('Сотрудник добавлен', 'Çalışan eklendi')} {...created} onClose={onClose} />;
  const editable = !staff || staff.active;
  const newProfileStep = !staff && section === 'profile';
  const newLoginStep = !staff && section === 'login';
  const showSave = editable && (section === 'profile' || !staff || (canSetAccess && dirty));
  const canSave = editable && validProfile && (Boolean(staff) || validLogin);
  const saveLabel = staff ? t('Сохранить', 'Kaydet') : t('Добавить сотрудника', 'Çalışan ekle');
  const profileHint = t('Проверьте поля в разделе «Основное».', '«Genel» bölümündeki alanları kontrol edin.');
  const changeSection = (next: CardSection) => {
    if (next === section || (!staff && m.isPending)) return;
    if (!staff && next === 'login' && !validProfile) {
      setShowProfileErrors(true);
      focusDialogField(!name.trim() ? nameField.current : !selectedLocations.length ? pointsField.current : internshipEndField.current);
      return;
    }
    if (!staff) focusNewStep.current = true;
    setSection(next);
  };
  return (
    <>
      <ConfirmDialog open title={staff ? t('Карточка', 'Çalışan kartı') : t('Новый сотрудник', 'Yeni çalışan')} cancelLabel={staff ? t('Закрыть', 'Kapat') : undefined}
        confirmLabel={newProfileStep ? t('Дальше', 'İleri') : showSave ? saveLabel : undefined}
        busy={m.isPending} error={newProfileStep ? undefined : m.error}
        disabled={!newProfileStep && !canSave} dirty={editable && dirty} onClose={onClose}
        onBack={newLoginStep ? () => changeSection('profile') : undefined}
        onConfirm={() => {
          if (newProfileStep) changeSection('login');
          else if (canSave && !m.isPending) m.mutate();
        }}>
        {staff && <p style={{ marginBottom: 'var(--space-3)', overflowWrap: 'anywhere' }}><strong>{staff.full_name}</strong></p>}
        <Chips options={cardSections.map(item => ({ id: item.id, label: t(item.label, item.tr) }))}
          value={section} onChange={changeSection} label={t('Настройки сотрудника', 'Çalışan ayarları')} />
        <div hidden={!editable || section !== 'profile'}>
          <Field label={t('Имя', 'Ad')} required error={showProfileErrors && !name.trim() ? t('Укажите имя сотрудника', 'Çalışanın adını girin') : undefined}>
            {(id, describedBy) => <Input id={id} ref={nameField} aria-describedby={describedBy} value={name}
              onChange={e => setName(e.target.value)} placeholder={t('Например, Дина', 'Örneğin Deniz')} maxLength={160} />}
          </Field>
          <DataState query={locations} skeleton={2}>{() => (
            <Field label={t('Точки, где работает', 'Çalıştığı mağazalar')} required error={selectedLocations.length ? undefined : t('Выберите хотя бы одну точку', 'En az bir mağaza seçin')}>{(_id, describedBy) => (
              <div ref={pointsField} role="group" tabIndex={staff ? undefined : -1} aria-describedby={describedBy}
                aria-label={t('Точки, где работает', 'Çalıştığı mağazalar')}>{availableLocs.map((l) => (
                <Checkbox key={l.id} label={l.name} hint={l.status === 'closed' ? t('Закрытая точка', 'Kapalı mağaza') : undefined}
                  checked={sel.includes(l.id)} onChange={(v) => setSel(v ? [...sel, l.id] : sel.filter((x) => x !== l.id))} />
              ))}</div>
            )}</Field>
          )}</DataState>
          <Field label={t('Статус сотрудника', 'Çalışan rolü')}>{id => <Select id={id} value={position} disabled={!canSetAccess && position === 'manager'} onChange={e => setPosition(e.target.value as StaffPosition)}>
            <option value="sales_manager">{t('Менеджер продаж', 'Satış danışmanı')}</option><option value="trainee">{t('Стажёр', 'Stajyer')}</option>
            {(canSetAccess || position === 'manager') && <option value="manager">{t('Управляющий', 'Mağaza yöneticisi')}</option>}
          </Select>}</Field>
          {kind === 'trainee' && <div className="grid grid-2">
            <Field label={t('Начало стажировки', 'Staj başlangıcı')} hint={t('По умолчанию сегодня по времени точки', 'Varsayılan olarak mağazanın yerel tarihine göre bugün')}>{id => <DateInput id={id} value={start} onChange={setStart} />}</Field>
            <Field label={t('Последний день', 'Son gün')} hint={t('По умолчанию один календарный месяц', 'Varsayılan süre bir takvim ayı')} error={validDates ? undefined : t('Проверьте даты стажировки', 'Staj tarihlerini kontrol edin')}>{(id, describedBy) =>
              <DateInput id={id} ref={internshipEndField} aria-describedby={describedBy} min={start || undefined} value={until} onChange={setUntil} />}</Field>
          </div>}
          <Checkbox label={t('Обучение включено', 'Eğitim açık')} checked={learningEnabled} onChange={setLearningEnabled} />
        </div>
        {staff && !staff.active && section === 'profile' && <div style={{ containerType: 'inline-size' }}>
          <KV items={[
            ['Статус', positionLabel(staff, language)],
            ['Точки', staff.location_names.join(', ') || t('Точки не назначены', 'Mağaza atanmamış')],
            ['Обучение', staff.learning_enabled === false ? 'Выключено' : 'Включено'],
            ...(staff.employee_kind === 'trainee' ? [[t('Начало стажировки', 'Staj başlangıcı'), staff.internship_from ? dayLabel(staff.internship_from, locale) : null],
              [t('Последний день', 'Son gün'), staff.internship_until ? dayLabel(staff.internship_until, locale) : null]] as [string, string | null][] : []),
          ]} />
        </div>}
        {section === 'login' && <div className="stack">
          {!staff && <div className="grid grid-2" style={{ gap: 12 }}>
            <Field label={t('Телефон для входа', 'Giriş için telefon numarası')} required hint={t('С кодом страны. Российский мобильный можно ввести без +7.', 'Ülke koduyla birlikte tam numarayı girin')} error={phone && !digits ? t('Введите телефон полностью', 'Telefon numarasını eksiksiz girin') : undefined}>{(id, describedBy) =>
              <Input id={id} ref={phoneField} aria-describedby={describedBy} type="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="+7 900 000-00-00" />}</Field>
            <Field label={t('Пароль', 'Parola')} required hint={t('Можно оставить предложенный', 'Önerilen parolayı kullanabilirsiniz')} error={password.length < 6 ? t('Минимум 6 символов', 'En az 6 karakter') : undefined}>{(id, describedBy) =>
              <Input id={id} aria-describedby={describedBy} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} />}</Field>
          </div>}
          {newLoginStep && !validProfile && <p className="hint" role="status">{profileHint}</p>}
          {staff && <div style={{ overflowWrap: 'anywhere' }}>
            <div className="faint">{t('Логин', 'Giriş numarası')}</div>
            <div className="row">
              <strong>{formatPhone(staff.phone) || t('Не задан', 'Belirtilmedi')}</strong>
              {staff.phone && <CopyCredential kind="login" value={formatPhone(staff.phone)} />}
            </div>
          </div>}
          {editable && canSetAccess && <div role="group" aria-label={t('Права сотрудника', 'Çalışan yetkileri')}>
            <strong>{t('Права сотрудника', 'Çalışan yetkileri')}</strong>
            {accessKeys.map(key => <Checkbox key={key} label={t(accessLabels[key], turkishAccess[key])} checked={Boolean(access[key])}
              onChange={checked => setAccess(current => ({ ...current, [key]: checked }))} />)}
            {position === 'manager' && staff?.access?.legacy_staff_management && <p className="faint">
              Право «Видеть сотрудников» также открывает этому управляющему редактирование карточек и просмотр начислений на назначенных точках.
            </p>}
            {staff && showSave && !validProfile && <p className="hint">{profileHint}</p>}
          </div>}
          {staff && (staff.active ? <>
            <div className="row">
              <Button size="sm" disabled={m.isPending} onClick={() => setLoginAction('phone')}>{t('Изменить телефон', 'Telefonu değiştir')}</Button>
              <Button size="sm" disabled={m.isPending} onClick={() => setLoginAction('password')}>{t('Задать пароль', 'Parola belirle')}</Button>
            </div>
            <Button size="sm" variant="ghost" className="danger-text" disabled={m.isPending} onClick={() => onChangeAccess(staff, dirty)}>{t('Закрыть доступ', 'Erişimi kapat')}</Button>
            {dirty && <p className="hint" role="status">{t('Изменения в карточке ещё не сохранены.', 'Karttaki değişiklikler henüz kaydedilmedi.')}</p>}
          </> : <>
            <p className="faint">{t('Доступ закрыт', 'Erişim kapalı')}</p>
            <Button size="sm" onClick={() => onChangeAccess(staff, false)}>{t('Вернуть доступ', 'Erişimi geri aç')}</Button>
          </>)}
        </div>}
        {staff?.active && (managerPositionChanged || accessChanged) && <p className="faint" style={{ marginTop: 'var(--space-3)' }}>
          После изменения прав сотруднику нужно войти заново.
        </p>}
      </ConfirmDialog>
      {staff && loginAction === 'phone' && <PhoneLoginDialog user={staff.user_id} name={staff.full_name} currentPhone={staff.phone} onClose={() => setLoginAction(null)} />}
      {staff && loginAction === 'password' && <PasswordReset partnerId={partnerId} staff={staff} onClose={() => setLoginAction(null)} />}
    </>
  );
}

function PasswordReset({ partnerId, staff, onClose }: { partnerId: string; staff: StaffRow; onClose: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [pw, setPw] = useState(randomPassword);
  const [issued, setIssued] = useState<string | null>(null);
  const m = useMutation({ mutationFn: async () => { const password = pw; await userSetPassword(staff.user_id, password); setIssued(password); },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['staff-access-history', partnerId] }); } });
  const phone = phoneLoginDigits(staff.phone);
  if (issued && phone) return <NewAccountCredentials title={t('Пароль изменён', 'Parola değiştirildi')}
    phone={formatPhone(phone)} password={issued} onClose={onClose} />;
  if (issued) return <ConfirmDialog open title={t('Пароль изменён', 'Parola değiştirildi')} cancelLabel={t('Готово', 'Bitti')} onClose={onClose}>
    <p>{t('Новый пароль доступен до закрытия этого окна.', 'Yeni parola bu pencere kapanana kadar görünür.')}</p>
    <CredentialFields login={formatPhone(staff.phone)} password={issued} />
  </ConfirmDialog>;
  return (
    <ConfirmDialog open title={t('Новый пароль', 'Yeni parola')} confirmLabel={t('Задать пароль', 'Parola belirle')} busy={m.isPending} error={m.error} disabled={pw.length < 6} onClose={onClose} onConfirm={() => m.mutate()}>
      <p><strong>{staff.full_name}</strong><br />{formatPhone(staff.phone)}</p>
      <Field label={t('Пароль', 'Parola')} hint={t('Минимум 6 символов', 'En az 6 karakter')}>{(id, describedBy) => <Input id={id} aria-describedby={describedBy} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
    </ConfirmDialog>
  );
}

type PayrollRow = StaffRow & { payHalves: [bigint, bigint]; shiftsWithoutScheme: number };

const awaitingReview = 'Ожидает сверки кассы и состава';
const awaitingPointScheme = 'Ожидает назначения схемы точки';
const awaitingCalculatedShifts = 'Начислено по рассчитанным сменам';
const lacksPointScheme = (shift: PayrollShift) => shift.earned_minor === null && shift.pay_pending_reason === 'missing_scheme';

async function downloadPayroll(list: PayrollRow[], month: string, currency: string) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const money = (v: MinorInput) => ({ value: Number(minorToDecimal(v, currency)), type: Number, format: '#,##0.00' });
  const head = (value: string) => ({ value, fontWeight: 'bold' as const, backgroundColor: '#E9E9EC' });
  const periodHeadings = payrollPeriods(month).map(period => `${payrollPeriodLabel(period)} · выплата ${formatDate(period.payOn)}`);
  const totals = [sumMinor(list.map(row => row.payHalves[0])), sumMinor(list.map(row => row.payHalves[1]))];
  const shiftsWithoutScheme = list.reduce((count, row) => count + row.shiftsWithoutScheme, 0);
  const incomplete = list.some(row => row.shifts.some(shift => shift.earned_minor === null));
  const paymentCorrections = list.flatMap(staff => staff.shifts.flatMap(shift => {
    const statement = shift.pay_statement;
    if (!statement) return [];
    const amount = (value: MinorInput) => ({ ...money(value), value: Number(minorToDecimal(value, statement.currency)) });
    return statement.corrections.filter(correction => correction.prior_payment).map(correction => [
      staff.full_name, shift.day, shift.location_name, statement.currency, amount(correction.before_minor),
      amount(correction.after_minor), amount(toBigInt(correction.after_minor) - toBigInt(correction.before_minor)),
      formatDate(correction.at), correction.author, correction.reason,
    ]);
  }));
  await writeXlsxFile([
    { sheet: 'Ведомость', columns: [26, 16, 10, 16, 31, 24, 40, 40].map(width => ({ width })),
      data: [['Сотрудник', 'Телефон', 'Выходов', 'Выручка смен', incomplete ? awaitingCalculatedShifts : 'Начислено за месяц',
        'Смены без схемы оплаты', ...periodHeadings].map(head),
        ...list.map((s) => [s.full_name, formatPhone(s.phone), { value: s.month_shifts, type: Number }, money(s.month_revenue_minor),
          money(s.month_earned_minor), { value: s.shiftsWithoutScheme, type: Number }, ...s.payHalves.map(money)]),
        [{ value: 'Итого', fontWeight: 'bold' as const }, null, null, money(sumMinor(list.map(s => s.month_revenue_minor))),
          { ...money(sumMinor(list.map(s => s.month_earned_minor))), fontWeight: 'bold' as const },
          { value: shiftsWithoutScheme, type: Number }, ...totals.map(money)]] },
    { sheet: 'Смены', columns: [{ width: 26 }, { width: 14 }, { width: 24 }, { width: 16 }, { width: 35 }],
      data: [['Сотрудник', 'Дата', 'Точка', 'Выручка', 'Заработок'].map(head),
        ...list.flatMap((s) => s.shifts.map((x) => [s.full_name, x.day, x.location_name, money(x.total_minor),
          x.earned_minor !== null ? money(x.earned_minor) : lacksPointScheme(x) ? awaitingPointScheme : x.pay_statement?.pending_review ? awaitingReview : 'Ожидает расчёта']))] },
    ...(paymentCorrections.length ? [{ sheet: 'Корректировки выплат',
      columns: [26, 14, 24, 10, 16, 16, 16, 22, 24, 32].map(width => ({ width })),
      data: [['Сотрудник', 'Смена', 'Точка', 'Валюта', 'Было', 'Стало', 'Разница', 'Дата перерасчёта', 'Автор', 'Причина'].map(head),
        ...paymentCorrections] }] : []),
  ]).toFile(`vedomost-${month.slice(0, 7)}.xlsx`);
}

const staffSections = [
  { id: 'team', label: 'Команда', tr: 'Ekip' },
  { id: 'shifts', label: 'Смены и начисления', tr: 'Vardiya ve kazanç' },
  { id: 'pay', label: 'Оплата', tr: 'Ücret' },
] as const;

const staffStatuses = [
  { id: 'active', label: 'Работают', tr: 'Aktif çalışanlar' },
  { id: 'closed', label: 'Доступ закрыт', tr: 'Erişimi kapalı' },
] as const;

/** Список сотрудников и ведомость для франчайзи и для менеджера в карточке франчайзи. */
export function StaffPanel({ partnerId }: { partnerId: string }) {
  const { t, locale, language } = useLocale();
  const { me } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const hasPermission = (permission: string) => Boolean(me?.assignments.some(a => a.permissions.includes(permission)
    && (a.scope_type === 'company' || a.scope_id === partnerId)));
  const canManageEmployees = hasPermission('staff.manage');
  const canViewLegacyPayRoster = hasPermission('staff.pay_edit');
  const canSetAccess = hasPermission('team.manage');
  const canViewStaff = canManageEmployees || canViewLegacyPayRoster || hasPermission('staff.view');
  const canCreateStaff = canSetAccess || hasPermission('staff.create');
  const [params, setParams] = useSearchParams();
  const [section, setSection] = useState<(typeof staffSections)[number]['id']>(() => params.get('section') === 'shifts' ? 'shifts' : 'team');
  const availableSections = staffSections.filter(item => item.id === 'team' || (item.id === 'pay' ? canSetAccess : canManageEmployees));
  const visibleSection = availableSections.some(item => item.id === section) ? section : 'team';
  const [status, setStatus] = useState<(typeof staffStatuses)[number]['id']>('active');
  const [search, setSearch] = useState('');
  const [month, setMonth] = useState(() => {
    const today = new Date();
    return monthStart(today.getDate() === 1 ? -1 : 0, today);
  });
  const [edit, setEdit] = useState<{ staff: StaffRow; section: CardSection } | 'new' | null>(null);
  const [access, setAccess] = useState<{ staff: StaffRow; dirty: boolean } | null>(null);
  const [correction, setCorrection] = useState<{ employee: string; shift: PayrollShift } | null>(null);
  const [payrollReview, setPayrollReview] = useState<PayrollReviewRange | null>(null);
  const locs = useQuery({ queryKey: ['locations', partnerId], enabled: canManageEmployees || canCreateStaff, queryFn: () => locationsOf(partnerId) });
  const q = useQuery({ queryKey: ['staff-list', partnerId, month, canManageEmployees, canViewLegacyPayRoster], enabled: canViewStaff, queryFn: () => staffList(partnerId, month),
    refetchInterval: visibleSection === 'shifts' ? 120_000 : false });
  const openShifts = useOpenShifts(partnerId, canManageEmployees);
  const overdueShifts = openShifts.data?.filter(shift => shift.day < shift.today).length ?? 0;
  const canAdd = locs.data?.some((l) => l.status === 'active');
  const payrollCurrency = locs.isSuccess ? locs.data[0]?.currency : undefined;
  const currency = payrollCurrency ?? 'RUB';
  const setActive = useMutation({
    mutationFn: ({ user, active }: { user: string; active: boolean }) => staffSetActive(user, active),
    onSuccess: (_, { user, active }) => {
      toast(active ? t('Доступ возвращён', 'Erişim geri açıldı') : t('Доступ закрыт', 'Erişim kapalı'));
      setAccess(null);
      setEdit(current => current && current !== 'new' && current.staff.user_id === user ? null : current);
      void qc.invalidateQueries({ queryKey: ['staff-list', partnerId] });
      void qc.invalidateQueries({ queryKey: ['team', partnerId] });
      void qc.invalidateQueries({ queryKey: ['staff-access-history', partnerId] });
    },
  });
  const payroll = (q.data ?? []).filter((s) => s.month_shifts > 0 || s.shifts.length > 0)
    .map((staff): PayrollRow => ({ ...staff, payHalves: splitPayroll(month, staff.shifts),
      shiftsWithoutScheme: staff.shifts.filter(lacksPointScheme).length }));
  const shiftsWithoutScheme = payroll.reduce((count, staff) => count + staff.shiftsWithoutScheme, 0);
  const awaitingCount = payroll.reduce((count, row) => count + row.shifts.filter(shift => shift.earned_minor === null && !lacksPointScheme(shift)).length, 0);
  const missingSchemeCount = (count: number) => t(`Смены без схемы оплаты: ${count}`, `Ücret planı olmayan vardiya: ${count}`);
  const exp = useMutation({ mutationFn: async () => {
    if (payrollCurrency) await downloadPayroll(payroll, month, payrollCurrency);
  } });
  const term = search.trim().toLocaleLowerCase(locale);
  const digits = /^[+\d()\s.-]+$/.test(term) ? (phoneLoginDigits(term) ?? term.replace(/\D/g, '')) : '';
  const visibleStaff = (q.data ?? []).filter((s) => s.active === (status === 'active') && (
    !term || [s.full_name, ...s.location_names].some((value) => value.toLocaleLowerCase(locale).includes(term))
    || (canManageEmployees && (s.phone.toLocaleLowerCase(locale).includes(term) || (digits && s.phone.replace(/\D/g, '').includes(digits))))
  ));
  const canManageStaff = (staff: StaffRow) => canManageEmployees && staff.user_id !== me?.user.id && staff.can_manage !== false;
  const requestedEmployee = params.get('employee');
  useEffect(() => {
    if (!requestedEmployee || (canManageEmployees && !q.isSuccess)) return;
    const employee = canManageEmployees && q.data?.find(row =>
      row.user_id === requestedEmployee && row.active && row.can_manage === true && row.user_id !== me?.user.id);
    if (employee) setEdit({ staff: employee, section: 'profile' });
    setParams(current => {
      const next = new URLSearchParams(current);
      next.delete('employee');
      return next;
    }, { replace: true });
  }, [requestedEmployee, canManageEmployees, q.isSuccess, q.data, me?.user.id, setParams]);
  const reviewPointPay = (range: PayrollReviewRange) => { setSection('shifts'); setPayrollReview(range); };
  const changeAccess = (staff: StaffRow, dirty = false) => { setActive.reset(); setAccess({ staff, dirty }); };
  const selectedStaff = edit && edit !== 'new' ? q.data?.find(staff => staff.user_id === edit.staff.user_id) : undefined;
  const canOpenEdit = edit === 'new' ? canCreateStaff : selectedStaff && canManageStaff(selectedStaff);

  if (me?.assignments.some(a => a.role === 'franchisee' && a.scope_id === partnerId) && canSetAccess && locs.isSuccess && !locs.data.length && q.isSuccess && !q.data.length) {
    return <EmptyState title={t('Здесь будет ваша команда', 'Ekibiniz burada görünecek')}
      text={t('Когда менеджер добавит точку, вы сможете дать сотрудникам доступ к кабинету. Здесь будут видны их смены и начисления.',
        'Yönetici şubeyi eklediğinde çalışanlara erişim verebilirsiniz. Vardiyaları ve kazançları burada görünecek.')} />;
  }

  return (
    <div className="stack">
      {availableSections.length > 1 && <Chips options={availableSections.map(item => ({ id: item.id, label: t(item.label, item.tr) }))} value={visibleSection} onChange={setSection} label={t('Разделы сотрудников', 'Çalışan bölümleri')} />}
      {visibleSection === 'team' && <section className="stack" aria-label={t('Команда', 'Ekip')}>
        {(canCreateStaff || canManageEmployees) && <div className="row between">
          {canCreateStaff && <Button variant="primary" onClick={() => setEdit('new')} disabled={!canAdd}><Plus size={16} aria-hidden />{t('Добавить сотрудника', 'Çalışan ekle')}</Button>}
          {canManageEmployees && <Link className="btn btn-ghost" to={`/learning/manage?partner=${partnerId}`}>{t('Обучение сотрудников', 'Çalışan eğitimi')}</Link>}
        </div>}
        {canCreateStaff && locs.isSuccess && !canAdd && <p className="faint">{t('Нет действующих точек для нового сотрудника.', 'Yeni çalışan atamak için açık mağaza yok.')}</p>}
        <ActionError error={locs.error} />
        {canManageEmployees && overdueShifts > 0 && <Button size="sm" onClick={() => setSection('shifts')}>{t(`Незакрытые смены за прошлые дни: ${overdueShifts}`, `Geçmiş günlerden açık vardiya: ${overdueShifts}`)}</Button>}
        {canViewStaff && <>
        <Field label={t('Найти сотрудника', 'Çalışan ara')}>{id => <Input id={id} type="search" value={search} placeholder={canManageEmployees ? t('Имя, телефон или точка', 'Ad, telefon veya mağaza') : t('Имя или точка', 'Ad veya mağaza')} onChange={e => setSearch(e.target.value)} />}</Field>
        <Chips options={staffStatuses.map(item => ({ id: item.id, label: t(item.label, item.tr) }))} value={status} onChange={setStatus} label={t('Статус доступа', 'Erişim durumu')} />
        <DataState query={q}>{(list) => (
          visibleStaff.length ? <div className="stack">
            {visibleStaff.map((staff) => {
              const canManage = canManageStaff(staff);
              return <Card key={staff.user_id} className={staff.active ? '' : 'muted-card'}>
                <div className="row between staff-summary" style={{ alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="row">
                      <strong id={`staff-name-${staff.user_id}`}>{staff.full_name}</strong>
                      <Badge tone={positionOf(staff) === 'trainee' ? 'info' : 'neutral'}>{positionLabel(staff, language)}</Badge>
                      {positionOf(staff) === 'trainee' && staff.internship_completed && <span className="faint">{t('Стажировка завершена', 'Staj tamamlandı')}</span>}
                      {canManageEmployees && staff.open_shift && <Badge tone="success">{t(`На смене в «${staff.open_shift.location_name}»`, `«${staff.open_shift.location_name}» mağazasında vardiyada`)}</Badge>}
                    </div>
                    <div className="faint">{staff.location_names.join(', ') || t('Точки не назначены', 'Mağaza atanmamış')}</div>
                    {canManageEmployees && staff.phone && <div className="faint">{formatPhone(staff.phone)}</div>}
                  </div>
                  {canManage && <Button size="sm" aria-describedby={`staff-name-${staff.user_id}`}
                    onClick={() => setEdit({ staff, section: staff.active ? 'profile' : 'login' })}>{t('Открыть карточку', 'Çalışan kartını aç')}</Button>}
                </div>
                {canManageEmployees && !canManage && staff.user_id !== me?.user.id && <p className="faint">{t('Карточку и доступ меняет франчайзи', 'Kartı ve erişimi franchise işletmecisi değiştirir')}</p>}
              </Card>;
            })}
          </div> : <EmptyState title={term ? t('Сотрудники не найдены', 'Çalışan bulunamadı') : !list.length ? t('Сотрудников пока нет', 'Henüz çalışan yok') : status === 'active' ? t('Нет сотрудников с открытым доступом', 'Erişimi açık çalışan yok') : t('Нет сотрудников с закрытым доступом', 'Erişimi kapalı çalışan yok')}
            action={term ? <Button size="sm" onClick={() => setSearch('')}>{t('Сбросить поиск', 'Aramayı temizle')}</Button> : undefined} />
        )}</DataState>
        </>}
      </section>}
      {visibleSection === 'shifts' && <section className="stack" aria-label={t('Смены и начисления', 'Vardiya ve kazanç')}>
        <ShiftReview partner={partnerId} />
        {canSetAccess && me && <TeamReview userId={me.user.id} partner={partnerId} month={month} />}
        {canSetAccess && <AutomaticPayReview partner={partnerId} month={month} />}
        <div className="row between">
          <MonthNav month={month} onChange={setMonth} max={monthStart()} />
          <div className="row wrap">
            {canSetAccess && canManageEmployees && (locs.data?.length ?? 0) > 0 && <Button size="sm"
              onClick={() => setPayrollReview({ location: locs.data?.length === 1 ? locs.data[0].id : '',
                from: month, through: addDays(shiftMonth(month, 1), -1) })}>
              {t('Пересчитать закрытые смены', 'Kapalı vardiyaları yeniden hesapla')}
            </Button>}
            <Button size="sm" onClick={() => exp.mutate()} loading={exp.isPending} disabled={!payroll.length || !payrollCurrency}>
              <Download size={15} aria-hidden />Скачать ведомость Excel
            </Button>
          </div>
        </div>
        <ActionError error={exp.error} />
        <DataState query={q}>{() => <DataState query={locs} empty={points => points.length ? null :
          <EmptyState title={t('За этот месяц нет закрытых смен', 'Bu ay kapanmış vardiya yok')} />}>{() => (
          <div className="stack">
            <div className="kpis">
              <div className="kpi"><span className="v">{formatMoneyShort(sumMinor(payroll.map(staff => staff.month_earned_minor)), currency)}</span>
                <span className="l">{shiftsWithoutScheme || awaitingCount ? t(awaitingCalculatedShifts, 'Hesaplanan vardiyaların kazancı') : t('начислено за месяц', 'Aylık kazanç')}</span></div>
            </div>
            {shiftsWithoutScheme > 0 && <p className="faint">{missingSchemeCount(shiftsWithoutScheme)}</p>}
            {awaitingCount > 0 && <p className="faint">{t(`Ещё без начисления: ${awaitingCount}`, `Henüz hesaplanmayan: ${awaitingCount}`)}</p>}
            <PayrollSchedule month={month} currency={currency}
              amounts={[sumMinor(payroll.map(staff => staff.payHalves[0])), sumMinor(payroll.map(staff => staff.payHalves[1]))]} />
            {!payroll.length && <EmptyState title={t('За этот месяц нет закрытых смен', 'Bu ay kapanmış vardiya yok')} />}
            {payroll.map((staff) => <Card key={staff.user_id}>
              <div className="stack">
                <div className="row between staff-summary">
                  <div style={{ minWidth: 0 }}><strong>{staff.full_name}</strong>
                    <div className="faint">{t('Выходов', 'Vardiya')}: {staff.month_shifts} · {t('Выручка', 'Ciro')}: {formatMoneyShort(staff.month_revenue_minor, currency, locale)}</div>
                    {staff.shiftsWithoutScheme > 0 && <div className="faint">{missingSchemeCount(staff.shiftsWithoutScheme)}</div>}
                  </div>
                  <strong className="num">{formatMoneyShort(staff.month_earned_minor, currency, locale)}</strong>
                </div>
                <PayrollSchedule month={month} amounts={staff.payHalves} currency={currency} />
              </div>
              {staff.shifts.length > 0 && <details className="payroll-month"><summary>{t('Смены за месяц', 'Ayın vardiyaları')}</summary>
                <ul className="list">{staff.shifts.map(shift => {
                  const date = dayLabel(shift.day, locale);
                  const edit = t('Исправить смену', 'Vardiyayı düzelt');
                  const statement = shift.pay_statement;
                  const breakdown = statement && (statement.mode || statement.corrections.length || statement.confirmation);
                  const summary = <>
                    <span className="payroll-day">
                      <strong>{date}</strong>
                      <span className="faint">{shift.location_name}</span>
                      <span className="faint">{payrollShiftTime(shift)}{shift.counts_as_exit === false && t(' · Дополнительная точка', ' · Ek mağaza')}</span>
                    </span>
                    <span className="payroll-amount">
                      {shift.earned_minor === null
                        ? <span className="payroll-pending">{lacksPointScheme(shift) ? t(awaitingPointScheme, 'Mağaza ücret planı bekleniyor')
                          : statement?.pending_review ? t(awaitingReview, 'Ciro ve ekip onayı bekleniyor') : t('Ожидает расчёта', 'Hesaplama bekleniyor')}</span>
                        : <strong className="num">{formatMoneyShort(shift.earned_minor, currency, locale)}</strong>}
                      <span className="faint">{shift.shared_till ? t('Общая касса', 'Ortak kasa')
                        : <>{t('Выручка', 'Ciro')} {formatMoneyShort(shift.total_minor, currency, locale)}</>}</span>
                    </span>
                    {breakdown ? <ChevronDown size={16} aria-hidden /> : null}
                  </>;
                  return <li key={shift.id} className="payroll-entry">
                    {breakdown && statement ? <details className="payroll-terms">
                      <summary className="payroll-line" title={t('Расчёт начисления', 'Kazanç hesabı')}>{summary}</summary>
                      <PayrollTerms statement={statement} timezone={shift.timezone} />
                    </details> : <div className="payroll-line">{summary}</div>}
                    {shift.can_correct && canManageStaff(staff) && <button type="button" className="icon-btn"
                      aria-label={`${edit} · ${date} · ${shift.location_name}`} title={edit}
                      onClick={() => setCorrection({ employee: staff.full_name, shift })}><Pencil size={17} aria-hidden /></button>}
                  </li>;
                })}</ul>
              </details>}
            </Card>)}
          </div>
        )}</DataState>}</DataState>
      </section>}
      {visibleSection === 'pay' && canSetAccess && <section className="stack" aria-label={t('Оплата', 'Ücret')}>
        <LocationPayPanel partner={partnerId} onReview={canManageEmployees ? reviewPointPay : undefined} />
      </section>}
      {payrollReview && me && canManageEmployees && canSetAccess && <PayrollRecalculationDialog
        userId={me.user.id} points={locs.data ?? []} initial={payrollReview} onClose={() => setPayrollReview(null)} />}
      {correction && me && canManageEmployees && <ClosedShiftCorrection employee={correction.employee} shift={correction.shift}
        currency={currency} userId={me.user.id} onClose={() => setCorrection(null)} />}
      {edit && canOpenEdit && <StaffDialog key={selectedStaff?.user_id ?? 'new'} partnerId={partnerId} locations={locs} staff={selectedStaff}
        canSetAccess={canSetAccess}
        initialSection={edit === 'new' ? undefined : edit.section}
        onClose={() => setEdit(null)} onChangeAccess={changeAccess} />}
      {access && canManageEmployees && <ConfirmDialog open danger={access.staff.active} title={access.staff.active ? t('Закрыть доступ?', 'Erişim kapatılsın mı?') : t('Вернуть доступ?', 'Erişim geri açılsın mı?')} confirmLabel={access.staff.active ? t('Закрыть доступ', 'Erişimi kapat') : t('Вернуть доступ', 'Erişimi geri aç')}
        busy={setActive.isPending} error={setActive.error} onClose={() => setAccess(null)} onConfirm={() => setActive.mutate({ user: access.staff.user_id, active: !access.staff.active })}>
        <p><strong>{access.staff.full_name}</strong></p>
        <p>{access.staff.active ? t('Сотрудник сразу потеряет доступ к кабинету. Смены и начисления сохранятся.', 'Çalışanın panele erişimi hemen kapanır. Vardiyaları ve kazançları korunur.') : t('Сотрудник сможет снова войти в кабинет.', 'Çalışan panele yeniden giriş yapabilir.')}</p>
        {access.dirty && <p>{t('Несохранённые изменения карточки будут отброшены.', 'Karttaki kaydedilmemiş değişiklikler silinir.')}</p>}
      </ConfirmDialog>}
    </div>
  );
}

export function StaffPage() {
  const { t } = useLocale();
  const { me } = useSession();
  const ownedCards = franchiseePartnerCards(me);
  const delegated = ownedCards.length === 0 ? me?.assignments.find(a =>
    a.scope_type === 'partner' && a.permissions.some(p => p === 'staff.manage' || p === 'staff.view' || p === 'staff.create' || p === 'staff.pay_edit'))?.scope_id : undefined;
  const partner = ownedCards.length === 1 ? ownedCards[0] : delegated;
  return (
    <>
      <PageHeader title={t('Сотрудники', 'Çalışanlar')} />
      {ownedCards.length > 1 ? <EmptyState title={t('Уточните доступ к карточке франчайзи', 'Franchise kartı erişimini doğrulayın')} text={t(FRANCHISEE_CARD_AMBIGUITY, 'Bu hesap birden fazla franchise işletmecisinin kartına erişiyor. Franchise yöneticinize danışın.')} />
        : partner ? <StaffPanel key={partner} partnerId={partner} /> : <EmptyState title={t('Нет франчайзи', 'Franchise işletmecisi bulunamadı')} />}
    </>
  );
}
