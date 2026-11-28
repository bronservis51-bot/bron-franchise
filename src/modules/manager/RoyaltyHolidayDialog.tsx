import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toAppError } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { Button, Chips, ConfirmDialog, Field, Input } from '../../ui';
import { useToast } from '../../ui/toast';
import { royaltyHolidayDates, type RoyaltyHolidayPeriod } from '../finance/financeReport';
import { royaltyExtraHolidaySet, royaltyHolidayStartSet } from './api';

const firstCalendarDate = '0001-01-01';
const lastCalendarDate = '9999-12-31';
const calendarDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= firstCalendarDate && value <= lastCalendarDate;

export function RoyaltyHolidayDialog({ partner, opening, periods, revision, onClose }: {
  partner: string; opening: string | null; periods: RoyaltyHolidayPeriod[]; revision: number; onClose: () => void;
}) {
  const query = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<'opening' | 'extra'>('opening');
  const [savedOpening] = useState(opening);
  const [savedRevision] = useState(revision);
  const [openingDate, setOpeningDate] = useState(opening ?? '');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [selected, setSelected] = useState<RoyaltyHolidayPeriod | null>(null);
  const [removing, setRemoving] = useState(false);
  const edit = (period: RoyaltyHolidayPeriod | null, remove = false) => {
    setSelected(period);
    setStartsOn(period?.starts_on ?? '');
    setEndsOn(period?.ends_on ?? '');
    setRemoving(remove);
  };
  const openingChanged = (openingDate || null) !== savedOpening;
  const extraChanged = removing || startsOn !== (selected?.starts_on ?? '') || endsOn !== (selected?.ends_on ?? '');
  const datesReversed = Boolean(startsOn && endsOn && startsOn > endsOn);
  const extraValid = removing || (calendarDate(startsOn) && calendarDate(endsOn) && !datesReversed);
  const revisionChanged = revision !== savedRevision;
  const confirmDisabled = mode === 'opening' ? !openingChanged : !extraChanged || !extraValid || revisionChanged;
  const mutation = useMutation({
    mutationFn: () => mode === 'opening'
      ? royaltyHolidayStartSet(partner, openingDate || null, savedOpening)
      : royaltyExtraHolidaySet(partner, removing ? null : { starts_on: startsOn, ends_on: endsOn }, selected, savedRevision),
    onSuccess: () => {
      toast(mode === 'extra' && removing ? 'Период отменён' : 'Настройки каникул сохранены');
      void query.invalidateQueries({ queryKey: ['royalty'] });
      void query.invalidateQueries({ queryKey: ['finance'] });
      onClose();
    },
    onError: error => {
      if (toAppError(error).code === 'version-conflict') void query.invalidateQueries({ queryKey: ['royalty', 'partner', partner] });
    },
  });

  return <ConfirmDialog open title="Каникулы по роялти"
    confirmLabel={mode === 'opening' ? 'Сохранить дату' : removing ? 'Отменить период' : 'Сохранить период'} busy={mutation.isPending}
    error={mutation.error} dirty={openingChanged || extraChanged} disabled={confirmDisabled}
    onClose={onClose} onConfirm={() => mutation.mutate()}>
    <Chips options={[{ id: 'opening', label: 'При открытии' }, { id: 'extra', label: 'По решению сети' }]}
      value={mode} onChange={next => { if (!mutation.isPending) { setMode(next); mutation.reset(); } }} label="Вид каникул" />
    {mode === 'opening' ? <>
      <Field label="Подтверждённая дата открытия" hint="Каникулы действуют два календарных месяца с даты открытия.">
        {id => <Input id={id} type="date" value={openingDate} onChange={event => setOpeningDate(event.target.value)} />}
      </Field>
      {savedOpening && !openingDate && <p>При сохранении начисления за дни каникул при открытии пересчитаются.</p>}
    </> : <div className="stack">
      {periods.length > 0 && <ul className="list" aria-label="Назначенные периоды">
        {periods.map(period => <li key={period.starts_on + period.ends_on}>
          <strong>{royaltyHolidayDates([period], 'ru-RU')}</strong>
          <div className="row">
            <Button size="sm" variant="ghost" disabled={mutation.isPending} onClick={() => edit(period)}>Изменить</Button>
            <Button size="sm" variant="ghost" disabled={mutation.isPending} onClick={() => edit(period, true)}>Отменить</Button>
          </div>
        </li>)}
      </ul>}
      {selected && <Button size="sm" variant="secondary" disabled={mutation.isPending} onClick={() => edit(null)}>Добавить новый период</Button>}
      {revisionChanged && <p role="status">Список периодов обновился. Откройте каникулы заново.</p>}
      {removing && selected ? <p>После отмены периода {royaltyHolidayDates([selected], 'ru-RU')} начисления за эти дни пересчитаются.</p> : <>
        {selected && <p>Изменение периода с {formatDate(selected.starts_on)} по {formatDate(selected.ends_on)}.</p>}
        <div className="grid grid-2">
          <Field label="Первый день каникул" required>{id => <Input id={id} type="date" min={firstCalendarDate} max={lastCalendarDate} value={startsOn}
            onChange={event => setStartsOn(event.target.value)} />}</Field>
          <Field label="Последний день включительно" required error={datesReversed ? 'Укажите дату не раньше первого дня' : undefined}>
            {id => <Input id={id} type="date" min={startsOn || firstCalendarDate} max={lastCalendarDate} value={endsOn}
              onChange={event => setEndsOn(event.target.value)} />}
          </Field>
        </div>
      </>}
    </div>}
  </ConfirmDialog>;
}
