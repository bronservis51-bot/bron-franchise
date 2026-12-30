import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, formatDate, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, ErrorState } from '../../ui';
import { productChecked, type useCatalogProgress } from './OpeningProducts';
import { OpeningIsland } from './OpeningIsland';
import { PlanDate } from './OpeningPlan';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';
import type { Step } from './openingOutline';
import type { OpeningPages } from './useOpeningPages';

type Catalog = ReturnType<typeof useCatalogProgress>;
type Section = 'steps' | 'calendar';
export type Stage = {step:Step; total:number; count:number; known:boolean; done:boolean; date?:string};

export function openingStages(path: Step[], project: Launch | Opening | null | undefined, catalog:Catalog):Stage[] {
  const completed = new Set(project?.completed_task_ids);
  return path.map(step=>{
    const {id,tasks} = step;
    const items = id==='purchase' ? catalog.purchase : id==='island' ? catalog.contractors : null;
    const known = !items || catalog.loaded;
    const total = tasks.length + (items?.total ?? 0);
    const count = tasks.filter(task=>completed.has(task.id)).length + (items?.ready ?? 0);
    const done = (id==='start' && !total && !!project?.stage) ||
      (known && total>0 && count===total && (id!=='purchase'||catalog.purchase.total>0));
    return {step,total,count,known,done,date:project?.plan?.deadlines[id]};
  });
}

export function workStages(stages:Stage[]) {
  return stages.filter(row=>row.total || row.step.id==='purchase' || !row.known);
}

export function useOpeningView() {
  const [params,changeParams]=useSearchParams();
  const section:Section=params.get('preparation')==='calendar'?'calendar':'steps';
  function setSection(value:Section) {
    const next=new URLSearchParams(params);
    if(value==='steps') next.delete('preparation');
    else next.set('preparation',value);
    changeParams(next,{replace:true,preventScrollReset:true});
  }
  return {section,setSection};
}

type Props = {
  project:Launch|Opening; partner:string; pages:OpeningPages; stages:Stage[];
  view:ReturnType<typeof useOpeningView>; catalog:Catalog; allDone:boolean;
};

export function StageDeadline({row}:{row:Stage}) {
  const {t,locale}=useLocale();
  const {date,done,known}=row;
  const today=new Date().toLocaleDateString('sv-SE');
  if (!date) return <small className="stage-deadline">{t('Без срока','Tarih yok')}</small>;
  const status=done || !known ? 'normal' : date<today ? 'late' : date===today ? 'today' : 'normal';
  const label=status==='late' ? t('Просрочено · ','Süresi geçti · ') :
    status==='today' ? t('Сегодня · ','Bugün · ') : t('До ','Son tarih ');
  return <small className="stage-deadline" data-status={status}>{label}<time dateTime={date}>{formatDate(date,locale)}</time></small>;
}

function OpeningCalendar({stages,project,partner,pages}:Props) {
  const {t,locale}=useLocale();
  const rows=stages.filter(r=>r.step.id!=='finish');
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
    {rows.map(row=>{
      const {step,date,done}=row;
      return <div key={step.id} className="opening-schedule">
        <Link {...pages.stepLink(step.id)}>{done?'✓ ':''}{step.title}</Link>
        <span className="opening-week" aria-hidden>{days.map(day=><span key={day} data-range={!!date&&day>=today&&day<=date} data-end={day===date}/>)}</span>
        <div className="opening-line"><StageDeadline row={row}/>
          <PlanDate partner={partner} project={project} field={step.id} title={step.title}/>
        </div>
      </div>;
    })}
  </Card>;
}

export function OpeningBoard(props:Props) {
  const {stages,allDone,view,catalog}=props;
  const {t}=useLocale();
  if (view.section==='calendar') return <OpeningCalendar {...props}/>;
  const target=props.project.plan?.agreed ?? props.project.plan?.proposed;
  const days=target ? (Date.parse(target)-Date.parse(new Date().toLocaleDateString('sv-SE')))/86400000 : null;
  const work=workStages(stages);
  const finished=(id:string)=>stages.find(row=>row.step.id===id)?.done ?? false;
  const chair=catalog.data?.items.find(item=>item.name==='Кресло для работы');
  const known=work.every(row=>row.known);
  const Heading='id' in props.project ? 'strong' : 'h1';
  return <>
    <Card className="opening-scene">
      <OpeningIsland site={finished('location')} built={finished('island')}
        chair={chair ? productChecked(chair) : finished('purchase')} staff={finished('team')} ready={allDone}/>
      <div className="opening-progress"><div className="opening-line"><Heading>{allDone?t('Островок собран!','Stand hazır!'):t('План открытия','Açılış planı')}</Heading>
        {known&&work.length>0&&<span>{t('Этапы','Aşamalar')} · {work.filter(row=>row.done).length} / {work.length}</span>}
      </div>
      <div className="opening-segments">{work.map(row=><span key={row.step.id} data-done={row.done}/>)}</div>
      {days!==null && days>=0 && <small>{days===0?t('Открытие по плану сегодня','Planlanan açılış bugün'):t('До открытия по плану · '+days+' дн.','Planlanan açılışa '+days+' gün')}</small>}
      </div>
    </Card>
    {!known && catalog.error && <ErrorState compact error={catalog.error} onRetry={()=>void catalog.retry()}/>}
  </>;
}
