import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { command, toAppError, type ErrorCode } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { sameJson } from '../../platform/offline';
import { Button, Card, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayPolicies, locationPaySet, type LocationPayPolicy } from './api';
import { PayExample } from './Motivation';
import { AutomaticPayDraftPreview, ManualPayFields, isManualPayMethod, useAutomaticPayDraft, usePayDraft, usePaySchemes,
  type NamedPay, type PayScheme } from './PaySchemes';

function defaultSchemeName(label: string, pointName: string, schemes: PayScheme[]) {
  const taken = new Set(schemes.map(scheme => scheme.policy.name.trim().toLowerCase()));
  const base = `${label} · ${pointName}`.slice(0, 100).trimEnd();
  let name = base;
  for (let number = 2; taken.has(name.toLowerCase()); number += 1) {
    const suffix = ` (${number})`;
    name = base.slice(0, 100 - suffix.length).trimEnd() + suffix;
  }
  return name;
}

type PointAssignment = { scheme: PayScheme } | { policy: NamedPay };
type PointSave = { assignment: PointAssignment; effectiveFrom: string | null; revision: number };

function uncertainSave(code?: ErrorCode) {
  return code === 'external-unavailable' || code === 'offline';
}

function isAssigned(point: LocationPayPolicy, request: PointSave) {
  if (point.revision <= request.revision) return false;
  const version = [point, ...point.scheduled].find(row => row.effective_from === (request.effectiveFrom ?? point.today));
  if (!version) return false;
  const assignment = request.assignment;
  return 'scheme' in assignment
    ? version.scheme_id === assignment.scheme.id && version.scheme_version === assignment.scheme.version
    : sameJson(version.policy, assignment.policy);
}

function LocationPayEditor({ partner, point, latestPoint, onClose }: {
  partner: string; point: LocationPayPolicy; latestPoint?: LocationPayPolicy; onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const catalogue = usePaySchemes(partner);
  const [source, setSource] = useState<'saved' | 'automatic' | 'manual'>('saved');
  const [selection, setSelection] = useState<PayScheme>();
  const [date, setDate] = useState('');
  const [revision, setRevision] = useState(point.revision);
  const [name, setName] = useState<string>();
  const draft = usePayDraft();
  const automaticDraft = useAutomaticPayDraft(source === 'automatic' && point.currency === 'RUB' ? point.location_id : undefined);
  const method = source === 'manual' ? draft.mode : source;
  const methodLabels = {
    saved: t('Сохранённая схема', 'Kayıtlı plan'),
    automatic: t('Автоматический расчёт', 'Otomatik hesaplama'),
    'fixed-only': t('Фикс', 'Sabit ücret'),
    fixed: t('Фикс + процент', 'Sabit ücret + yüzde'),
    tiers: t('Свои ступени', 'Özel kademeler'),
  };
  const schemeName = name ?? defaultSchemeName(methodLabels[method], point.location_name, catalogue.data ?? []);
  const schemes = (catalogue.data ?? []).filter(scheme => {
    const automatic = 'tiers' in scheme.policy ? scheme.policy.automatic : undefined;
    return scheme.active && (!automatic || (automatic.location_id === point.location_id && automatic.currency === point.currency));
  });
  const formula = source === 'automatic' ? automaticDraft.policy : draft.policy;
  const assignment: PointAssignment | null = source === 'saved' ? (selection ? { scheme: selection } : null)
    : formula && schemeName.trim() && (source !== 'automatic' || automaticDraft.canSave)
      ? { policy: { ...formula, name: schemeName.trim() } } : null;
  const save = useMutation({
    mutationFn: ({ assignment: selected, effectiveFrom, revision }: PointSave) => {
      const request = { location: point.location_id, effective_from: effectiveFrom, expected_revision: revision };
      return 'scheme' in selected
        ? locationPaySet({ ...request, scheme: selected.scheme.id, scheme_version: selected.scheme.version })
        : command('location_pay_policy_create', { ...request, policy: selected.policy });
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['location-pay', partner] }),
        qc.invalidateQueries({ queryKey: ['pay-schemes', partner] }),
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
        await Promise.all([
          qc.invalidateQueries({ queryKey: ['location-pay', partner] }),
          qc.invalidateQueries({ queryKey: ['pay-schemes', partner] }),
        ]);
      }
    },
  });
  const error = save.error ? toAppError(save.error).code : undefined;
  const attempted = save.variables?.assignment;
  const attemptedScheme = attempted && 'scheme' in attempted ? attempted.scheme : undefined;
  const latestAttempted = schemes.find(scheme => scheme.id === attemptedScheme?.id);
  const newVersion = latestPoint && (latestPoint.revision !== revision
    || (attemptedScheme && latestAttempted?.version !== attemptedScheme.version));
  const needsReview = error === 'version-conflict' || (uncertainSave(error) && Boolean(newVersion));
  const alreadyAssigned = uncertainSave(error) && latestPoint && save.variables && isAssigned(latestPoint, save.variables);
  const canSave = Boolean(assignment && !needsReview && !alreadyAssigned);
  return <ConfirmDialog open title={t('Схема оплаты точки', 'Mağaza ücret planı')}
    confirmLabel={alreadyAssigned ? undefined : t('Сохранить', 'Kaydet')}
    cancelLabel={alreadyAssigned ? t('Закрыть', 'Kapat') : undefined}
    disabled={!canSave} dirty={!alreadyAssigned && Boolean(date || selection || source !== 'saved')}
    busy={save.isPending} error={alreadyAssigned ? undefined : save.error}
    onClose={onClose} onConfirm={() => {
      if (!canSave || !assignment) return;
      if ('policy' in assignment) setName(assignment.policy.name);
      save.mutate({ assignment, revision, effectiveFrom: date || null });
    }}>
    <div className="pay-settings"><div className="pay-layout">
      <p><strong>{point.location_name}</strong></p>
      {alreadyAssigned && <p role="status">{t('Схема уже назначена.', 'Ücret planı zaten atandı.')}</p>}
      {!alreadyAssigned && needsReview && latestPoint && <div className="pay-fields">
        <p><strong>{t('Актуальные назначения точки', 'Mağazanın güncel planları')}</strong></p>
        <PointPaySummary point={latestPoint} />
        <Button size="sm" disabled={!newVersion} onClick={() => {
          setRevision(latestPoint.revision);
          setSelection(selected => schemes.find(scheme => scheme.id === selected?.id));
          save.reset();
        }}>{t('Принять актуальную версию', 'Güncel sürümü kabul et')}</Button>
      </div>}
      {!alreadyAssigned && <>
      <Field label={t('Способ расчёта', 'Hesaplama yöntemi')}
        help={point.currency !== 'RUB' ? t('Автоматический расчёт доступен на точках с выручкой в рублях.',
          'Otomatik hesaplama, cirosu ruble olan mağazalarda kullanılabilir.') : undefined}>{(id, describedBy) =>
        <Select id={id} value={method} aria-describedby={describedBy} onChange={event => {
          const value = event.target.value;
          automaticDraft.acceptStarter(false);
          if (value === 'saved' || value === 'automatic') setSource(value);
          else if (isManualPayMethod(value)) {
            draft.changeMode(value);
            setSource('manual');
          }
        }}>
          <option value="saved">{methodLabels.saved}</option>
          <option value="automatic" disabled={point.currency !== 'RUB'}>{methodLabels.automatic}</option>
          <option value="fixed-only">{methodLabels['fixed-only']}</option>
          <option value="fixed">{methodLabels.fixed}</option>
          <option value="tiers">{methodLabels.tiers}</option>
        </Select>}
      </Field>
      {source === 'saved' ? <>
        <Field label={t('Схема оплаты точки', 'Mağaza ücret planı')} required>
          {id => <Select id={id} value={selection?.id ?? ''}
            onChange={event => setSelection(schemes.find(scheme => scheme.id === event.target.value))}>
            <option value="">{t('Выберите схему', 'Planı seçin')}</option>
            {schemes.map(scheme => <option key={scheme.id} value={scheme.id}>{scheme.policy.name}</option>)}
          </Select>}
        </Field>
        {catalogue.isError && <DataState query={catalogue}>{() => null}</DataState>}
        {catalogue.isSuccess && !schemes.length && <p className="pay-help">{t('Для этой точки пока нет сохранённых схем.',
          'Bu mağaza için kayıtlı plan bulunmuyor.')}</p>}
        {selection && <PayExample currency={point.currency} policy={selection.policy}
          automaticMode={'tiers' in selection.policy && Boolean(selection.policy.automatic)} />}
      </> : <>
        <Field label={t('Название схемы', 'Plan adı')} required>{id =>
          <Input id={id} maxLength={100} value={schemeName} onChange={event => setName(event.target.value)} />}
        </Field>
        {source === 'automatic' ? <AutomaticPayDraftPreview draft={automaticDraft} />
          : <><ManualPayFields draft={draft} currency={point.currency} />
            {draft.policy && <PayExample currency={point.currency} policy={draft.policy} />}
          </>}
      </>}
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

function PointPaySummary({ point }: { point: LocationPayPolicy }) {
  const { t, locale } = useLocale();
  const unassignedLabel = t('Схема не назначена', 'Ücret planı atanmamış');
  return <>
    <div className="faint">{point.policy?.name ?? unassignedLabel}
      {point.effective_from && ` · ${t('с', 'başlangıç')} ${formatDate(point.effective_from, locale)}`}
    </div>
    {point.scheduled.map(assignment => <div key={assignment.effective_from} className="faint">
      {t('С', 'Başlangıç')} {formatDate(assignment.effective_from, locale)} · {assignment.policy?.name ?? unassignedLabel}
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
