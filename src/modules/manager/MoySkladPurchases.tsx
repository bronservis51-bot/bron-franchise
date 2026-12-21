import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link2 } from 'lucide-react';
import { command } from '../../platform/backend';
import { formatDate, formatDateTime, monthLabel, monthStart } from '../../platform/dates';
import { ActionError, Alert, Button, Card, Checkbox, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import type { Location } from './api';

interface PurchaseLink {
  id: string;
  name: string;
  location_name: string | null;
  starts_on: string;
  active: boolean;
  fetched_at: string | null;
}

interface CounterpartyPreview { id: string; name: string; manual_count: number }

function LinkDialog({ partnerId, locations, refresh, onClose }: {
  partnerId: string; locations: Location[]; refresh: () => void; onClose: () => void;
}) {
  const toast = useToast();
  const activeLocations = locations.filter(point => point.status === 'active');
  const today = new Date();
  const maxMonth = monthStart(0, today).slice(0, 7);
  const year = Number(maxMonth.slice(0, 4));
  const monthCount = (year - Math.min(year, 2026)) * 12 + Number(maxMonth.slice(5));
  const months = Array.from({ length: monthCount }, (_, index) => monthStart(index - monthCount + 1, today));
  const [reference, setReference] = useState('');
  const [month, setMonth] = useState(`${maxMonth.slice(0, 4)}-01`);
  const [location, setLocation] = useState(locations.length === 1 ? activeLocations[0]?.id ?? '' : '');
  const [manualChecked, setManualChecked] = useState(false);
  const preview = useMutation({ mutationFn: () => command<CounterpartyPreview>('manager_purchase_link_preview', {
    partner: partnerId, reference: reference.trim(), starts_on: `${month}-01`,
  }) });
  const save = useMutation({
    mutationFn: (id: string) => command('manager_purchase_link_save', {
      partner: partnerId, reference: id, starts_on: `${month}-01`, location: location || null, manual_checked: manualChecked,
    }),
    onSuccess: () => { toast('Контрагент подключён'); refresh(); onClose(); },
  });
  const result = preview.data;
  const busy = preview.isPending || save.isPending;

  return <ConfirmDialog open title="Контрагент МойСклад" cancelLabel="Закрыть"
    confirmLabel={result ? 'Подключить' : 'Проверить ссылку'} busy={busy} error={save.error ?? preview.error}
    disabled={result ? result.manual_count > 0 && !manualChecked : !reference.trim() || !month || month > maxMonth}
    onClose={onClose} onConfirm={() => result ? save.mutate(result.id) : preview.mutate()}>
    {result ? <>
      <p><strong>{result.name}</strong></p>
      <p className="muted">{activeLocations.find(point => point.id === location)?.name ?? 'Все точки'} · {monthLabel(`${month}-01`)}</p>
      {result.manual_count > 0 && <Checkbox label="Ручные расходы на закупки сверены" checked={manualChecked}
        onChange={setManualChecked} hint={`Ручных записей за выбранный период — ${result.manual_count}`} />}
      <Button size="sm" variant="ghost" onClick={() => { preview.reset(); save.reset(); setManualChecked(false); }} disabled={busy}>
        Изменить данные
      </Button>
    </> : <>
      <Field label="Ссылка на карточку контрагента" required>{id => <Input id={id} autoFocus
        placeholder="https://online.moysklad.ru/…" value={reference} maxLength={500} disabled={busy}
        onChange={event => { preview.reset(); setReference(event.target.value); }} />}</Field>
      <Field label="Загружать с месяца" required>{id => <Select id={id} value={month} disabled={busy}
        onChange={event => { preview.reset(); setMonth(event.target.value); }}>
        {months.map(value => <option key={value} value={value.slice(0, 7)}>{monthLabel(value)}</option>)}
      </Select>}</Field>
      {activeLocations.length > 0 && <Field label="Куда относить закупки">{id => <Select id={id} value={location}
        onChange={event => setLocation(event.target.value)} disabled={busy}>
        <option value="">Все точки</option>
        {activeLocations.map(point => <option key={point.id} value={point.id}>{point.name}</option>)}
      </Select>}</Field>}
    </>}
  </ConfirmDialog>;
}

function usePurchaseLinks(partnerId: string) {
  const qc = useQueryClient();
  const queryKey = ['partner-purchase-links', partnerId];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey });
    void qc.invalidateQueries({ queryKey: ['finance'] });
  };
  const links = useQuery({ queryKey, queryFn: () => command<PurchaseLink[]>('manager_purchase_links', { partner: partnerId }) });
  return { links, refresh };
}

export function MoySkladPurchaseLinkNotice({ partnerId, locations }: { partnerId: string; locations: Location[] }) {
  const { links, refresh } = usePurchaseLinks(partnerId);
  const [adding, setAdding] = useState(false);
  if (!links.isSuccess || links.data.length > 0) return null;

  return <>
    <div className="partner-purchase-notice">
      <Alert tone="warning" title="Не указан контрагент для закупок"
        action={<Button size="sm" onClick={() => setAdding(true)}>Указать ссылку</Button>}>
        Для загрузки закупок нужна карточка контрагента в МойСклад. Персональная ссылка открывает магазин для заказов.
      </Alert>
    </div>
    {adding && <LinkDialog partnerId={partnerId} locations={locations} refresh={refresh} onClose={() => setAdding(false)} />}
  </>;
}

export function MoySkladPurchases({ partnerId, locations }: { partnerId: string; locations: Location[] }) {
  const toast = useToast();
  const { links, refresh } = usePurchaseLinks(partnerId);
  const [adding, setAdding] = useState(false);
  const toggle = useMutation({
    mutationFn: (link: PurchaseLink) => command('manager_purchase_link_enable', {
      partner: partnerId, counterparty: link.id, active: !link.active,
    }),
    onSuccess: (_, link) => { toast(link.active ? 'Импорт приостановлен' : 'Импорт возобновлён'); refresh(); },
  });

  return <Card title="Импорт закупок из МойСклад" icon={<Link2 size={16} aria-hidden />}
    actions={<Button size="sm" onClick={() => setAdding(true)}>Добавить контрагента</Button>}>
    <DataState query={links} skeleton={2} empty={rows => rows.length ? null : <p className="faint">Контрагенты не привязаны</p>}>
      {rows => rows.map(link => <div key={link.id} className="row between access-row">
        <div>
          <a href={`https://online.moysklad.ru/app/#company/edit?id=${link.id}`} target="_blank" rel="noopener noreferrer"><strong>{link.name}</strong></a>
          <p className="faint">{[link.location_name ?? 'Все точки', `с ${formatDate(link.starts_on)}`,
            !link.active ? 'На паузе' : link.fetched_at ? `Обновлено ${formatDateTime(link.fetched_at)}` : 'Ожидает загрузки'].join(' · ')}</p>
        </div>
        <Button size="sm" variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(link)}>
          {link.active ? 'Приостановить' : 'Возобновить'}
        </Button>
      </div>)}
    </DataState>
    <ActionError error={toggle.error} />
    {adding && <LinkDialog partnerId={partnerId} locations={locations} refresh={refresh} onClose={() => setAdding(false)} />}
  </Card>;
}
