import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayPolicies, locationPaySet, type LocationPayPolicy } from './api';
import { usePaySchemes, type PayScheme } from './PaySchemes';

function LocationPayEditor({ partner, point, onClose }: { partner: string; point: LocationPayPolicy; onClose: () => void }) {
  const { t, locale } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const catalogue = usePaySchemes(partner);
  const [selection, setSelection] = useState<PayScheme>();
  const [date, setDate] = useState('');
  const schemes = (catalogue.data ?? []).filter(scheme => {
    const automatic = 'tiers' in scheme.policy ? scheme.policy.automatic : undefined;
    return scheme.active && (!automatic || (automatic.location_id === point.location_id && automatic.currency === point.currency));
  });
  const save = useMutation({
    mutationFn: (selected: PayScheme) => locationPaySet({
      location: point.location_id, scheme: selected.id, scheme_version: selected.version,
      effective_from: date || null, expected_revision: point.revision,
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
    onError: error => {
      if (toAppError(error).code === 'version-conflict') {
        void qc.invalidateQueries({ queryKey: ['location-pay', partner] });
        void qc.invalidateQueries({ queryKey: ['pay-schemes', partner] });
      }
    },
  });
  return <ConfirmDialog open title={t('Схема оплаты точки', 'Mağaza ücret planı')} confirmLabel={t('Сохранить', 'Kaydet')}
    disabled={!selection} dirty={Boolean(date || selection)} busy={save.isPending} error={save.error}
    onClose={onClose} onConfirm={() => { if (selection) save.mutate(selection); }}>
    <p><strong>{point.location_name}</strong></p>
    <Field label={t('Схема оплаты точки', 'Mağaza ücret planı')} required>
      {id => <Select id={id} value={selection?.id ?? ''}
        onChange={event => setSelection(schemes.find(scheme => scheme.id === event.target.value))}>
        <option value="">{t('Выберите схему', 'Planı seçin')}</option>
        {schemes.map(scheme => <option key={scheme.id} value={scheme.id}>{scheme.policy.name}</option>)}
      </Select>}
    </Field>
    {catalogue.isError && <DataState query={catalogue}>{() => null}</DataState>}
    <Field label={t('Действует с', 'Başlangıç tarihi')}
      hint={!date ? t(`По умолчанию ${formatDate(point.today, locale)}`, `Varsayılan tarih ${formatDate(point.today, locale)}`) : undefined}
      help={t('Для смен без схемы учитывается дата смены. Рассчитанные смены сохраняют свои условия.',
        'Ücret planı olmayan vardiyalarda vardiya tarihi dikkate alınır. Hesaplanan vardiyaların koşulları korunur.')}>
      {(id, describedBy) => <Input id={id} type="date" value={date} aria-describedby={describedBy}
        onChange={event => setDate(event.target.value)} />}
    </Field>
  </ConfirmDialog>;
}

export function LocationPayPanel({ partner }: { partner: string }) {
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ['location-pay', partner], queryFn: () => locationPayPolicies(partner) });
  const [editing, setEditing] = useState<LocationPayPolicy | null>(null);
  const unassignedLabel = t('Схема не назначена', 'Ücret planı atanmamış');
  return <Card title={t('Оплата по точкам', 'Mağazalara göre ücret')} className="pay-settings">
    <p className="faint">{t('Схема точки действует для всех, кто на ней работает. Если на дату смены схемы нет, начисление ожидает её назначения.',
      'Mağaza ücret planı o mağazada çalışan herkese uygulanır. Vardiya tarihinde plan yoksa kazanç, plan atanmasını bekler.')}</p>
    <DataState query={query}>{points => points.length ? <ul className="list">
      {points.map(point => <li key={point.location_id} className="pay-scheme-item">
        <div>
          <strong>{point.location_name}</strong>
          <div className="faint">{point.policy?.name ?? unassignedLabel}
            {point.effective_from && ` · ${t('с', 'başlangıç')} ${formatDate(point.effective_from, locale)}`}
          </div>
          {point.scheduled.map(assignment => <div key={assignment.effective_from} className="faint">
            {t('С', 'Başlangıç')} {formatDate(assignment.effective_from, locale)} · {assignment.policy?.name ?? unassignedLabel}
          </div>)}
        </div>
        <Button size="sm" aria-label={`${t('Изменить схему точки', 'Mağaza planını düzenle')} ${point.location_name}`}
          onClick={() => setEditing(point)}>{t('Изменить схему', 'Planı düzenle')}</Button>
      </li>)}
    </ul> : <p className="faint">{t('Нет действующих точек.', 'Aktif mağaza yok.')}</p>}</DataState>
    {editing && <LocationPayEditor partner={partner} point={editing} onClose={() => setEditing(null)} />}
  </Card>;
}
