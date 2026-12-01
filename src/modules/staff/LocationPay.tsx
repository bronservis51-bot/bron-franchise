import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, Checkbox, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayPolicies, locationPaySet, staffLocationPaySet, type LocationPayPolicy, type StaffLocationPay } from './api';
import { usePaySchemes, type PayScheme } from './PaySchemes';

const personal = 'personal';

function EffectiveDate({ value, today, onChange }: { value: string; today: string; onChange: (day: string) => void }) {
  const { t, locale } = useLocale();
  return <Field label={t('Действует с', 'Başlangıç tarihi')}
    hint={!value ? t(`По умолчанию ${formatDate(today, locale)}`, `Varsayılan tarih ${formatDate(today, locale)}`) : undefined}
    help={t('Принятые смены сохраняют условия, по которым их рассчитали.', 'Kaydedilmiş vardiyaların ücret koşulları korunur.')}>
    {(id, describedBy) => <Input id={id} type="date" value={value} aria-describedby={describedBy}
      onChange={event => onChange(event.target.value)} />}
  </Field>;
}

function LocationPayEditor({ partner, point, onClose }: { partner: string; point: LocationPayPolicy; onClose: () => void }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const catalogue = usePaySchemes(partner);
  const [selection, setSelection] = useState<PayScheme | typeof personal>();
  const [date, setDate] = useState('');
  const schemes = (catalogue.data ?? []).filter(scheme => {
    const automatic = 'tiers' in scheme.policy ? scheme.policy.automatic : undefined;
    return scheme.active && (!automatic || (automatic.location_id === point.location_id && automatic.currency === point.currency));
  });
  const selected = typeof selection === 'object' ? selection : undefined;
  const schemeId = typeof selection === 'object' ? selection.id : selection ?? '';
  const save = useMutation({
    mutationFn: () => locationPaySet({
      location: point.location_id, scheme: selected?.id ?? null, scheme_version: selected?.version ?? null,
      effective_from: date || null, expected_revision: point.revision,
    }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['location-pay', partner] }),
        qc.invalidateQueries({ queryKey: ['staff'] }),
      ]);
      toast(t('Схема оплаты точки сохранена', 'Mağaza ücret planı kaydedildi'));
      onClose();
    },
    onError: error => {
      if (toAppError(error).code === 'version-conflict') {
        void qc.invalidateQueries({ queryKey: ['location-pay', partner] });
        void qc.invalidateQueries({ queryKey: ['pay-schemes', partner] });
      }
    },
  });
  return <ConfirmDialog open title={t('Схема оплаты точки', 'Mağaza ücret planı')} confirmLabel={t('Сохранить', 'Kaydet')}
    disabled={!selection} dirty={Boolean(date || selection)} busy={save.isPending} error={save.error}
    onClose={onClose} onConfirm={() => save.mutate()}>
    <p><strong>{point.location_name}</strong></p>
    <Field label={t('Схема оплаты точки', 'Mağaza ücret planı')} required>
      {id => <Select id={id} value={schemeId} onChange={event => {
        const id = event.target.value;
        setSelection(id === personal ? personal : schemes.find(scheme => scheme.id === id));
      }}>
        <option value="">{t('Выберите схему', 'Planı seçin')}</option>
        {schemes.map(scheme => <option key={scheme.id} value={scheme.id}>{scheme.policy.name}</option>)}
        <option value={personal}>{t('Личные условия сотрудников', 'Çalışanların kişisel koşulları')}</option>
      </Select>}
    </Field>
    {catalogue.isError && <DataState query={catalogue}>{() => null}</DataState>}
    <EffectiveDate value={date} today={point.today} onChange={setDate} />
  </ConfirmDialog>;
}

export function LocationPayPanel({ partner }: { partner: string }) {
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ['location-pay', partner], queryFn: () => locationPayPolicies(partner) });
  const [editing, setEditing] = useState<LocationPayPolicy | null>(null);
  const fallback = t('Личные условия сотрудников', 'Çalışanların kişisel koşulları');
  return <Card title={t('Оплата по точкам', 'Mağazalara göre ücret')} className="pay-settings">
    <DataState query={query}>{points => points.length ? <ul className="list">
      {points.map(point => <li key={point.location_id} className="pay-scheme-item">
        <div>
          <strong>{point.location_name}</strong>
          <div className="faint">{point.policy?.name ?? fallback}
            {point.effective_from && ` · ${t('с', 'başlangıç')} ${formatDate(point.effective_from, locale)}`}
          </div>
          {point.scheduled.map(assignment => <div key={assignment.effective_from} className="faint">
            {t('С', 'Başlangıç')} {formatDate(assignment.effective_from, locale)} · {assignment.policy?.name ?? fallback}
          </div>)}
        </div>
        <Button size="sm" aria-label={`${t('Изменить схему точки', 'Mağaza planını düzenle')} ${point.location_name}`}
          onClick={() => setEditing(point)}>{t('Изменить схему', 'Planı düzenle')}</Button>
      </li>)}
    </ul> : <p className="faint">{t('Нет действующих точек.', 'Aktif mağaza yok.')}</p>}</DataState>
    {editing && <LocationPayEditor partner={partner} point={editing} onClose={() => setEditing(null)} />}
  </Card>;
}

export function StaffLocationPaySummary({ mode }: { mode: StaffLocationPay }) {
  const { t, locale } = useLocale();
  return <>
    {mode.enabled && <div>{t('По точке смены', 'Vardiyanın mağazasına göre')}
      {mode.effective_from && ` · ${t('с', 'başlangıç')} ${formatDate(mode.effective_from, locale)}`}
    </div>}
    {mode.scheduled.map(change => <div key={change.effective_from} className="faint">
      {t('С', 'Başlangıç')} {formatDate(change.effective_from, locale)} · {change.enabled
        ? t('По точке смены', 'Vardiyanın mağazasına göre') : t('Личные условия', 'Kişisel koşullar')}
    </div>)}
  </>;
}

export function StaffLocationPayEditor({ partner, user, name, mode, onClose }: {
  partner: string; user: string; name: string; mode: StaffLocationPay; onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [enabled, setEnabled] = useState(mode.enabled);
  const [date, setDate] = useState('');
  const dirty = enabled !== mode.enabled || Boolean(date);
  const save = useMutation({
    mutationFn: () => staffLocationPaySet({ partner, user, enabled, effective_from: date || null, expected_revision: mode.revision }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['staff-list', partner] }),
        qc.invalidateQueries({ queryKey: ['staff'] }),
      ]);
      toast(t('Источник оплаты сохранён', 'Ücret kaynağı kaydedildi'));
      onClose();
    },
    onError: error => {
      if (toAppError(error).code === 'version-conflict') void qc.invalidateQueries({ queryKey: ['staff-list', partner] });
    },
  });
  return <ConfirmDialog open title={t('Источник оплаты', 'Ücret kaynağı')} confirmLabel={t('Сохранить', 'Kaydet')}
    dirty={dirty} disabled={!dirty} busy={save.isPending} error={save.error} onClose={onClose} onConfirm={() => save.mutate()}>
    <p><strong>{name}</strong></p>
    <Checkbox label={t('По точке смены', 'Vardiyanın mağazasına göre')} checked={enabled} onChange={setEnabled}
      hint={t('Если на эту дату у точки нет схемы, применяются подходящие личные условия. Личный автоматический расчёт действует только на точке, для которой его настроили.',
        'Bu tarihte mağazanın planı yoksa uygun kişisel koşullar uygulanır. Kişisel otomatik hesaplama yalnızca ayarlandığı mağazada geçerlidir.')} />
    <EffectiveDate value={date} today={mode.today} onChange={setDate} />
  </ConfirmDialog>;
}
