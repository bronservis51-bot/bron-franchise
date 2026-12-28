import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { monthLabel, monthStart, shiftMonth } from '../../platform/dates';
import { formatMoneyShort } from '../../platform/money';
import { useSession } from '../../platform/session';
import { Button, Checkbox, ConfirmDialog, DataState, Field, Input, MoneyInput, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { planSuggestions, saveMonthlyPlans, type PlanDraft, type PlanSuggestion } from '../revenue/plans';
import '../revenue/revenue-plan.css';

const reasons = {
  drop: 'Падение от 50%. Проверьте кассу',
  incomplete: 'Нет трёх полных месяцев с выручкой',
  opening: 'Стартовый ориентир',
  missing_opening: 'Не все отчёты за первые 15 дней',
  review: 'Разовая проверка за первые 15 дней',
};

type Edit = { selected?: boolean; manual?: string; invalid?: boolean; useProposal?: boolean; reset?: number; version: string | null };

export function PlanSuggestDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { me, scopeRevision } = useSession();
  const current = monthStart();
  const next = shiftMonth(current, 1);
  const [month, setMonth] = useState(next);
  const [growth, setGrowth] = useState<string>();
  const [original, setOriginal] = useState<number>();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [search, setSearch] = useState('');
  const [exceptions, setExceptions] = useState(false);
  const bp = growth === undefined ? null : Math.round(Number(growth.trim().replace(',', '.')) * 100);
  const valid = bp === null || (/^\d+(?:[.,]\d{1,2})?$/.test(growth!.trim()) && bp <= 5000);
  const q = useQuery({
    queryKey: ['revenue', 'monthly-board', me?.user.id, scopeRevision, month, bp],
    enabled: valid, refetchOnWindowFocus: false, refetchOnReconnect: false,
    placeholderData: (data, old) => old?.queryKey[4] === month && old.queryKey[2] === me?.user.id &&
      old.queryKey[3] === scopeRevision ? keepPreviousData(data) : undefined,
    queryFn: () => planSuggestions(month, bp),
  });
  const saved = original ?? q.data?.growth_bp;
  const policyChanged = bp !== null && bp !== saved;
  const edit = (s: PlanSuggestion, values: Partial<Edit>) => setEdits(prev => ({
    ...prev, [s.location_id]: { ...(prev[s.location_id] ?? {version: s.version}), ...values },
  }));
  const rows = (q.data?.rows ?? []).map(s => {
    const e = edits[s.location_id];
    const proposed = e?.useProposal || !s.current_plan_minor;
    const value = e?.manual ?? (proposed ? s.proposed_minor : s.current_plan_minor) ?? '';
    const error = e?.invalid || !value || value === '0' || BigInt(value) > 9223372036854775807n;
    const changed = value !== s.current_plan_minor || s.review;
    return { s, e, value, error, changed, proposed };
  });
  const visible = rows.filter(({ s }) => (!exceptions || s.reason) &&
    (s.partner_name + ' ' + s.location_name).toLowerCase().includes(search.trim().toLowerCase()));
  const selected = rows.filter(r => r.e?.selected);
  const invalid = selected.some(r => r.error || !r.changed);
  const plans: PlanDraft[] = selected.map(({ s, value, e, proposed }) => ({
    location_id: s.location_id, amount_minor: value, currency: s.currency, version: e!.version,
    automatic: proposed && e?.manual === undefined, review: s.review, reason: s.reason,
  }));
  const totals = new Map<string, bigint>();
  if (!invalid) for (const p of plans) totals.set(p.currency, (totals.get(p.currency) ?? 0n) + BigInt(p.amount_minor));
  const pending = q.isFetching || !q.isSuccess || !valid || q.isPlaceholderData;
  const save = useMutation({
    mutationFn: () => saveMonthlyPlans(month, plans, { bp: bp ?? saved!, previous: saved! }),
    onSuccess: () => {
      toast(plans.length ? 'Планы сохранены · ' + plans.length : 'Рост для сети сохранён');
      void qc.invalidateQueries({ queryKey: ['revenue'] });
      onClose();
    },
  });
  const dirty = policyChanged || Object.values(edits).some(e => e.manual !== undefined || e.selected || e.invalid);
  const ready = visible.filter(r => !r.s.reason && !r.s.current_plan_minor && !r.error && r.changed);
  const hidden = selected.filter(r => !visible.includes(r)).length;
  return <ConfirmDialog open className="monthly-board" title="Планы точек" busy={save.isPending} dirty={dirty}
    confirmLabel={plans.length ? 'Утвердить · ' + plans.length : policyChanged ? 'Сохранить рост' : 'Утвердить'}
    disabled={pending || invalid || (!plans.length && !policyChanged)}
    error={save.error} onClose={onClose} onConfirm={() => save.mutate()}>
    <fieldset className="goal-batch" disabled={save.isPending}>
      <div className="goal-controls">
        <Field label="Месяц плана">{id => <Select id={id} value={month} onChange={event => {
          if (Object.values(edits).some(e => e.selected || e.invalid || e.manual !== undefined) &&
            !window.confirm('Сменить месяц и сбросить выбор точек и правки сумм?')) return;
          setEdits({});
          setMonth(event.target.value);
        }}>
          {[current, next].map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </Select>}</Field>
        <Field label="Рост для сети, %" error={valid ? undefined : 'От 0 до 50 %, до двух знаков после запятой'}>
          {(id, desc) => <Input id={id} aria-describedby={desc} inputMode="decimal" disabled={saved === undefined}
            value={growth ?? (saved === undefined ? '' : String(saved / 100).replace('.', ','))}
            onChange={event => { setOriginal(saved); setGrowth(event.target.value); }} />}</Field>
        <Field label="Поиск">{id => <Input id={id} type="search" placeholder="Точка или франчайзи"
          value={search} onChange={e => setSearch(e.target.value)} />}</Field>
      </div>
      <details className="goal-help">
        <summary>Как считается план</summary>
        Берём 92% от средней выручки за два месяца с двойным весом последнего.
        После рекорда учитываем до четверти прироста к лучшему из двух предшествующих месяцев.
        Нижняя граница — минимум за три месяца плюс рост. Округляем до тысячи.
      </details>
      {policyChanged && valid && <p role="status">При сохранении процент изменится для всей сети. Ручные суммы и утверждённые планы останутся прежними.</p>}
      <DataState query={q}>{data => <>
        {data.rows.some(s => s.preliminary) && <p className="faint">Черновик по закрытым месяцам. В начале месяца откройте список заново.</p>}
        <div className="goal-tools">
          <Checkbox checked={exceptions} onChange={setExceptions} label={'На проверку · ' + rows.filter(r => r.s.reason).length} />
          <Button size="sm" disabled={pending || !ready.length} onClick={() => ready.forEach(r => edit(r.s, { selected: true }))}>
            Выбрать готовые · {ready.length}
          </Button>
          {plans.length > 0 && <Button size="sm" onClick={() => setEdits(prev => Object.fromEntries(
            Object.entries(prev).map(([id,e]) => [id, { ...e, selected: false }]))) }>Снять выбор</Button>}
        </div>
        <div className="goal-summary" role="status">
          {!valid ? 'Проверьте процент роста' : pending ? 'Обновляем расчёт…' : invalid ? 'Проверьте выбранные суммы' :
            ['Выбрано ' + selected.length + ' из ' + rows.length, ...Array.from(totals, ([c,v]) => formatMoneyShort(v,c))].join(' · ')}
          {hidden > 0 && <div>Включая скрытые фильтром · {hidden}</div>}
        </div>
        {!visible.length && <p>{rows.length ? 'Нет совпадений' : 'Нет активных точек на этот месяц'}</p>}
        {rows.map(r => {
          const { s, e, value, error, changed } = r;
          const money = (v: string | null) => v === null ? '—' : formatMoneyShort(v, s.currency);
          const delta = s.previous_plan_minor && value && !error ? BigInt(value) - BigInt(s.previous_plan_minor) : null;
          return <div key={s.location_id} className="goal-line" hidden={!visible.includes(r)}>
            <div>
              <label className="goal-name">
                <input type="checkbox" checked={!!e?.selected} disabled={!e?.selected && (!changed || !value)}
                  onChange={ev => edit(s,{ selected: ev.target.checked })} />
                <strong>{s.location_name}</strong>
              </label>
              <div className="faint">{s.partner_name}</div>
              {s.reason && <strong className="goal-note">{reasons[s.reason]}</strong>}
              {s.review && <div>Оценка месяца · {money(s.estimate_minor)}</div>}
            </div>
            <div>
              <details><summary>Факт · {monthLabel(s.last_month,false)}<strong>{money(s.history[2])}</strong></summary>
                {s.history.slice(0,2).map((v,i) => <div key={i}>{monthLabel(shiftMonth(s.last_month,i-2),false)} · {money(v)}</div>)}
              </details>
              <div className="faint">План · {monthLabel(shiftMonth(month,-1),false)}</div>
              <strong>{money(s.previous_plan_minor)}</strong>
            </div>
            <div>
              <Field label={(s.current_plan_minor ? 'Утверждено ' + money(s.current_plan_minor) : 'План, ' + s.currency)}
                error={error && (e?.selected || e?.invalid || value === '0') ? 'Введите положительную сумму' : undefined}>
                {(id,desc) => <MoneyInput key={e?.reset ?? 0} id={id} currency={s.currency} preserveBlank describedBy={desc}
                  value={value} onValidityChange={ok => edit(s, ok ? { invalid:false } :
                    { invalid:true, manual:value, selected:true })}
                  onChange={amount => edit(s,{manual: amount, selected: !!amount && (amount !== s.current_plan_minor || s.review)})} />}</Field>
              {delta !== null && <div className="faint">{delta > 0 ? '+' : ''}{money(delta.toString())} к прошлому плану</div>}
              {s.proposed_minor && (s.proposed_minor !== value || e?.manual !== undefined || e?.invalid) &&
                <button type="button" className="link-btn" onClick={() => edit(s,{manual: undefined, invalid: false,
                  reset: (e?.reset ?? 0) + 1, useProposal: true, selected: s.review || s.current_plan_minor !== s.proposed_minor})}>
                  Взять расчёт · {money(s.proposed_minor)}
                </button>}
              {s.review && s.current_plan_minor === value && <div>Отметьте, чтобы оставить сумму и завершить проверку</div>}
            </div>
          </div>;
        })}
      </>}</DataState>
    </fieldset>
  </ConfirmDialog>;
}
