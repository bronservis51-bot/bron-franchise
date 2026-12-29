import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Clock, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, formatDate, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, Checkbox, ErrorState } from '../../ui';
import { groupProducts } from './OpeningCategories';
import { ProductRow, type Product, type useCatalogProgress } from './OpeningProducts';
import { OpeningIsland } from './OpeningIsland';
import { PlanDate } from './OpeningPlan';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';
import type { Step, Task } from './openingOutline';
import type { OpeningPages } from './useOpeningPages';

type Catalog = ReturnType<typeof useCatalogProgress>;
type Section = 'island' | 'steps' | 'calendar';
type Entry = {key:string; done:boolean; group?:string} & ({task:Task} | {product:Product});
export type Stage = {step:Step; entries:Entry[]; count:number; known:boolean; done:boolean; date?:string};

export function openingStages(path: Step[], project: Launch | Opening | null | undefined, catalog:Catalog):Stage[] {
  const completed = new Set(project?.completed_task_ids);
  return path.map(step=>{
    const entries:Entry[] = step.tasks.map(task=>({key:'task:'+task.id,done:completed.has(task.id),task}));
    const {id} = step;
    const known = (id!=='purchase' && id!=='island') || catalog.loaded;
    const productEntry = (product:Product,group?:string):Entry =>
      ({key:'product:'+product.id,done:product.state==='ready',group,product});
    if (catalog.data && id==='purchase') {
      for (const {category,rows} of groupProducts(catalog.data)) {
        entries.push(...rows.map(item=>productEntry(item,category?.name)));
      }
    }
    if (catalog.data && id==='island') entries.push(...catalog.data.contractors.map(item=>productEntry(item)));
    const count=entries.filter(item=>item.done).length;
    const done=known && entries.length>0 && count===entries.length && (id!=='purchase'||catalog.purchase.total>0);
    return {step,entries,count,known,done,date:project?.plan?.deadlines[id]};
  });
}

export function workStages(stages:Stage[]) {
  return stages.filter(row=>row.entries.length || row.step.id==='purchase' || !row.known);
}

export function remaining(stages:Stage[],held:string[]) {
  return stages.filter(row=>!row.done && !held.includes(row.step.id) && row.entries.some(entry=>!entry.done))
    .sort((a,b)=>(a.date ?? 'z').localeCompare(b.date ?? 'z'));
}

// Only the order of attention is personal. Never store checklist state or deadlines here.
export function useOpeningView(storageKey:string) {
  const [params,changeParams]=useSearchParams();
  const tab=params.get('preparation');
  const section:Section=tab==='steps'||tab==='calendar'?tab:'island';
  function setSection(value:Section) {
    const next=new URLSearchParams(params);
    if(value==='island') next.delete('preparation');
    else next.set('preparation',value);
    changeParams(next,{replace:true,preventScrollReset:true});
    setChosen(undefined);
  }
  const [held,setHeld]=useState<string[]>(()=>{
    if (typeof window==='undefined') return [];
    try {
      const ids=JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(ids) ? ids.filter(id=>typeof id==='string') : [];
    } catch {return [];}
  });
  const [chosen,setChosen]=useState<string>();
  function hold(ids:string[],focus?:string) {
    setHeld(ids);
    setChosen(focus);
    try {localStorage.setItem(storageKey,JSON.stringify(ids));} catch { /* current view remains usable */ }
  }
  return {section,setSection,held,hold,chosen,setChosen};
}

type Props = {
  project:Launch|Opening; partner:string; pages:OpeningPages; stages:Stage[];
  view:ReturnType<typeof useOpeningView>; catalog:Catalog; allDone:boolean;
  busy:boolean; onTask:(id:string,checked:boolean)=>void;
};

function FocusList(props:Props & {row:Stage}) {
  const {row,project,partner,onTask,busy,view,pages}=props;
  const {t,locale}=useLocale();
  const {step,entries,done,count,date,known}=row;
  const scope={partner,request:'id' in project?project.id:null,cycle:project.cycle??0};
  const pending=entries.filter(item=>!item.done);
  // Keep the visible rows stable while marking them so that the next tap cannot hit another item.
  const [keys,setKeys]=useState(()=>pending.slice(0,3).map(item=>item.key));
  const visible=keys.some(key=>entries.some(e=>e.key===key))?keys:pending.slice(0,3).map(e=>e.key);
  const shown=visible.map(key=>entries.find(entry=>entry.key===key)).filter((e):e is Entry=>!!e);
  const rest=pending.filter(e=>!visible.includes(e.key));
  const purchase=step.id==='purchase';
  return <Card className="opening-focus">
    <div className="opening-line"><h3>{step.title}</h3>
      {date && <span className="muted">{t('До','Son tarih')} {formatDate(date,locale)}</span>}
    </div>
    {known && <div role="status" className="opening-count">
      {t(`${count} из ${entries.length}`,`${count}/${entries.length}`)}
      {purchase && !step.tasks.length && t(' в наличии',' hazır')}
      <progress value={count} max={entries.length} aria-label={step.title}/>
    </div>}
    <div className="opening-buttons">
      {done ? <Button variant="primary" onClick={()=>view.setChosen(undefined)}>
        {props.allDone?t('К островку','Standa dön'):remaining(props.stages,view.held).length?t('Следующий этап','Sonraki aşama'):t('К отложенным','Ertelenenler')}
      </Button> :
        <Button className="opening-hold" onClick={()=>view.hold([...view.held,step.id])}>
          <Clock size={18} aria-hidden/>{t('Отложить этап','Aşamayı ertele')}
        </Button>}
      <Link className="btn btn-secondary" {...pages.stepLink(step.id)}>{t('Весь список','Tüm liste')}</Link>
    </div>
    {step.id==='location' && project.plan?.site_brief && <p>{project.plan.site_brief}</p>}
    {shown.map((entry,i)=><div key={entry.key} onChangeCapture={()=>view.setChosen(step.id)}>
      {entry.group && entry.group!==shown[i-1]?.group && <strong className="muted">{entry.group}</strong>}
      {'product' in entry ?
        <ProductRow compact item={entry.product} scope={scope} size={project.plan?.shift_size} preview={false}/> :
        <fieldset disabled={busy}><Checkbox label={entry.task.title} checked={entry.done}
          onChange={value=>onTask(entry.task.id,value)} /></fieldset>}
    </div>)}
    {rest.length>0 && <Button variant="ghost" onClick={()=>setKeys([...rest,...pending.filter(e=>visible.includes(e.key))].slice(0,3).map(e=>e.key))}>
      {t('Ещё в списке','Diğer maddeler')} · {rest.length} <ChevronRight size={16} aria-hidden />
    </Button>}
  </Card>;
}

function OpeningCalendar({stages,project,partner,pages}:Props) {
  const {t,locale}=useLocale();
  const rows=stages.filter(r=>!['start','finish'].includes(r.step.id));
  const target=project.plan?.agreed ?? project.plan?.proposed;
  const today=new Date().toLocaleDateString('sv-SE');
  const [start,setStart]=useState(()=>target?addDays(target,-6):today);
  const days=Array.from({length:7},(_,i)=>addDays(start,i));
  return <Card className="opening-calendar">
    <div className="opening-line">
      <Button aria-label={t('Предыдущая неделя','Önceki hafta')} onClick={()=>setStart(addDays(start,-7))}><ChevronLeft size={18}/></Button>
      <strong>{monthLabel(days[6],true,locale)}</strong>
      <Button aria-label={t('Следующая неделя','Sonraki hafta')} onClick={()=>setStart(addDays(start,7))}><ChevronRight size={18}/></Button>
    </div>
    <div className="opening-week">{days.map(day=><span key={day} data-target={day===target} data-today={day===today}>
      {new Date(day+'T12:00Z').toLocaleDateString(locale,{weekday:'short',timeZone:'UTC'})}<br/>{Number(day.slice(-2))}
    </span>)}</div>
    {rows.map(({step,date,done})=><div key={step.id} className="opening-schedule">
      <Link {...pages.stepLink(step.id)}>{done?'✓ ':''}{step.title}</Link>
      <span className="opening-week" aria-hidden>{days.map(day=><span key={day} data-range={!!date&&day>=today&&day<=date} data-end={day===date}/>)}</span>
      <div className="opening-line"><span>{date?formatDate(date,locale):t('Без срока','Tarih yok')}</span>
        <PlanDate partner={partner} project={project} field={step.id} title={step.title}/>
      </div>
    </div>)}
  </Card>;
}

export function OpeningBoard(props:Props) {
  const {stages,allDone,view,catalog}=props;
  const {t}=useLocale();
  if (view.section==='calendar') return <OpeningCalendar {...props}/>;
  const postponed=stages.filter(row=>view.held.includes(row.step.id)&&!row.done&&row.entries.length);
  const chosen=stages.find(row=>row.step.id===view.chosen && row.entries.length);
  const active=chosen ?? remaining(stages,view.held)[0];
  const target=props.project.plan?.agreed ?? props.project.plan?.proposed;
  const days=target ? (Date.parse(target)-Date.parse(new Date().toLocaleDateString('sv-SE')))/86400000 : null;
  const work=workStages(stages);
  const finished=(id:string)=>stages.find(row=>row.step.id===id)?.done ?? false;
  const chair=catalog.data?.items.find(item=>item.name==='Кресло для работы');
  const known=work.every(row=>row.known);
  return <>
    <Card className="opening-scene">
      <OpeningIsland site={finished('location')} built={finished('island')}
        chair={chair ? chair.state==='ready' : finished('purchase')} staff={finished('team')} ready={allDone}/>
      <div className="opening-progress"><div className="opening-line"><strong>{allDone?t('Островок собран!','Stand hazır!'):t('Островок','Stand')}</strong>
        {known&&work.length>0&&<span>{t('Этапы','Aşamalar')} · {work.filter(row=>row.done).length} / {work.length}</span>}
      </div>
      <div className="opening-segments">{work.map(row=><span key={row.step.id} data-done={row.done}/>)}</div>
      {days!==null && days>=0 && <small>{days===0?t('Открытие по плану сегодня','Planlanan açılış bugün'):t('До открытия по плану · '+days+' дн.','Planlanan açılışa '+days+' gün')}</small>}
      </div>
    </Card>
    {!active && postponed.length>0 && <strong>{t('Остались отложенные этапы. Сроки сохранены.','Ertelenen aşamalar kaldı. Tarihler korundu.')}</strong>}
    {!known && catalog.error && <ErrorState compact error={catalog.error} onRetry={()=>void catalog.retry()}/>}
    {active && <FocusList key={active.step.id} {...props} row={active}/>}
    {!active&&!allDone&&!postponed.length&&known&&<Button onClick={()=>view.setSection('steps')}>{t('Открыть план','Planı aç')}</Button>}
    {postponed.map(({step,count,entries})=><div className="opening-line" key={step.id}>
      <span>{t('Отложено','Ertelendi')} · {step.title} · {count}/{entries.length}</span>
      <Button onClick={()=>view.hold(view.held.filter(id=>id!==step.id),step.id)}>{t('Вернуть','Geri al')}</Button>
    </div>)}
  </>;
}
