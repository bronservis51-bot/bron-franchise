import { useMutation, useQueryClient } from '@tanstack/react-query';
import { command, toAppError } from '../../platform/backend';
import { ConfirmDialog } from '../../ui';
import { useToast } from '../../ui/toast';
import { initialSteps, outlineKey, type Outline, type Scope, type Step, type Content } from './openingOutline';

export type Variant = 'first'|'additional'|'repeat';

// Compare fields explicitly: JSONB and the original bundled template have different key orders.
const fields = (c?:Content)=>c && [c.title,c.text,c.slug];
const signature = (s:Step)=>JSON.stringify([fields(s),fields(s.additional),fields(s.repeat),
  !!s.hidden,s.links,s.tasks.map(task=>[task.id,task.title,!!task.hidden])]);

export function compareOutlines(current:Outline,shared:Outline,completed:readonly string[],variant:Variant) {
  const before = current.steps ?? initialSteps;
  const after = shared.steps ?? initialSteps;
  const title = (s:Step)=>s.id==='start' && variant!=='first' ? s[variant]?.title ?? s.title : s.title;
  const from = new Map(before.map(s=>[s.id,s]));
  const to = new Map(after.map(s=>[s.id,s]));
  const changed:string[]=[];
  for (const step of after) {
    const old = from.get(step.id);
    if (!old || old.hidden && !step.hidden) changed.push((step.hidden ? 'Новый скрытый этап' : 'Добавится')+' · '+title(step));
    else if (!old.hidden && step.hidden) changed.push('Скроется · '+title(old));
    else if (signature(old)!==signature(step)) changed.push(title(old)===title(step)
      ? 'Изменится · '+title(step) : title(old)+' → '+title(step));
  }
  for (const step of before) if (!to.has(step.id)) changed.push('Уйдёт из плана · '+title(step));
  const order = (steps:Step[],other:Map<string,Step>)=>steps.filter(s=>other.has(s.id)).map(s=>s.id).join(',');
  if (order(before,to)!==order(after,from)) changed.push('Изменится порядок этапов');

  const visible = (steps:Step[])=>steps.filter(s=>!s.hidden).flatMap(s=>s.tasks.filter(task=>!task.hidden));
  const previous = visible(before);
  const next = visible(after);
  const done = new Set(completed);
  const wasVisible = new Set(previous.map(task=>task.id));
  const willShow = new Set(next.map(task=>task.id));
  return {
    changed,
    checked:next.filter(task=>done.has(task.id)),
    added:next.filter(task=>!done.has(task.id) && !wasVisible.has(task.id)),
    removed:previous.filter(task=>!willShow.has(task.id)),
  };
}

type Props = {
  scope:Scope; point:string; variant:Variant; completed:readonly string[];
  current:Outline; shared:Outline; cancel:()=>void; close:()=>void;
};

export function OutlineUpdate({scope,point,variant,completed,current,shared,cancel,close}:Props) {
  const toast = useToast();
  const client = useQueryClient();
  const {changed,checked,added,removed} = compareOutlines(current,shared,completed,variant);
  const done = new Set(completed);
  const apply = useMutation({
    networkMode:'always',
    mutationFn:()=>command('opening_outline_apply',{...scope,revision:current.revision,shared_revision:shared.revision}),
    onSuccess:()=>{
      toast('План точки обновлён. Отметки сохранены.');
      close();
    },
    onSettled:()=>client.invalidateQueries({queryKey:outlineKey(scope)}),
  });
  const conflict = apply.error && toAppError(apply.error).code==='version-conflict';
  return <ConfirmDialog open className="outline-dialog" title={changed.length ? 'Обновить план точки?' : 'План уже актуален'}
    cancelLabel={changed.length ? 'Назад' : 'К плану'} onClose={cancel}
    confirmLabel={changed.length && !conflict ? 'Обновить план' : undefined}
    onConfirm={()=>apply.mutate()} busy={apply.isPending} error={apply.error}>
    <div className="outline-update">
      <strong>{point}</strong>
      {!changed.length ? <p>План этой точки совпадает с общим.</p> : <>
        <p>Общий план заменит индивидуальные правки этой точки. Следующие изменения общего плана сюда автоматически не попадут.</p>
        <ul>{changed.map((label,i)=><li key={i}>{label}</li>)}</ul>
        <div className="outline-note">
          Отметки по товарам и подрядчикам, сроки этапов и дата открытия сохранятся.
        </div>
        {!!checked.length && <details>
          <summary>Выполненные задачи · {checked.length}</summary>
          <ul>{checked.map(task=><li key={task.id}>{task.title}</li>)}</ul>
        </details>}
        {!!added.length && <details>
          <summary>Новые задачи · {added.length}</summary>
          <ul>{added.map(task=><li key={task.id}>{task.title}</li>)}</ul>
        </details>}
        {!!removed.length && <details open>
          <summary>Исчезнут из плана · {removed.length}</summary>
          <ul>{removed.map(task=><li key={task.id}>{task.title}{done.has(task.id) && <strong> · выполнено</strong>}</li>)}</ul>
          <p>Отметки сохранятся, но эти задачи перестанут учитываться в прогрессе.</p>
        </details>}
      </>}
    </div>
  </ConfirmDialog>;
}
