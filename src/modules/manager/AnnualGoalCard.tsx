import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChartNoAxesCombined, Calculator, Pencil } from 'lucide-react';
import { captureSession, command } from '../../platform/backend';
import { useSession } from '../../platform/session';
import { formatDate, monthLabel } from '../../platform/dates';
import { formatMoneyShort } from '../../platform/money';
import { operationKey } from '../../platform/operation';
import { Button, Card, Chips, ConfirmDialog, DataState, DateInput, Field, MoneyInput } from '../../ui';
import { annualSeries, lastDay, periods, projectYear, ratioLabel, type Point, type ReportMonth } from './annualGoal';
import './annual-goal.css';

function ReportEditor({row,close}:{row:ReportMonth;close:()=>void}) {
  const client=useQueryClient();
  const {me}=useSession();
  const [day,setDay]=useState(row.through_day??row.last_day);
  const [amount,setAmount]=useState(row.company??'');
  const [valid,setValid]=useState(true);
  const {currency,revision}=row;
  const save=useMutation({
    networkMode:'always',
    mutationFn:async()=>{
      const session=await captureSession(me!.user.id);
      const args={currency,through_day:day,amount_minor:amount,revision};
      const receipt=await operationKey(session.user.id,'revenue_company_save',args);
      await command('revenue_company_save',{...args,operation:receipt.id},{accessToken:session.access_token});
      receipt.complete();
    },
    onSettled:()=>client.invalidateQueries({queryKey:['revenue','annual']}),
    onSuccess:close,
  });
  const dirty=amount!==(row.company??'')||day!==(row.through_day??row.last_day);
  return <ConfirmDialog open title={'Выручка филиалов УК · '+monthLabel(row.month)} confirmLabel="Сохранить"
    onClose={close} onConfirm={()=>save.mutate()} dirty={dirty} busy={save.isPending} error={save.error}
    disabled={!dirty||!valid||!amount||BigInt(amount)>9223372036854775807n||day<row.month||day>row.last_day}>
    <div className="stack">
      <Field label="По какое число включительно" required>{id=>
        <DateInput id={id} min={row.month} max={row.last_day} required value={day} onChange={setDay}/>}</Field>
      <Field label={'Выручка УК с 1-го числа, '+currency} required hint="Общая сумма всех филиалов УК за этот период. При исправлении укажите новый полный итог.">{id=>
        <MoneyInput id={id} value={amount} currency={currency} requireExplicitValue onChange={setAmount} onValidityChange={setValid}/>}</Field>
      {row.company!==null && <p>Сейчас по {formatDate(row.through_day)} · {formatMoneyShort(row.company,currency)}</p>}
    </div>
  </ConfirmDialog>;
}

function Summary({point,currency}:{point:Point;currency:string}) {
  const money=(v:bigint)=>formatMoneyShort(v,currency);
  const {franchise,company,goal,delta,ratio}=point;
  const max=franchise>goal?franchise:goal;
  const difference=franchise>=company?franchise-company:company-franchise;
  const percent=company?difference*100n/company:0n;
  const bar=(label:string,value:bigint,uk=false)=><div>
    <div className="annual-row"><span>{label}</span><strong>{money(value)}</strong></div>
    <div className="annual-track"><div className={uk?'annual-uk':''} style={{width:(max?Number(value*10000n/max)/100:0)+'%'}}/></div>
  </div>;
  return <>
    <div className="annual-row">
      <div><small>С 1 января по {formatDate(point.day)}</small>
        <div className="annual-ratio">{ratioLabel(ratio)}</div>
      </div>
      {ratio!==null&&(franchise===company?<strong>На уровне УК</strong>:<strong className={franchise>company?'annual-positive':''}>{franchise>company?'Выше УК на ':'Ниже УК на '}
        {money(difference)} · {percent?String(percent):'<1'}%</strong>)}
    </div>
    {bar('Все франчайзи',franchise)}
    {bar('Все филиалы УК',company,true)}
    {company===0n?<p>При нулевой выручке УК соотношение не рассчитывается.</p>:
      <div className="annual-result" role="status">
        <div className="annual-row"><span>Цель за период</span><strong>{money(goal)}</strong></div>
        <div className="annual-row"><strong>{delta<0n?'До цели':delta>0n?'Сверх цели':'Ровно по цели'}</strong>
          <strong>{money(delta<0n?-delta:delta)}</strong></div>
      </div>}
    {(point.pending||point.missing>0)&&<small>Предварительно. {point.missing>0&&'Пропущено отчётов по точкам за день · '+point.missing+'. '}
      {point.pending&&'Есть незавершённые дни или смены.'}</small>}
  </>;
}

function Trend({series,selected,select,currency}:{currency:string;series:Point[];selected:number;select:(index:number)=>void}) {
  const max=Math.max(160,...series.map(p=>Number(p.ratio??0n)));
  const x=(i:number)=>series.length===1?50:4+92*i/(series.length-1);
  const y=(r:number)=>94-r*86/max;
  const point=series[selected],prior=series[selected-1];
  const change=prior&&point.delta-prior.delta;
  const direction=prior?.delta<=0n&&point.delta<=0n
    ? (change>0n?'Разрыв за месяц сократился на ':'Разрыв за месяц вырос на ')
    : (change>0n?'Изменение за месяц · +':'Изменение за месяц · −');
  return <div>
    <div className="annual-row"><strong>С начала года</strong><small>Пунктир · цель ×1,50</small></div>
    <div className="annual-plot" role="img" aria-label={series.map(p=>formatDate(p.day)+' '+ratioLabel(p.ratio)).join(', ')}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <line x1="0" x2="100" y1={y(100)} y2={y(100)} stroke="var(--border)" vectorEffect="non-scaling-stroke"/>
        <line x1="0" x2="100" y1={y(150)} y2={y(150)} stroke="var(--text-2)" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"/>
        {series.map((p,i)=>p.ratio!==null&&i>0&&series[i-1].ratio!==null&&
          <line key={p.day} x1={x(i-1)} x2={x(i)} y1={y(Number(series[i-1].ratio))} y2={y(Number(p.ratio))}
            stroke="var(--primary)" strokeWidth={3} vectorEffect="non-scaling-stroke"/>)}
      </svg>
      {series.map((p,i)=>p.ratio!==null&&<span key={p.day} data-picked={selected===i}
        style={{left:x(i)+'%',top:y(Number(p.ratio))+'%'}}/>)}
    </div>
    <div className="annual-months">{series.map((p,i)=><Button key={p.day} size="sm"
      aria-pressed={i===selected} variant={i===selected?'primary':'ghost'} onClick={()=>select(i)}>
      {monthLabel(p.day,false).slice(0,3)}</Button>)}</div>
    {prior&&prior.company>0n&&point.company>0n&&<small>{change===0n?'Разрыв за месяц не изменился':<>
      {direction}{formatMoneyShort(change>0n?change:-change,currency)}</>}</small>}
  </div>;
}

function Scenario({fact,currency}:{fact:Point;currency:string}) {
  const {size,elapsed,remaining}=periods(fact.day);
  const average=(total:bigint)=>(total*size+elapsed/2n)/elapsed;
  const [uk,setUK]=useState(average(fact.company));
  const [fr,setFr]=useState(average(fact.franchise));
  if(!remaining)return <p>Период завершён. Итоги доступны в сводке.</p>;
  const result=projectYear(fact,uk,fr);
  const money=(n:bigint)=>formatMoneyShort(n,currency);
  const max=[average(fact.company)*3n,average(fact.franchise)*2n,100n].reduce((a,b)=>a>b?a:b);
  const range=(label:string,amount:bigint,set:(v:bigint)=>void)=><label>
    <span className="annual-row"><span>{label}</span><strong>{money(amount)}</strong></span>
    <input type="range" min={0} max={1000} value={Number(amount*1000n/max)} aria-valuetext={money(amount)}
      onChange={e=>set((BigInt(e.target.value)*max+500n)/1000n)}/>
  </label>;
  return <>
    <strong>Сценарий до 31 декабря</strong>
    <small>Факт по {formatDate(fact.day)}. На оставшиеся дни месяца берём долю месячной суммы.</small>
    {(fact.missing>0||fact.pending)&&<small>Факт предварительный. Есть пропуски или незавершённые дни.</small>}
    {range('УК в месяц',uk,setUK)}
    {range('Франчайзи в месяц',fr,setFr)}
    <div className="annual-result" aria-live="polite">
      <div className="annual-row"><b>Итог года</b><strong>{ratioLabel(result.ratio)}</strong></div>
      <div className="annual-row"><span>Выручка франчайзи</span><b>{money(result.franchise)}</b></div>
      {result.company===0n?'Нет базы для сравнения':<>
        <div className="annual-row"><span>Годовая цель</span><b>{money(result.goal)}</b></div>
        <div className="annual-row"><span>{result.delta<0n?'Не хватит':result.delta>0n?'Сверх цели':'Цель достигнута'}</span><b>{money(result.delta<0n?-result.delta:result.delta)}</b></div>
        <div className="annual-row"><span>Нужно от франчайзи в месяц</span><strong>{money(result.needed!)}</strong></div>
      </>}
    </div>
  </>;
}

function AnnualDetails({rows,canEdit}:{rows:ReportMonth[];canEdit:boolean}) {
  const {currency}=rows[0];
  const series=annualSeries(rows);
  const recent=series.at(-1);
  const [picked,setPicked]=useState<number>();
  const [view,setView]=useState<'summary'|'trend'|'scenario'>('summary');
  const [edit,setEdit]=useState<ReportMonth>();
  const selected=Math.min(picked??series.length-1,series.length-1);
  const point=series[view==='trend'?selected:series.length-1];
  const gap=rows.find(r=>r.company===null||r.franchise===null||r.through_day!==lastDay(r.month));
  const month=rows.find(r=>r.company===null||r.through_day!==r.last_day)??rows.at(-1)!;
  return <>
    {recent&&<div className="annual-buttons">
      <Button size="sm" aria-pressed={view==='summary'} onClick={()=>setView('summary')}>Сводка</Button>
      <Button size="sm" aria-pressed={view==='trend'} onClick={()=>setView('trend')}><ChartNoAxesCombined size={16}/>Динамика</Button>
      {periods(recent.day).remaining>0n&&<Button size="sm" aria-pressed={view==='scenario'} onClick={()=>setView('scenario')}>
        <Calculator size={16}/>До конца года</Button>}
    </div>}
    {recent&&view==='scenario'&&periods(recent.day).remaining>0n?
      <Scenario fact={recent} currency={currency} key={recent.day+':'+recent.franchise+':'+recent.company}/>:
      point&&<>
        {view==='trend'&&<Trend series={series} currency={currency} selected={selected} select={setPicked}/>}
        <Summary point={point} currency={currency}/>
      </>}
    {gap&&(gap.through_day!==gap.last_day||gap.franchise===null)&&<div className="annual-gap">
      <strong>{monthLabel(gap.month)} · {gap.company===null?'нет суммы УК':gap.franchise===null?'нет отчётов франчайзи':'неполный месяц УК'}</strong>
      {gap.company===null&&gap.franchise!==null&&<div>Франчайзи по {formatDate(gap.last_day)} · {formatMoneyShort(gap.franchise,currency)}</div>}
      {gap.company!==null&&gap.franchise===null&&<div>УК по {formatDate(gap.through_day)} · {formatMoneyShort(gap.company,currency)}</div>}
      {gap!==rows.at(-1)&&<div>Чтобы продолжить сравнение, нужны данные за весь месяц.</div>}
    </div>}
    {canEdit&&<Button variant={month.company===null?'primary':'secondary'} onClick={()=>setEdit(month)}>
      <Pencil size={16}/>{month.company===null?'Внести выручку УК':'Изменить сумму УК'} · {monthLabel(month.month,false)}</Button>}
    <details className="annual-reports">
      <summary>Отчёты УК по месяцам</summary>
      {rows.map(r=><div className="annual-row" key={r.month}>
        <div><strong>{monthLabel(r.month,false)}</strong>
          <div>{r.company===null?'Не внесено':formatMoneyShort(r.company,currency)}</div>
          {r.through_day&&<small>По {formatDate(r.through_day)} · {r.source==='manual'?'Вручную':'Импорт'}</small>}
        </div>
        {canEdit&&<Button size="sm" onClick={()=>setEdit(r)}>{r.company===null?'Внести':'Исправить'}</Button>}
      </div>)}
    </details>
    {edit&&<ReportEditor row={edit} close={()=>setEdit(undefined)}/>}
  </>;
}

export function AnnualGoalCard({year}:{year:number}) {
  const {isManager,me,can,scopeRevision}=useSession();
  const [code,setCode]=useState('RUB');
  const enabled=!!me&&isManager&&can('revenue.read')&&year>=2027;
  const query=useQuery({
    queryKey:['revenue','annual',me?.user.id,scopeRevision,year],enabled,
    refetchInterval:300_000,
    queryFn:async()=>{
      const session=await captureSession(me!.user.id);
      return command<ReportMonth[]>('revenue_annual_goal',{year},{accessToken:session.access_token});
    },
  });
  if(!enabled)return null;
  return <Card className="annual-goal">
    <div className="annual-row"><h2 className="card-title">Выручка с начала {year} года</h2><strong className="annual-target">Цель ×1,50</strong></div>
    <DataState query={query} skeleton={2}>{data=>{
      const currencies=Array.from(new Set(data.map(r=>r.currency)));
      const currency=currencies.includes(code)?code:currencies[0];
      if(!currency)return <p>Нет данных о валютах</p>;
      return <>
        <Chips label="Валюта сравнения" value={currency} onChange={setCode} options={currencies.map(id=>({id,label:id}))}/>
        <AnnualDetails key={currency+year} rows={data.filter(r=>r.currency===currency)} canEdit={can('plan.manage')}/>
      </>;
    }}</DataState>
  </Card>;
}
