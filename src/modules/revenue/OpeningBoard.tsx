import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, formatDate, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { Button, Card, ErrorState, Tabs } from '../../ui';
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
  const [start,setStart]=useState(()=>{
    const today=new Date().toLocaleDateString('sv-SE');
    return addDays(today,-((new Date(today+'T12:00Z').getUTCDay()+6)%7));
  });
  return {section,setSection,start,setStart};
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

function OpeningCalendar({stages,project,partner,pages,view}:Props) {
  const {t,locale}=useLocale();
  const rows=stages.filter(r=>r.step.id!=='finish')
    .sort((a,b)=>(a.date ?? 'z').localeCompare(b.date ?? 'z'));
  const target=project.plan?.agreed ?? project.plan?.proposed;
  const today=new Date().toLocaleDateString('sv-SE');
  const {start,setStart}=view;
  const days=Array.from({length:7},(_,i)=>addDays(start,i));
  const period=start.slice(0,7)===days[6].slice(0,7) ? monthLabel(start,true,locale) :
    new Intl.DateTimeFormat(locale,{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
      .formatRange(new Date(start+'T12:00Z'),new Date(days[6]+'T12:00Z')).replace(/\sг\./g,'');
  return <Card className="opening-calendar">
    <div className="opening-line">
      <Button aria-label={t('Предыдущая неделя','Önceki hafta')} onClick={()=>setStart(addDays(start,-7))}><ChevronLeft size={18}/></Button>
      <strong>{period}</strong>
      <Button aria-label={t('Следующая неделя','Sonraki hafta')} onClick={()=>setStart(addDays(start,7))}><ChevronRight size={18}/></Button>
    </div>
    <div className="opening-week">{days.map(day=><span key={day} data-target={day===target} data-today={day===today} data-deadline={rows.some(row=>row.date===day)}>
      <span>{new Date(day+'T12:00Z').toLocaleDateString(locale,{weekday:'short',timeZone:'UTC'})}</span>
      <time dateTime={day}>{Number(day.slice(-2))}</time>
    </span>)}</div>
    {rows.map(row=>{
      const {step,date,done}=row;
      return <div key={step.id} className="opening-schedule" data-week={!!date && days.includes(date)}>
        <Link {...pages.stepLink(step.id)}>{done && <Check size={17} aria-label={t('Готово','Tamamlandı')}/>}
          <span className="launch-label">{step.title}<StageDeadline row={row}/></span>
          <ChevronRight size={16} aria-hidden />
        </Link>
        <PlanDate partner={partner} project={project} field={step.id} title={step.title} compact />
      </div>;
    })}
  </Card>;
}

export function OpeningBoard(props:Props & {point?:string}) {
  const {stages,allDone,view,catalog}=props;
  const {t}=useLocale();
  const target=props.project.plan?.agreed ?? props.project.plan?.proposed;
  const days=target ? (Date.parse(target)-Date.parse(new Date().toLocaleDateString('sv-SE')))/86400000 : null;
  const work=workStages(stages);
  const finished=(id:string)=>stages.find(row=>row.step.id===id)?.done ?? false;
  const chair=catalog.data?.items.find(item=>item.name==='Кресло для работы');
  const known=work.every(row=>row.known);
  const total=work.reduce((sum,row)=>sum+row.total,0);
  const count=work.reduce((sum,row)=>sum+row.count,0);
  return <>
    <Card className="opening-scene">
      <div className="opening-progress">
        <h1>{props.point || t('План открытия','Açılış planı')}</h1>
        {known && work.length>0 && count===total && !allDone ?
          <span>{t('Список закупки пока пуст','Satın alma listesi henüz boş')}</span> :
          known && total>0 && <>
          <span>{allDone ? t('Островок собран!','Stand hazır!') : t(`Выполнено ${count} из ${total}`,`${count}/${total} tamamlandı`)}</span>
          <progress value={count} max={total} aria-label={t('Готовность к открытию','Açılış hazırlığı')}/>
        </>}
        {days!==null && days>=0 && <small>{days===0?t('Открытие по плану сегодня','Planlanan açılış bugün'):t('До открытия · '+days+' дн.','Planlanan açılışa '+days+' gün')}</small>}
      </div>
      <OpeningIsland site={finished('location')} built={finished('island')}
        chair={chair ? productChecked(chair) : finished('purchase')} staff={finished('team')} ready={allDone}/>
      <PlanDate partner={props.partner} project={props.project} />
    </Card>
    {!known && catalog.error && <ErrorState compact error={catalog.error} onRetry={()=>void catalog.retry()}/>}
    <div className="opening-nav">
      <Tabs value={view.section} onChange={view.setSection} label={t('Подготовка точки','Şube hazırlığı')} tabs={[
        {id:'steps',label:t('Весь план','Tüm plan')},
        {id:'calendar',label:t('Календарь','Takvim')},
      ]}/>
    </div>
    {view.section==='calendar' && <OpeningCalendar {...props}/>}
  </>;
}
