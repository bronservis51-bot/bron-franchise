import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { monthLabel, monthStart, shiftMonth } from '../../platform/dates';
import { formatMoneyShort } from '../../platform/money';
import { ConfirmDialog, DataState, Field, Input, MoneyInput, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { planSuggestions, saveDailyPlans, type PlanDraft } from '../revenue/plans';

export function PlanSuggestDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const currentMonth = monthStart();
  const nextMonth = shiftMonth(currentMonth, 1);
  const [month, setMonth] = useState(nextMonth);
  const [growth, setGrowth] = useState('5');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const bp = Math.round(Number(growth.trim().replace(',', '.')) * 100);
  const validGrowth = /^-?\d+(?:[.,]\d{1,2})?$/.test(growth.trim()) && bp >= -2000 && bp <= 5000;
  const q = useQuery({ queryKey: ['revenue', 'plan-suggestions', month, bp], enabled: validGrowth,
    queryFn: () => planSuggestions(month, bp) });
  const changes: PlanDraft[] = (q.data ?? []).flatMap(s => {
    const amount = drafts[s.location_id] ?? s.current_plan_minor ?? s.proposed_minor;
    return amount && amount !== s.current_plan_minor && (s.workdays > 0 || amount === '0')
      ? [{ location_id: s.location_id, amount_minor: amount }] : [];
  });
  const save = useMutation({
    mutationFn: () => saveDailyPlans(month, changes),
    onSuccess: () => { toast(`План на ${monthLabel(month)} сохранён`); void qc.invalidateQueries({ queryKey: ['revenue'] }); onClose(); },
  });
  const chooseMonth = (next: string) => {
    setMonth(next);
    setDrafts({});
    setInvalid({});
  };
  return <ConfirmDialog open title="Предложить план" confirmLabel="Сохранить планы" busy={save.isPending}
    error={save.error ?? q.error} disabled={!validGrowth || !q.isSuccess || !changes.length || Object.values(invalid).some(Boolean)}
    dirty={Object.keys(drafts).length > 0} onClose={onClose} onConfirm={() => save.mutate()}>
    <div className="grid grid-2" style={{ gap: 12 }}>
      <Field label="Месяц">{id => <Select id={id} value={month} onChange={e => chooseMonth(e.target.value)}>
        <option value={currentMonth}>{monthLabel(currentMonth)}</option>
        <option value={nextMonth}>{monthLabel(nextMonth)}</option>
      </Select>}</Field>
      <Field label="Цель роста, %" error={validGrowth ? undefined : 'От −20 до +50 %'}>{(id, describedBy) => (
        <Input id={id} aria-describedby={describedBy} inputMode="decimal" value={growth} onChange={e => setGrowth(e.target.value)} />
      )}</Field>
    </div>
    <p className="muted">Из трёх последних закрытых месяцев берём те, где сдана выручка за все рабочие дни.
      По средним за каждый день недели считаем план на выбранный месяц с учётом роста.</p>
    {validGrowth && <DataState query={q}>{list => <>
      <p role="status">К сохранению на {monthLabel(month)} · {changes.length} из {list.length}</p>
      <div className="plan-suggest">
        {list.map(s => <div key={s.location_id} className="plan-row">
          <span><strong>{s.location_name}</strong><span className="faint" style={{ display: 'block' }}>{s.partner_name}</span></span>
          {s.workdays > 0 ? <Field label={`План, ${s.currency}`} hint={
            s.current_plan_minor ? 'Уже установлен. Измените сумму, если нужно.' :
            !s.proposed_minor ? 'Недостаточно данных. Введите сумму вручную или оставьте поле пустым.' :
            'Предложение можно изменить. Пустое поле пропустит точку.'}>{id => (
            <MoneyInput id={id} value={drafts[s.location_id] ?? s.current_plan_minor ?? s.proposed_minor ?? ''} currency={s.currency} preserveBlank
              onChange={value => setDrafts(current => ({ ...current, [s.location_id]: value }))}
              onValidityChange={value => setInvalid(current => ({ ...current, [s.location_id]: !value }))} />
          )}</Field> : <span className="faint">Нет рабочих дней</span>}
          {s.current_plan_minor && s.proposed_minor && s.proposed_minor !== s.current_plan_minor && (
            <button type="button" className="link-btn" onClick={() => setDrafts(current => ({ ...current, [s.location_id]: s.proposed_minor! }))}>
              Подставить {formatMoneyShort(s.proposed_minor, s.currency)}
            </button>
          )}
        </div>)}
      </div>
    </>}</DataState>}
  </ConfirmDialog>;
}
