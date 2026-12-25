import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronRight, Hammer, ListOrdered, Package, Plus, RefreshCw } from 'lucide-react';
import { command } from '../../platform/backend';
import { Button, Checkbox, ConfirmDialog, DataState, Field, Input, Select, Textarea } from '../../ui';
import { useToast } from '../../ui/toast';
import { sections } from '../knowledge/api';
import { initialSteps, outlineKey, outlineScope, useOutline, type Scope, type Content, type Outline, type Step } from './openingOutline';
import { ProductCatalog, ProjectCatalog } from './OpeningProducts';
import { OutlineUpdate, type Variant } from './OutlineUpdate';
import './outline-editor.css';

const variants = {first:'Первая точка',additional:'Новая заявка',repeat:'Повторный запуск'};
type Props = {scope:Scope; completed?:readonly string[]; point?:string; variant?:Variant; initialCatalog?:'island'|'purchase'};

export function OutlineButton({scope=outlineScope(null),point,variant,initialCatalog,completed,onDismiss}:Partial<Props> & {onDismiss?:()=>void}) {
  const [open,setOpen] = useState(!!initialCatalog);
  const query = useOutline(scope,open);
  return <div>
    <Button onClick={()=>setOpen(true)}><ListOrdered size={17} aria-hidden />
      {scope.partner ? 'Изменить план точки' : 'План открытия'}
    </Button>
    {open && <DataState query={query}>{outline=><OutlineEditor scope={scope} point={point} variant={variant}
      original={outline} completed={completed} initialCatalog={initialCatalog} close={()=>{ setOpen(false); onDismiss?.(); }} />}</DataState>}
  </div>;
}

function Arrows({index,count,move,name}:{index:number;count:number;move:(delta:number)=>void;name:string}) {
  return <div className="outline-arrows">
    <Button size="sm" disabled={index<=0} aria-label={'Выше · '+name} onClick={()=>move(-1)}><ArrowUp size={17} /></Button>
    <Button size="sm" disabled={index>=count-1} aria-label={'Ниже · '+name} onClick={()=>move(1)}><ArrowDown size={17} /></Button>
  </div>;
}

function move<T>(rows:T[],index:number,delta:number) {
  const next = [...rows];
  next.splice(index+delta,0,...next.splice(index,1));
  return next;
}

function OutlineEditor({scope,point,variant,original,close,initialCatalog,completed}:Props & {original:Outline;close:()=>void}) {
  // Background refresh must not replace the draft or its expected revision.
  const [base] = useState(original);
  const source = base.steps ?? initialSteps;
  const [steps,setSteps] = useState(source);
  const [selected,select] = useState<string>(initialCatalog ?? '');
  const [catalog,showCatalog] = useState(!!initialCatalog);
  const [start,setStart] = useState<Variant>(variant ?? 'first');
  const root = useRef<HTMLFieldSetElement>(null);
  const step = steps.find(s=>s.id===selected);
  const savedTasks = new Set(source.flatMap(s=>s.tasks.map(task=>task.id)));
  const shared = !scope.partner;
  const toast = useToast();
  const client = useQueryClient();
  const kb = useQuery({queryKey:['kb','sections'],queryFn:sections,enabled:!!step});
  const save = useMutation({
    networkMode:'always',
    mutationFn:()=>command('opening_outline_save',{...scope,revision:base.revision,steps}),
    onSuccess:()=>{
      toast(shared ? 'Общий план сохранён для будущих открытий' : 'План точки сохранён');
      close();
    },
    onSettled:()=>client.invalidateQueries({queryKey:outlineKey(scope)}),
  });
  const compare = useMutation({
    networkMode:'always',
    mutationFn:()=>Promise.all([
      command<Outline>('opening_outline',scope),
      command<Outline>('opening_outline',outlineScope(null)),
    ]),
  });
  const dirty = JSON.stringify(source)!==JSON.stringify(steps);
  const titleOf = (s:Step)=>s.id==='start' && variant && variant!=='first' ? s[variant]!.title : s.title;
  const invalid = steps.find(s=>!s.title.trim() || s.tasks.some(task=>!task.title.trim()) ||
    (s.id==='start' && (!s.additional?.title.trim() || !s.repeat?.title.trim())));
  const update = (patch:Partial<Step>)=>setSteps(steps.map(s=>s===step ? {...s,...patch} : s));
  const content = step?.id==='start' && start!=='first' ? step[start] : step;
  function edit(patch:Partial<Content>) {
    if (step?.id==='start' && start!=='first') update({[start]:{...content,...patch}});
    else update(patch);
  }
  useLayoutEffect(()=>{
    const panel = root.current?.closest('.dialog-body');
    if (panel) panel.scrollTop=0;
    root.current?.focus({preventScroll:true});
  },[selected,catalog]);

  if (!shared && point && variant && completed && compare.data) {
    return <OutlineUpdate scope={scope} point={point} variant={variant} completed={completed}
      current={compare.data[0]} shared={compare.data[1]} cancel={compare.reset} close={close} />;
  }

  if (shared && catalog && (selected==='island' || selected==='purchase')) {
    return <ConfirmDialog open className="outline-dialog" title={selected==='island' ? 'Подрядчики' : 'Список закупки'}
      cancelLabel="К этапу" onClose={()=>showCatalog(false)}>
      <div className="outline-catalog">
        {selected==='island' ? <ProjectCatalog /> : <ProductCatalog />}
      </div>
    </ConfirmDialog>;
  }

  return <ConfirmDialog key={selected || 'plan'} open className="outline-dialog" title={step ? 'Этап плана' : shared ? 'Общий план открытия' : 'План точки'}
    busy={save.isPending || compare.isPending} error={save.error ?? compare.error} dirty={dirty} onClose={close}
    confirmLabel="Сохранить план" disabled={!dirty || !!invalid} onConfirm={()=>save.mutate()}
    onBack={step ? ()=>select('') : undefined}>
    <fieldset ref={root} tabIndex={-1} className="outline-body stack" disabled={save.isPending || compare.isPending}>
      <div className="outline-note">{shared ? 'Новые точки получат этот план автоматически. Для уже начатых открытий его можно применить вручную.'
        : <>Изменения только для этой точки · <strong>{point}</strong></>}</div>
      {!step || !content ? <>
        {!shared && point && variant && completed && (dirty ?
          <span className="faint">Чтобы сравнить с общим планом, сначала сохраните или отмените правки.</span> :
          <Button loading={compare.isPending} onClick={()=>compare.mutate()}>
            <RefreshCw size={17} aria-hidden />Обновить по общему плану
          </Button>)}
        <div className="outline-list">
          {steps.map((s,i)=><div className="outline-line" key={s.id}>
            <button type="button" className="outline-open" onClick={()=>select(s.id)}>
              <span>{titleOf(s) || 'Новый этап'}
                {s.hidden && <small>Скрыт</small>}
              </span><ChevronRight size={17} aria-hidden />
            </button>
            {i>0 && i<steps.length-1 && <Arrows index={i-1} count={steps.length-2} name={titleOf(s)}
              move={delta=>setSteps(move(steps,i,delta))} />}
          </div>)}
        </div>
        <Button onClick={()=>{
          const id=crypto.randomUUID();
          setSteps([...steps.slice(0,-1),{id,title:'',text:'',slug:'',tasks:[],links:[]},steps[steps.length-1]]);
          select(id);
        }}><Plus size={17} aria-hidden />Добавить этап</Button>
      </> : <>
        {shared && (step.id==='island' || step.id==='purchase') &&
          <button type="button" className="outline-open outline-resource" onClick={()=>showCatalog(true)}>
            {step.id==='island' ? <><Hammer size={18} aria-hidden /><span>Подрядчики</span></> :
              <><Package size={18} aria-hidden /><span>Список закупки</span></>}
            <ChevronRight size={17} aria-hidden />
          </button>}
        {step.id==='start' && shared && <Field label="Начало плана">{id=>
          <Select id={id} value={start} onChange={event=>setStart(event.target.value as Variant)}>
            {Object.entries(variants).map(([key,title])=><option key={key} value={key}>{title}</option>)}
          </Select>}</Field>}
        <Field label="Название этапа" required>{id=><Input id={id} maxLength={150} value={content.title}
          onChange={e=>edit({title:e.target.value})} />}</Field>
        <Field label="Описание для франчайзи">{id=><Textarea id={id} rows={3} maxLength={4000} value={content.text}
          onChange={e=>edit({text:e.target.value})} />}</Field>
        <Field label="Раздел базы знаний">{id=><Select id={id} value={content.slug} onChange={e=>edit({slug:e.target.value})}>
          <option value="">Не показывать ссылку</option>
          {content.slug && !kb.data?.some(s=>s.slug===content.slug) && <option value={content.slug}>Текущий раздел</option>}
          {kb.data?.map(s=><option key={s.id} value={s.slug}>{s.title}</option>)}
        </Select>}</Field>
        <Field label="Ссылки на материалы" hint="Публичные HTTPS-ссылки, каждая с новой строки.">{id=>
          <Textarea id={id} key={step.id} rows={2} defaultValue={step.links.join('\n')}
            onChange={e=>update({links:e.target.value.split('\n').map(s=>s.trim()).filter(Boolean)})} />}</Field>
        <strong>Задачи{step.id==='start' && shared ? ' для всех вариантов начала' : ''}</strong>
        {step.tasks.map((task,i)=>{
          const change = (patch:Partial<typeof task>)=>update({tasks:step.tasks.map(t=>t===task ? {...t,...patch} : t)});
          const exists = savedTasks.has(task.id);
          return <div key={task.id} className="outline-task stack">
            <Textarea aria-label={'Задача '+(i+1)} value={task.title} rows={2} maxLength={500}
              onChange={e=>change({title:e.target.value})} />
            <Select aria-label={'Этап задачи '+(i+1)} value={step.id} onChange={e=>{
              const target=e.target.value;
              setSteps(steps.map(s=>s===step ? {...s,tasks:s.tasks.filter(t=>t!==task)} :
                s.id===target ? {...s,tasks:[...s.tasks,task]} : s));
              select(target);
            }}>
              {steps.map(s=><option key={s.id} value={s.id}>{titleOf(s)}{s.hidden ? ' · скрыт' : ''}</option>)}
            </Select>
            <div className="outline-tools">
              {exists ? <Checkbox label="Скрыть задачу" checked={!!task.hidden} onChange={hidden=>change({hidden})} />
                : <Button size="sm" onClick={()=>update({tasks:step.tasks.filter(t=>t!==task)})}>Убрать</Button>}
              <Arrows index={i} count={step.tasks.length} name={task.title} move={delta=>update({tasks:move(step.tasks,i,delta)})} />
            </div>
          </div>;
        })}
        <Button onClick={()=>update({tasks:[...step.tasks,{id:crypto.randomUUID(),title:''}]})}>
          <Plus size={17} aria-hidden />Добавить задачу</Button>
        {step.id!=='start' && step.id!=='finish' && (source.some(s=>s.id===step.id) ?
          <Checkbox label="Скрыть этап вместе с задачами" checked={!!step.hidden} onChange={hidden=>update({hidden})} /> :
          step.tasks.some(task=>savedTasks.has(task.id)) ?
          <p>Чтобы убрать новый этап, сначала перенесите сохранённые задачи на другой этап.</p> :
          <Button onClick={()=>{setSteps(steps.filter(s=>s!==step)); select('');}}>Убрать новый этап</Button>)}
      </>}
      {invalid && <div role="alert">Заполните названия этапа и задач · {invalid.title || 'Новый этап'}</div>}
    </fieldset>
  </ConfirmDialog>;
}
