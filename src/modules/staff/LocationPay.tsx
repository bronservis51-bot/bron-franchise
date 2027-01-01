import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError, type ErrorCode } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { sameJson } from '../../platform/offline';
import { ActionError, Button, Card, Checkbox, ConfirmDialog, DataState, DateInput, Field, MoneyInput, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayMoveStart, locationPayPolicies, locationPayUpdate, payrollRecalculationPreview, type LocationPayPolicy, type LocationPayTerms } from './api';
import { PayExample, fixedPayHasPercent } from './Motivation';
import { PayrollImpact, type PayrollReviewRange } from './PayrollRecalculation';
import { AutomaticPayDraftPreview, ManualPayFields, isManualPayMethod, useAutomaticPayDraft, usePayDraft } from './PointPayFields';

const methodLabels = {
  automatic: ['Автоматический расчёт', 'Otomatik hesaplama'],
  'fixed-only': ['Фикс', 'Sabit ücret'],
  fixed: ['Фикс + процент', 'Sabit ücret + yüzde'],
  tiers: ['Своя схема', 'Özel plan'],
} as const;
type PointPayMethod = keyof typeof methodLabels;

function payMethod(policy: LocationPayTerms | null): PointPayMethod | '' {
  if (!policy) return '';
  if ('mode' in policy) return fixedPayHasPercent(policy) ? 'fixed' : 'fixed-only';
  return policy.automatic ? 'automatic' : 'tiers';
}

function isZeroPay(policy: LocationPayTerms) {
  return 'mode' in policy
    ? !policy.fee_minor && !policy.rate_bp && !policy.rate_tiers?.some(tier => tier.rate_bp)
    : !policy.floor_minor && !policy.tiers.some(tier => tier.rate_bp || tier.bonus_minor);
}

function payFormula(policy: LocationPayTerms) {
  if ('mode' in policy) {
    const { mode, fee_minor, rate_bp, rate_tiers } = policy;
    return { mode, fee_minor, rate_bp, rate_tiers };
  }
  const { floor_minor, tiers, automatic } = policy;
  return { floor_minor, tiers, automatic: automatic && {
    location_id: automatic.location_id, currency: automatic.currency, staffing: automatic.staffing,
  } };
}

function samePayFormula(left?: LocationPayTerms | null, right?: LocationPayTerms | null) {
  return Boolean(left && right && sameJson(payFormula(left), payFormula(right)));
}

function currentTermsStart(point: LocationPayPolicy) {
  return point.terms_since ?? point.effective_from;
}

function payVersionAt(point: LocationPayPolicy, date: string) {
  const scheduled = [...point.scheduled].reverse().find(row => row.effective_from <= date);
  const currentStart = currentTermsStart(point);
  return scheduled ?? (currentStart && currentStart <= date ? point : undefined);
}

type PointSave = { policy: LocationPayTerms; revision: number } & (
  { action: 'update'; effectiveFrom: string | null } | { action: 'move'; from: string; effectiveFrom: string }
);

function uncertainSave(code?: ErrorCode) {
  return code === 'external-unavailable' || code === 'offline';
}

function isAssigned(point: LocationPayPolicy, request: PointSave) {
  if (point.revision <= request.revision) return false;
  const effective = request.effectiveFrom ?? point.today;
  return [point, ...point.scheduled].some(row => row.effective_from === effective && (request.action === 'move'
    ? samePayFormula(row.policy, request.policy) : sameJson(row.policy, request.policy)));
}

function LocationPayEditor({ partner, point, latestPoint, onClose, onReview }: {
  partner: string; point: LocationPayPolicy; latestPoint?: LocationPayPolicy; onClose: () => void;
  onReview?: (range: PayrollReviewRange) => void;
}) {
  const { t, locale } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const initialMethod = payMethod(point.policy);
  const [method, setMethod] = useState(initialMethod);
  const [date, setDate] = useState('');
  const [revision, setRevision] = useState(point.revision);
  const [recalculate, setRecalculate] = useState(false);
  const [zeroConfirmed, setZeroConfirmed] = useState(false);
  const storedAutomatic = initialMethod === 'automatic' ? point.policy : null;
  const draft = usePayDraft(storedAutomatic ? undefined : point.policy ?? undefined);
  const automaticAllowed = ['RUB','TRY','KZT'].includes(point.currency);
  const usesQuote = method === 'automatic' && (!storedAutomatic || recalculate);
  const local = point.currency !== 'RUB';
  const [floor, setFloor] = useState(storedAutomatic && 'tiers' in storedAutomatic ? String(storedAutomatic.floor_minor) : '');
  const [valid, setValid] = useState(true);
  const localReady = !local || (valid && Number(floor) > 0 && Number(floor) <= 1_176_470_588);
  const automaticDraft = useAutomaticPayDraft(usesQuote && automaticAllowed && localReady ? point.location_id : undefined,
    point.currency, local ? floor : undefined);
  const waitingForQuote = automaticDraft.quote.fetchStatus !== 'idle';
  const formula = method === 'automatic' ? (usesQuote ? automaticDraft.policy : storedAutomatic) : draft.policy;
  const policy: LocationPayTerms | null = method && formula ? {
    ...formula, name: method === initialMethod && point.policy && !recalculate ? point.policy.name : methodLabels[method][0],
  } : null;
  const changed = method !== initialMethod || !sameJson(policy, point.policy);
  const dirty = Boolean(date || (changed && (!usesQuote || Boolean(policy && !samePayFormula(policy, point.policy)))));
  const timeline = latestPoint?.revision === revision ? latestPoint : point;
  const targetDate = date || timeline.today;
  const currentStart = currentTermsStart(timeline);
  const moveFrom = date && currentStart && date < currentStart && samePayFormula(policy, point.policy)
    ? point.effective_from : null;
  const canMove = moveFrom === timeline.effective_from && samePayFormula(timeline.policy, point.policy);
  const alreadyEffective = !moveFrom && samePayFormula(policy, payVersionAt(timeline, targetDate)?.policy);
  const needsZeroConfirmation = !point.policy && policy && isManualPayMethod(method) && isZeroPay(policy);
  const unchangedQuote = recalculate && !waitingForQuote && samePayFormula(policy, timeline.policy);
  const quoteReady = method !== 'automatic' || (automaticAllowed && (!usesQuote || (!waitingForQuote && (automaticDraft.canSave || unchangedQuote))));
  const requiresImpact = Boolean(date && date < timeline.today && policy && quoteReady &&
    (moveFrom ? canMove : !alreadyEffective));
  const impactArgs = { location: point.location_id, from: date, through: null,
    policy: moveFrom ? undefined : policy ?? undefined, move_from: moveFrom ?? undefined, expected_revision: revision };
  const impact = useQuery({ queryKey: ['payroll-change-impact', impactArgs], enabled: requiresImpact,
    queryFn: () => payrollRecalculationPreview(impactArgs) });
  const refreshQuote = () => {
    automaticDraft.acceptStarter(false);
    void qc.invalidateQueries({ queryKey: ['automatic-pay-preview', point.location_id], refetchType: 'none' });
  };
  const save = useMutation({
    mutationFn: (request: PointSave) => {
      const location = point.location_id;
      const expected_revision = request.revision;
      if (request.action === 'move') {
        return locationPayMoveStart({ location, from: request.from, effective_from: request.effectiveFrom, expected_revision });
      }
      return locationPayUpdate({ location, policy: request.policy, effective_from: request.effectiveFrom, expected_revision });
    },
    onSuccess: async (_, request) => {
      const impactRange = requiresImpact && impact.data?.rows.some(row => row.before_minor !== null) ? impact.data : undefined;
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['location-pay', partner] }),
        qc.invalidateQueries({ queryKey: ['payroll-recalculation'] }),
        qc.invalidateQueries({ queryKey: ['staff-list', partner] }),
        qc.invalidateQueries({ queryKey: ['automatic-pay-days', partner] }),
        qc.invalidateQueries({ queryKey: ['staff'] }),
      ]);
      toast(request.action === 'move'
        ? t('Дата начала схемы перенесена', 'Ücret planının başlangıç tarihi taşındı')
        : t('Схема оплаты точки сохранена', 'Mağaza ücret planı kaydedildi'));
      onClose();
      if (impactRange && onReview) onReview({ location: point.location_id, from: impactRange.from, through: impactRange.through });
    },
    onError: async error => {
      const code = toAppError(error).code;
      if (code === 'version-conflict' || uncertainSave(code)) {
        await qc.invalidateQueries({ queryKey: ['location-pay', partner] });
      }
    },
  });
  const error = save.error ? toAppError(save.error).code : undefined;
  const newVersion = latestPoint && latestPoint.revision !== revision;
  const needsReview = error === 'version-conflict' || (uncertainSave(error) && Boolean(newVersion));
  const alreadyAssigned = uncertainSave(error) && latestPoint && save.variables && isAssigned(latestPoint, save.variables);
  const dateChangeAllowed = moveFrom ? canMove : !alreadyEffective && (date || changed);
  const canSave = Boolean(policy && dateChangeAllowed && quoteReady && (!needsZeroConfirmation || zeroConfirmed)
    && !needsReview && !alreadyAssigned && (!requiresImpact || (impact.isSuccess && !impact.isFetching)));
  const noChanges = alreadyEffective && !needsReview && !alreadyAssigned && !waitingForQuote && !save.isPending && !save.isError;
  let dateHint: string | undefined;
  if (moveFrom && currentStart) {
    dateHint = canMove
      ? t(`Начало действующей схемы будет перенесено с ${formatDate(currentStart, locale)} на ${formatDate(date, locale)}. Для досданных смен и смен без начисления в этом периоде будет действовать эта схема.`,
        `Geçerli planın başlangıcı ${formatDate(currentStart, locale)} tarihinden ${formatDate(date, locale)} tarihine taşınacak. Bu dönemde sonradan girilen ve kazancı henüz hesaplanmayan vardiyalarda bu plan uygulanacak.`)
      : t('Действующая схема изменилась. Откройте настройки заново, чтобы перенести её начало.',
        'Geçerli plan değişti. Başlangıcı taşımak için ayarları yeniden açın.');
  } else if (date && alreadyEffective) {
    dateHint = t('На выбранную дату уже действуют эти условия.', 'Bu koşullar seçilen tarihte zaten geçerli.');
  } else if (canSave) {
    dateHint = date
      ? t(`Будет сохранена новая версия с ${formatDate(date, locale)}.`, `${formatDate(date, locale)} tarihinden itibaren yeni sürüm kaydedilecek.`)
      : t('Новые условия вступят в силу сегодня.', 'Yeni koşullar bugün yürürlüğe girecek.');
    if (timeline.effective_from && targetDate < timeline.effective_from) {
      dateHint += ' ' + t('Действующие версии с более поздними датами сохранятся.', 'Daha sonraki tarihli geçerli sürümler korunacak.');
    } else {
      const nextVersion = timeline.scheduled.find(row => row.effective_from > targetDate && !samePayFormula(row.policy, policy));
      if (nextVersion) {
        dateHint += ' ' + t(`С ${formatDate(nextVersion.effective_from, locale)} действуют запланированные условия.`,
          `${formatDate(nextVersion.effective_from, locale)} tarihinden itibaren planlanan koşullar geçerli olacak.`);
      }
    }
  } else if (!date && currentStart && timeline.policy) {
    dateHint = t(`Текущая схема действует с ${formatDate(currentStart, locale)}.`, `Geçerli plan ${formatDate(currentStart, locale)} tarihinden beri uygulanıyor.`);
  }
  return <ConfirmDialog open title={t('Схема оплаты точки', 'Mağaza ücret planı')}
    confirmLabel={alreadyAssigned || noChanges ? undefined : moveFrom ? t('Перенести начало', 'Başlangıcı taşı') : t('Сохранить', 'Kaydet')}
    cancelLabel={alreadyAssigned ? t('Закрыть', 'Kapat') : noChanges ? t('Готово', 'Tamam') : undefined}
    disabled={!canSave} dirty={!alreadyAssigned && !noChanges && dirty}
    disabledReason={!canSave && !noChanges && !alreadyAssigned && !needsReview && !save.isError
      ? !method ? t('Выберите схему оплаты.', 'Ücret planını seçin.')
        : waitingForQuote || impact.isFetching ? t('Дождитесь расчёта.', 'Hesaplamayı bekleyin.')
        : !policy ? t('Проверьте условия оплаты.', 'Ücret koşullarını kontrol edin.')
        : needsZeroConfirmation && !zeroConfirmed ? t('Подтвердите нулевую оплату.', 'Sıfır ücreti onaylayın.')
        : !quoteReady ? t('Подтвердите стартовые ступени.', 'Başlangıç kademelerini onaylayın.')
        : undefined : undefined}
    busy={save.isPending} error={alreadyAssigned ? undefined : save.error}
    onClose={onClose} onConfirm={() => {
      if (!canSave || !policy) return;
      if (moveFrom) save.mutate({ action: 'move', from: moveFrom, policy, revision, effectiveFrom: date });
      else save.mutate({ action: 'update', policy, revision, effectiveFrom: date || null });
    }}>
    <div className="pay-settings"><div className="pay-layout">
      <p><strong>{point.location_name}</strong></p>
      {alreadyAssigned && <p role="status">{t('Схема уже назначена.', 'Ücret planı zaten atandı.')}</p>}
      {!alreadyAssigned && needsReview && latestPoint && <div className="pay-fields">
        <p><strong>{t('Актуальные назначения точки', 'Mağazanın güncel planları')}</strong></p>
        <PointPaySummary point={latestPoint} />
        <LatestPayPreview point={latestPoint} date={date || latestPoint.today} />
        <Button size="sm" disabled={!newVersion} onClick={() => {
          setRevision(latestPoint.revision);
          save.reset();
        }}>{t('Принять актуальную версию', 'Güncel sürümü kabul et')}</Button>
      </div>}
      {!alreadyAssigned && <>
        <Field label={t('Схема оплаты', 'Ücret planı')}
          help={!automaticAllowed ? t('Для этой валюты нет автоматической схемы.',
            'Bu para birimi için otomatik plan yok.') : undefined}>{(id, describedBy) =>
          <Select id={id} value={method} aria-describedby={describedBy} onChange={event => {
            const value = event.target.value;
            if (isManualPayMethod(value)) draft.changeMode(value);
            else if (value === 'automatic' && automaticAllowed) {
              if (!storedAutomatic) refreshQuote();
            } else return;
            setRecalculate(false);
            setZeroConfirmed(false);
            setMethod(value);
          }}>
            <option value="" disabled hidden>{t('Выберите схему', 'Planı seçin')}</option>
            {Object.entries(methodLabels).map(([id, [ru, tr]]) =>
              <option key={id} value={id} disabled={id === 'automatic' && !automaticAllowed}>{t(ru, tr)}</option>)}
          </Select>}
        </Field>
        {method === 'automatic' && <>
          <p className="pay-help">{t('После 15 отчётных дней с положительной суммарной выручкой стартовая шкала обновится со следующего дня. Дальше вы решаете, когда менять условия.',
            'Toplam ciro pozitifse 15 raporlu günün ardından başlangıç kademeleri ertesi gün güncellenir. Sonraki değişikliklere siz karar verirsiniz.')}</p>
          {usesQuote && local && <Field label={t('Гарантия за смену', 'Vardiya garantisi') + ', ' + point.currency} required
            hint={t('От местной гарантии зависят пороги выручки и премии. Проценты берутся из шкалы сети.',
              'Ciro eşikleri ve primler yerel garantiye bağlıdır. Oranlar ağdan alınır.')}
            error={floor && !localReady ? t('Проверьте сумму гарантии.', 'Garanti tutarını kontrol edin.') : undefined}>
            {(id, describedBy) => <MoneyInput id={id} currency={point.currency} value={floor} describedBy={describedBy}
              onChange={setFloor} onValidityChange={setValid} requireExplicitValue />}
          </Field>}
          {usesQuote ? (waitingForQuote
            ? <p className="pay-help" role="status">{t('Загружаем расчёт для точки…', 'Mağaza için hesaplama yükleniyor…')}</p>
            : <AutomaticPayDraftPreview draft={automaticDraft} unchanged={unchangedQuote} previous={recalculate ? storedAutomatic : null} />)
            : <PayExample currency={point.currency} policy={storedAutomatic} automaticMode />}
          {storedAutomatic && automaticAllowed && (recalculate
            ? <Button size="sm" onClick={() => setRecalculate(false)}>{t('Вернуться к действующей схеме', 'Geçerli plana dön')}</Button>
            : <Button size="sm" onClick={() => { refreshQuote(); setRecalculate(true); }}>
              {t('Пересчитать по данным точки', 'Mağaza verilerinden yeniden hesapla')}
            </Button>)}
        </>}
        {isManualPayMethod(method) && <>
          <ManualPayFields draft={draft} currency={point.currency} />
          {draft.policy && <PayExample currency={point.currency} policy={draft.policy} />}
        </>}
        {needsZeroConfirmation && <Checkbox label={t('Подтверждаю нулевую оплату по этой схеме', 'Bu planda ücretin sıfır olduğunu onaylıyorum')}
          checked={zeroConfirmed} onChange={setZeroConfirmed} />}
        <Field label={t('Действует с', 'Başlangıç tarihi')}
          hint={dateHint && <span role="status">{dateHint}</span>}
          help={t('Для закрытых смен перерасчёт подтверждается отдельно.',
            'Kapalı vardiyalar için yeniden hesaplama ayrıca onaylanır.')}>
          {(id, describedBy) => <DateInput id={id} value={date} aria-describedby={describedBy} onChange={setDate} />}
        </Field>
        {noChanges && method === 'automatic' && <p className="pay-help">{t('Чтобы задать свои ставки, выберите «Своя схема».',
          'Oranları kendiniz belirlemek için «Özel plan» seçin.')}</p>}
        {requiresImpact && <section className="stack" aria-label={t('Влияние на начисления', 'Kazançlara etkisi')}>
          {impact.isFetching && <p role="status">{t('Сверяем начисления…', 'Kazançlar karşılaştırılıyor…')}</p>}
          <ActionError error={impact.error} />
          {impact.isError && <Button size="sm" onClick={() => void impact.refetch()}>{t('Повторить сверку', 'Karşılaştırmayı tekrarla')}</Button>}
          {impact.data && !impact.isFetching && <PayrollImpact plan={impact.data} />}
        </section>}
      </>}
    </div></div>
  </ConfirmDialog>;
}

function LatestPayPreview({ point, date }: { point: LocationPayPolicy; date: string }) {
  const { t, locale } = useLocale();
  const version = payVersionAt(point, date);
  return <section className="pay-fields" aria-label={t('Актуальный расчёт', 'Güncel hesaplama')}>
    <p>{t(`Актуальный расчёт на ${formatDate(date, locale)}`, `${formatDate(date, locale)} tarihindeki güncel hesaplama`)}</p>
    {version?.policy ? <PayExample key={version.effective_from} currency={point.currency} policy={version.policy}
      automaticMode={payMethod(version.policy) === 'automatic'} /> :
      <p className="pay-help">{!version && date < point.today
        ? t('Схема за эту дату недоступна в списке назначений.', 'Bu tarihteki plan atama listesinde görünmüyor.')
        : t('Схема оплаты на эту дату не назначена.', 'Bu tarih için ücret planı atanmamış.')}</p>}
  </section>;
}

function PointPaySummary({ point }: { point: LocationPayPolicy }) {
  const { t, locale } = useLocale();
  const currentStart = currentTermsStart(point);
  const label = (policy: LocationPayTerms | null) => {
    const method = payMethod(policy);
    if (!method) return t('Схема не назначена', 'Ücret planı atanmamış');
    const [ru, tr] = methodLabels[method];
    return t(ru, tr);
  };
  return <>
    <div className="faint">
      {point.policy && currentStart && `${t('Действует с', 'Başlangıç')} ${formatDate(currentStart, locale)} · `}
      {label(point.policy)}
    </div>
    {point.scheduled.map((assignment, index) => {
      const previous = index === 0 ? point.policy : point.scheduled[index - 1].policy;
      if (previous === assignment.policy || samePayFormula(previous, assignment.policy)) return null;
      const mechanism = payMethod(assignment.policy);
      const description = mechanism && mechanism === payMethod(previous)
        ? t('Новые условия', 'Yeni koşullar') : label(assignment.policy);
      return <div key={assignment.effective_from} className="faint">
        {t('Запланировано с', 'Planlanan başlangıç')} {formatDate(assignment.effective_from, locale)} · {description}
      </div>;
    })}
  </>;
}

export function LocationPayPanel({ partner, onReview }: { partner: string; onReview?: (range: PayrollReviewRange) => void }) {
  const { t } = useLocale();
  const query = useQuery({ queryKey: ['location-pay', partner], queryFn: () => locationPayPolicies(partner) });
  const [editing, setEditing] = useState<LocationPayPolicy | null>(null);
  return <Card title={t('Оплата по точкам', 'Mağazalara göre ücret')} className="pay-settings">
    <p className="faint">{t('Схема точки действует для всех, кто на ней работает. Если на дату смены схемы нет, начисление ожидает её назначения.',
      'Mağaza ücret planı o mağazada çalışan herkese uygulanır. Vardiya tarihinde plan yoksa kazanç, plan atanmasını bekler.')}</p>
    <DataState query={query}>{points => points.length ? <ul className="list">
      {points.map(point => <li key={point.location_id} className="pay-scheme-item">
        <div>
          <strong>{point.location_name}</strong>
          <PointPaySummary point={point} />
        </div>
        <Button size="sm" aria-label={`${t('Изменить схему точки', 'Mağaza planını düzenle')} ${point.location_name}`}
          onClick={() => setEditing(point)}>{t('Изменить схему', 'Planı düzenle')}</Button>
      </li>)}
    </ul> : <p className="faint">{t('Нет действующих точек.', 'Aktif mağaza yok.')}</p>}</DataState>
    {editing && <LocationPayEditor partner={partner} point={editing}
      latestPoint={query.data?.find(point => point.location_id === editing.location_id)} onClose={() => setEditing(null)} onReview={onReview} />}
  </Card>;
}
