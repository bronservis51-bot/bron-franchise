import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { locationPayPolicies, locationPaySet, type LocationPayPolicy } from './api';
import { usePaySchemes, type PayScheme } from './PaySchemes';

const personal = 'personal';

function LocationPayEditor({ partner, point, onClose }: { partner: string; point: LocationPayPolicy; onClose: () => void }) {
  const { t, locale } = useLocale();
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
        qc.invalidateQueries({ queryKey: ['staff-location-pay-covered', partner] }),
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
        <option value={personal}>{t('Без схемы точки', 'Mağaza planı yok')}</option>
      </Select>}
    </Field>
    {catalogue.isError && <DataState query={catalogue}>{() => null}</DataState>}
    <Field label={t('Действует с', 'Başlangıç tarihi')}
      hint={!date ? t(`По умолчанию ${formatDate(point.today, locale)}`, `Varsayılan tarih ${formatDate(point.today, locale)}`) : undefined}
      help={t('Принятые смены сохраняют условия, по которым их рассчитали.', 'Kaydedilmiş vardiyaların ücret koşulları korunur.')}>
      {(id, describedBy) => <Input id={id} type="date" value={date} aria-describedby={describedBy}
        onChange={event => setDate(event.target.value)} />}
    </Field>
  </ConfirmDialog>;
}

export function LocationPayPanel({ partner }: { partner: string }) {
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ['location-pay', partner], queryFn: () => locationPayPolicies(partner) });
  const [editing, setEditing] = useState<LocationPayPolicy | null>(null);
  const fallback = t('Без схемы точки', 'Mağaza planı yok');
  return <Card title={t('Оплата по точкам', 'Mağazalara göre ücret')} className="pay-settings">
    <p className="faint">{t('Схема точки применяется ко всем сотрудникам, которые работают на ней. На точках без схемы действуют личные условия.',
      'Mağaza ücret planı o mağazada çalışan herkese uygulanır. Planı olmayan mağazalarda kişisel koşullar geçerlidir.')}</p>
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
