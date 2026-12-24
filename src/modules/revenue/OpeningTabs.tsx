import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Store } from 'lucide-react';
import { useLocale } from '../../platform/locale';
import { useToast } from '../../ui/toast';
import { useSession } from '../../platform/session';
import { ConfirmDialog, Field, Input, Textarea } from '../../ui';
import { openingKey, submitOpening, type Opening } from './openings';
import type { LocationMonth } from './api';

function OpeningForm({ partner, onClose, onSent }: {
  partner: string; onClose: () => void; onSent: (id: string) => void;
}) {
  const { t } = useLocale();
  const { me } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const [city, setCity] = useState('');
  const [place, setPlace] = useState('');
  const [note, setNote] = useState('');
  const send = useMutation({
    networkMode: 'always',
    mutationFn: () => submitOpening(me!.user.id, partner, city, place, note),
    onSuccess: async id => {
      await client.invalidateQueries({ queryKey: openingKey(partner) });
      if (client.getQueryState(openingKey(partner))?.status === 'error') {
        toast(t('Заявка отправлена. Обновите список точек.', 'Talep gönderildi. Şube listesini yenileyin.'));
      }
      onSent(id);
    },
  });
  return <ConfirmDialog open title={t('Открытие новой точки', 'Yeni şube açılışı')}
    confirmLabel={t('Отправить заявку', 'Talebi gönder')} busy={send.isPending} error={send.error}
    disabled={!city.trim()} dirty={!!(city || place || note)} onConfirm={() => send.mutate()} onClose={onClose}>
    <p>{t('Менеджер по франшизе получит заявку и укажет первый этап подготовки.', 'Franchise yöneticisi talebinizi alıp ilk hazırlık aşamasını belirleyecek.')}</p>
    <Field label={t('Город', 'Şehir')} required>{id => <Input id={id} value={city} maxLength={80}
      onChange={event => setCity(event.target.value)} />}</Field>
    <Field label={t('ТЦ или адрес', 'AVM veya adres')} hint={t('Если уже выбрали место', 'Yer seçtiyseniz')}>
      {id => <Input id={id} value={place} maxLength={120} onChange={event => setPlace(event.target.value)} />}</Field>
    <Field label={t('Комментарий менеджеру', 'Yöneticiye not')}>
      {id => <Textarea id={id} rows={3} value={note} maxLength={500} onChange={event => setNote(event.target.value)} />}</Field>
  </ConfirmDialog>;
}

export function OpeningTabs({ partner, points, current, onPick, requests, selected, onSelect, legacy, history }: {
  partner?: string; points: LocationMonth[]; current?: string; onPick: (id: string) => void;
  requests: Opening[]; selected?: string; onSelect: (id: string) => void; legacy?: string; history?: () => void;
}) {
  const { t } = useLocale();
  const [adding, setAdding] = useState(false);
  const title = t('Добавить точку', 'Şube ekle');
  const opening = (id: string, label: string) => <button key={id} type="button" className="chip opening-chip"
    title={label} aria-label={t('Открытие', 'Açılış') + ' · ' + label}
    aria-pressed={selected === id} onClick={() => onSelect(id)}>
    <Store size={15} aria-hidden />{t('Открытие', 'Açılış')} · {label.length > 32 ? label.slice(0, 25) + '…' + label.slice(-5) : label}
  </button>;
  if (!partner && points.length < 2) return null;
  return <div className="chips point-chips opening-tabs" role="group" aria-label={t('Точка', 'Şube')}>
    {history && <button type="button" className="chip" aria-pressed={!selected} onClick={history}>{t('История выручки', 'Ciro geçmişi')}</button>}
    {points.length > 1 && <button type="button" className="chip" aria-pressed={!selected && !current}
      onClick={() => onPick('all')}>{t('Все точки', 'Tüm şubeler')}</button>}
    {points.map(point => <button key={point.location_id} type="button" className="chip"
      aria-pressed={!selected && point.location_id === current} onClick={() => onPick(point.location_id)}>
      {point.location_name}
    </button>)}
    {legacy && opening('legacy', legacy)}
    {requests.map((item, index) => {
      const label = item.place || item.city;
      const duplicate = requests.some(other => other !== item && (other.place || other.city) === label);
      return opening(item.id, duplicate ? label + ' №' + (index + 1) : label);
    })}
    {partner && <button type="button" className="chip add-opening" aria-label={title} title={title} onClick={() => setAdding(true)}>
      <Plus size={18} aria-hidden />
    </button>}
    {partner && adding && <OpeningForm partner={partner} onClose={() => setAdding(false)}
      onSent={id => { setAdding(false); onSelect(id); }} />}
  </div>;
}
