import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ReceiptText } from 'lucide-react';
import { captureSession, command } from '../../platform/backend';
import { formatDateTime, monthLabel, plural } from '../../platform/dates';
import { formatMoneyShort } from '../../platform/money';
import { operationKey } from '../../platform/operation';
import { Button, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import './royalty-billing.css';

const modes = { automatic: 'Автоматически', manual: 'По команде', paused: 'Пауза' };
const states = {
  no_sites: 'Нет точек', not_started: 'Месяц ещё не закрыт', missing: 'Нет выручки за часть дней',
  no_balance: 'Нет долга', review: 'Нужна сверка', email: 'Проверьте email',
  pending: 'Ожидает оплаты', preparing: 'Счёт готовится', ready: 'Можно выставить',
};
type Settings = { mode: keyof typeof modes; start: string; days: number; visible: boolean };
type Bill = { state: keyof typeof states; email_ready: boolean; queued: boolean; month: string | null;
  until: string | null; amount: string | null };
type Partner = { id: string; name: string; enrolled: boolean; revision: number; settings: Settings; bill: Bill;
  history: { actor: string | null; at: string; before: Settings; after: Settings; issue: boolean }[] };
type Change = Pick<Partner, 'id' | 'revision' | 'settings'> & { issue: boolean };
type Preview = Change & Pick<Partner, 'bill' | 'name'>;
type Edit = { rows: Partner[]; patch: Partial<Settings>; issue: boolean };

function terms(s: Settings) {
  return [modes[s.mode], 'Первый месяц — ' + monthLabel(s.start), s.days + ' ' + plural(s.days, 'день', 'дня', 'дней'),
    s.visible ? 'Кнопка включена' : 'Кнопка скрыта'].join(' · ');
}

function Status({ bill, settings, preview = false, issue = false, compact = false }: {
  bill: Bill; settings: Settings; preview?: boolean; issue?: boolean; compact?: boolean;
}) {
  let label = states[bill.state];
  if (bill.state === 'ready') {
    if (!settings.visible || settings.mode === 'paused') label = 'Выдача приостановлена';
    else if (preview && (issue || settings.mode === 'automatic')) label = 'К выдаче';
    else if (!preview && bill.queued) label = 'В очереди';
    else if (settings.mode === 'manual') label = 'Ждёт команды';
  }
  return <div className="billing-state">
    <strong className={bill.state === 'review' || bill.state === 'email' ? 'danger-text' : undefined}>{label}</strong>
    {bill.month && <> · {monthLabel(bill.month)}</>}
    {bill.amount && bill.state !== 'missing' && <> · {formatMoneyShort(bill.amount, 'RUB')}</>}
    {bill.until && <> · до {formatDateTime(bill.until)}</>}
    {(!compact || !bill.email_ready) && bill.state !== 'email' && <div className={bill.email_ready ? 'faint' : 'danger-text'}>{bill.email_ready ? 'Email для чека указан' : 'Нужен корректный email в контактах'}</div>}
  </div>;
}

function Editor({ edit, setEdit }: { edit: Edit; setEdit: (value: Edit) => void }) {
  const { rows, patch } = edit;
  const group = rows.length > 1;
  function set<K extends keyof Settings>(key: K, value?: Settings[K]) {
    const next = { ...patch };
    if (value === undefined) delete next[key]; else next[key] = value;
    setEdit({ ...edit, patch: next });
  }
  return <>
    <strong>{group ? 'Выбрано франчайзи · ' + rows.length : rows[0].name}</strong>
    <Field label="Выдача новых счетов">{id => <Select id={id} value={patch.mode ?? ''}
      onChange={e => set('mode', e.target.value ? e.target.value as Settings['mode'] : undefined)}>
      {group && <option value="">Без изменений</option>}
      {Object.entries(modes).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </Select>}</Field>
    <Field label="Первый расчётный месяц" hint={group ? 'Пустое поле сохраняет месяц каждого партнёра.' : undefined}>
      {id => <Input id={id} type="month" min="2000-01" value={patch.start?.slice(0,7) ?? ''}
        onChange={e => set('start', e.target.value ? e.target.value + '-01' : group ? undefined : '')} />}</Field>
    <Field label="Срок нового счёта в сутках" hint="От 1 до 30">{id =>
      <Input id={id} inputMode="numeric" placeholder={group ? 'Без изменений' : '30'} value={patch.days || ''}
        onChange={e => {
          if (/^\d{0,2}$/.test(e.target.value)) set('days',group && !e.target.value ? undefined : Number(e.target.value));
        }}/>}</Field>
    <Field label="Кнопка оплаты у франчайзи">{id => <Select id={id} value={String(patch.visible ?? '')}
      onChange={e => set('visible', e.target.value ? e.target.value === 'true' : undefined)}>
      {group && <option value="">Без изменений</option>}
      <option value="true">Показывать</option><option value="false">Скрыть</option>
    </Select>}</Field>
    <p className="muted">Если скрыть кнопку, выдача новых счетов остановится. Открытые ссылки продолжат действовать, а поступившие оплаты будут учтены.</p>
    {rows.some(r => !r.enrolled) && <p>Для подключения выберите автоматическую выдачу или выдачу по команде.</p>}
    {rows.some(r => r.bill.queued) && <p>Изменение условий снимет ещё не обработанную ручную команду.</p>}
  </>;
}

function BillingDialog({ partner, close }: { partner?: string; close: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [selecting, setSelecting] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const query = useQuery({ queryKey: ['royalty', 'billing'], queryFn: () => command<Partner[]>('royalty_billing'),
    enabled: !edit, refetchInterval: 60_000 });
  const check = useMutation({ mutationFn: (changes: Change[]) =>
    command<Preview[]>('royalty_billing_change', { changes, operation: null }) });
  const preview = check.data;
  const save = useMutation({
    mutationFn: async (changes: Preview[]) => {
      const session = await captureSession();
      const key = await operationKey(session.user.id, 'royalty_billing_change', changes);
      await command('royalty_billing_change', { changes, operation: key.id }, { accessToken: session.access_token });
      key.complete();
    },
    onSuccess: () => {
      toast(edit?.issue ? 'Счёт поставлен в очередь' : 'Настройки счетов сохранены');
      void qc.invalidateQueries({ queryKey: ['royalty'] });
      close();
    },
  });
  const start = (rows: Partner[], patch: Partial<Settings> = rows.length === 1 ? rows[0].settings : {}, issue = false) => {
    check.reset();
    setEdit({ rows, patch, issue });
    if (issue) {
      const { id, revision, settings } = rows[0];
      check.mutate([{ id, revision, settings, issue }]);
    }
  };
  const changes = edit?.rows.map(({ id, revision, settings }) => ({
    id, revision, issue: edit.issue, settings: { ...settings, ...edit.patch },
  })) ?? [];
  const invalid = changes.some(({ settings: s }, i) => !s.start || !Number.isInteger(s.days) || s.days < 1 || s.days > 30 ||
    (!edit?.rows[i].enrolled && s.mode === 'paused'));
  const changed = edit?.issue || changes.some(({ settings }, i) => {
    const current = edit!.rows[i].settings;
    return current.mode !== settings.mode || current.days !== settings.days ||
      current.visible !== settings.visible || current.start !== settings.start;
  });
  const back = () => {
    check.reset();
    save.reset();
    if (!preview || edit?.issue) setEdit(null);
  };
  const title = preview ? 'Проверьте изменения' : edit ? 'Выставление счетов' : 'Счета ЮKassa';
  return <ConfirmDialog key={preview ? 'preview' : edit ? 'edit' : 'list'} open className="billing-dialog"
    title={title} onClose={close} onBack={edit ? back : undefined} busy={check.isPending || save.isPending}
    cancelLabel={edit ? 'Отмена' : 'Закрыть'} error={check.error ?? save.error}
    disabled={invalid || !changed} confirmLabel={edit ? preview ? edit.issue ? 'Выставить' : 'Сохранить' : 'Проверить' : undefined}
    onConfirm={edit ? () => preview ? save.mutate(preview) : check.mutate(changes) : undefined}>
    <div className="billing-body">
      {preview ? <>
        <p>Проверьте получателей и суммы. Служба ещё раз проверит долг перед выдачей. Действующие счета сохранят свой срок.</p>
        {preview.map(r => <div key={r.id} className="billing-row">
          <strong>{r.name}</strong><div>{terms(r.settings)}</div>
          <Status {...r} preview />
        </div>)}
      </> : edit ? edit.issue ? <strong>{edit.rows[0].name}</strong> : <Editor edit={edit} setEdit={setEdit}/> :
      <DataState query={query}>{data => {
        const rows = data.filter(r => !partner || r.id === partner);
        const chosen = rows.filter(r => selected.includes(r.id));
        const active = rows.filter(r => r.enrolled);
        if (!rows.length) return <p>Настройки доступны для действующих рублёвых франчайзи.</p>;
        const term = search.trim().toLocaleLowerCase('ru');
        const visible = rows.filter(r => selecting || !term || r.name.toLocaleLowerCase('ru').includes(term));
        return <>
          {!partner && (selecting ? <div className="row">
            <Button size="sm" onClick={() => { setSelecting(false); setSelected([]); }}>Отмена</Button>
            <Button size="sm" onClick={() => setSelected(selected.length ? [] : active.map(r => r.id))}>
              {selected.length ? 'Снять выбор' : 'Выбрать подключённых'}</Button>
            <Button size="sm" variant="primary" disabled={!chosen.length} onClick={() => start(chosen)}>
              Изменить {chosen.length || ''}</Button>
          </div> : <>
            <div className="row between">
              <strong>Подключено {active.length} из {rows.length}</strong>
              <Button size="sm" onClick={() => setSelecting(true)}>Выбрать</Button>
            </div>
            {rows.length > 4 && <Input type="search" aria-label="Поиск франчайзи" placeholder="Поиск франчайзи"
              value={search} onChange={event => setSearch(event.target.value)} />}
            {!visible.length && <p role="status">Франчайзи не найдены.</p>}
          </>)}
          {visible.map(r => {
            const available = r.enrolled || r.bill.state !== 'no_sites';
            const mode = !r.enrolled ? 'Не подключён' : !r.settings.visible ? 'Кнопка скрыта' : modes[r.settings.mode];
            const heading = <span className="billing-heading">
              <strong>{r.name}</strong><span className="billing-mode">{mode}</span>
            </span>;
            return <div className="billing-row" key={r.id}>
              {selecting ? <label className="billing-name">
                <input type="checkbox" disabled={!available} checked={selected.includes(r.id)}
                  onChange={e => setSelected(e.target.checked ? [...selected,r.id] : selected.filter(id => id !== r.id))}/>
                {heading}
              </label> : <details className="billing-details" open={partner ? true : undefined}>
                <summary>
                  {heading}
                  <ChevronDown size={18} aria-hidden />
                  {(r.enrolled || ['pending', 'preparing', 'review', 'no_sites'].includes(r.bill.state)) &&
                    <Status {...r} compact />}
                </summary>
                {r.enrolled && <div className="billing-terms">
                  <span>Первый месяц · {monthLabel(r.settings.start)} · Срок счёта {r.settings.days} {plural(r.settings.days, 'день', 'дня', 'дней')}</span>
                  <span>{r.settings.visible ? 'Кнопка оплаты включена' : modes[r.settings.mode]}
                    {r.bill.email_ready && ' · Email для чека указан'}</span>
                </div>}
                {available && <Button size="sm" onClick={() => start([r])}>{r.enrolled ? 'Настроить' : 'Подключить'}</Button>}
                {!!r.history.length && <details className="billing-history"><summary>История изменений</summary>
                {r.history.map((h,i) => <div key={i} className="billing-row">
                  <div>{formatDateTime(h.at)} · {h.actor ?? 'Менеджер сети'}</div>
                  {h.issue ? 'Команда на выдачу счёта' : <>
                    <div className="faint">Было · {terms(h.before)}</div><div>Стало · {terms(h.after)}</div>
                    <Button size="sm" onClick={() => start([r],h.before)}>Вернуть прежние условия</Button>
                  </>}
                </div>)}</details>}
              </details>}
              {!selecting && r.enrolled && r.settings.mode === 'manual' && r.settings.visible &&
                r.bill.state === 'ready' && !r.bill.queued &&
                <Button size="sm" variant="primary" onClick={() => start([r],r.settings,true)}>Выставить счёт</Button>}
            </div>;
          })}
        </>;
      }}</DataState>}
    </div>
  </ConfirmDialog>;
}

export function RoyaltyBilling({ partner }: { partner?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}><ReceiptText size={16} aria-hidden />Счета ЮKassa</Button>
    {open && <BillingDialog partner={partner} close={() => setOpen(false)} />}
  </>;
}
