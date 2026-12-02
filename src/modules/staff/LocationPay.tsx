import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError, type ErrorCode } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { sameJson } from '../../platform/offline';
import { Button, Card, Checkbox, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayPolicies, locationPayUpdate, type LocationPayPolicy, type LocationPayTerms } from './api';
import { PayExample, fixedPayHasPercent } from './Motivation';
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

type PointSave = { policy: LocationPayTerms; effectiveFrom: string | null; revision: number };

function uncertainSave(code?: ErrorCode) {
  return code === 'external-unavailable' || code === 'offline';
}

function isAssigned(point: LocationPayPolicy, request: PointSave) {
  if (point.revision <= request.revision) return false;
  const effective = request.effectiveFrom ?? point.today;
  return [point, ...point.scheduled].some(row => row.effective_from === effective && sameJson(row.policy, request.policy));
}

function LocationPayEditor({ partner, point, latestPoint, onClose }: {
  partner: string; point: LocationPayPolicy; latestPoint?: LocationPayPolicy; onClose: () => void;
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
  const automaticAllowed = point.currency === 'RUB';
  const usesQuote = method === 'automatic' && (!storedAutomatic || recalculate);
  const automaticDraft = useAutomaticPayDraft(usesQuote && automaticAllowed ? point.location_id : undefined);
  const waitingForQuote = automaticDraft.quote.fetchStatus !== 'idle';
  const formula = method === 'automatic' ? (usesQuote ? automaticDraft.policy : storedAutomatic) : draft.policy;
  const policy: LocationPayTerms | null = method && formula ? {
    ...formula, name: method === initialMethod && point.policy && !recalculate ? point.policy.name : methodLabels[method][0],
  } : null;
  const changed = method !== initialMethod || !sameJson(policy, point.policy);
  const dirty = Boolean(date || changed || recalculate);
  const needsZeroConfirmation = !point.policy && policy && isManualPayMethod(method) && isZeroPay(policy);
  const quoteReady = method !== 'automatic' || (automaticAllowed && (!usesQuote || (!waitingForQuote && automaticDraft.canSave)));
  const refreshQuote = () => {
    automaticDraft.acceptStarter(false);
    void qc.invalidateQueries({ queryKey: ['automatic-pay-preview', point.location_id], refetchType: 'none' });
  };
  const save = useMutation({
    mutationFn: ({ policy, effectiveFrom, revision }: PointSave) => locationPayUpdate({
      location: point.location_id, policy, effective_from: effectiveFrom, expected_revision: revision,
    }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['location-pay', partner] }),
        qc.invalidateQueries({ queryKey: ['staff-list', partner] }),
        qc.invalidateQueries({ queryKey: ['automatic-pay-days', partner] }),
        qc.invalidateQueries({ queryKey: ['staff'] }),
      ]);
      toast(t('Схема оплаты точки сохранена', 'Mağaza ücret planı kaydedildi'));
      onClose();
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
  const canSave = Boolean(policy && (date || changed) && quoteReady && (!needsZeroConfirmation || zeroConfirmed)
    && !needsReview && !alreadyAssigned);
  return <ConfirmDialog open title={t('Схема оплаты точки', 'Mağaza ücret planı')}
    confirmLabel={alreadyAssigned ? undefined : t('Сохранить', 'Kaydet')}
    cancelLabel={alreadyAssigned ? t('Закрыть', 'Kapat') : undefined}
    disabled={!canSave} dirty={!alreadyAssigned && dirty}
    busy={save.isPending} error={alreadyAssigned ? undefined : save.error}
    onClose={onClose} onConfirm={() => {
      if (canSave && policy) save.mutate({ policy, revision, effectiveFrom: date || null });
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
          help={!automaticAllowed ? t('Автоматический расчёт доступен на точках с выручкой в рублях.',
            'Otomatik hesaplama, cirosu ruble olan mağazalarda kullanılabilir.') : undefined}>{(id, describedBy) =>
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
          {usesQuote ? (waitingForQuote
            ? <p className="pay-help" role="status">{t('Загружаем расчёт для точки…', 'Mağaza için hesaplama yükleniyor…')}</p>
            : <AutomaticPayDraftPreview draft={automaticDraft} />)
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
          hint={!date ? t(`По умолчанию ${formatDate(point.today, locale)}`, `Varsayılan tarih ${formatDate(point.today, locale)}`) : undefined}
          help={t('Для смен без схемы учитывается дата смены. Рассчитанные смены сохраняют свои условия.',
            'Ücret planı olmayan vardiyalarda vardiya tarihi dikkate alınır. Hesaplanan vardiyaların koşulları korunur.')}>
          {(id, describedBy) => <Input id={id} type="date" value={date} aria-describedby={describedBy}
            onChange={event => setDate(event.target.value)} />}
        </Field>
      </>}
    </div></div>
  </ConfirmDialog>;
}

function LatestPayPreview({ point, date }: { point: LocationPayPolicy; date: string }) {
  const { t, locale } = useLocale();
  const version = [point, ...point.scheduled].filter(row => row.effective_from && row.effective_from <= date)
    .sort((a, b) => (b.effective_from ?? '').localeCompare(a.effective_from ?? ''))[0];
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
  const label = (policy: LocationPayTerms | null) => {
    const method = payMethod(policy);
    if (!method) return t('Схема не назначена', 'Ücret planı atanmamış');
    const [ru, tr] = methodLabels[method];
    return t(ru, tr);
  };
  return <>
    <div className="faint">{label(point.policy)}
      {point.effective_from && ` · ${t('с', 'başlangıç')} ${formatDate(point.effective_from, locale)}`}
    </div>
    {point.scheduled.map(assignment => <div key={assignment.effective_from} className="faint">
      {t('С', 'Başlangıç')} {formatDate(assignment.effective_from, locale)} · {label(assignment.policy)}
    </div>)}
  </>;
}

export function LocationPayPanel({ partner }: { partner: string }) {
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
      latestPoint={query.data?.find(point => point.location_id === editing.location_id)} onClose={() => setEditing(null)} />}
  </Card>;
}
