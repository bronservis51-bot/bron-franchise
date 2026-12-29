import { addDays, shiftMonth } from '../../platform/dates';

export type ReportMonth = {
  currency:string; month:string; last_day:string; through_day:string|null; company:string|null;
  franchise:string|null; source:string|null; revision:number; missing:number; pending:boolean;
};

export function comparison(franchise:bigint,company:bigint) {
  // The target is a lower bound. Half a minor unit must be rounded upwards.
  const goal=(3n*company+1n)/2n;
  const ratio=company>0n ? franchise*100n/company : null;
  return {franchise,company,goal,delta:franchise-goal,ratio};
}

export const lastDay=(month:string)=>addDays(shiftMonth(month,1),-1);

export function annualSeries(rows:ReportMonth[]) {
  let franchise=0n,company=0n,missing=0,pending=false;
  const series=[];
  for(const row of rows) {
    // No missing months and no silent conversion of an unknown amount to zero.
    if(row.currency!==rows[0].currency || row.month.slice(5,7)!==String(series.length+1).padStart(2,'0')
        || row.month.slice(0,4)!==rows[0].month.slice(0,4) ||
        row.company===null || !row.through_day || row.franchise===null) break;
    franchise+=BigInt(row.franchise);
    company+=BigInt(row.company);
    missing+=row.missing;
    pending ||= row.pending;
    series.push({...comparison(franchise,company),day:row.through_day,missing,pending});
    if(row.through_day!==lastDay(row.month)) break;
  }
  return series;
}

export type Point=ReturnType<typeof annualSeries>[number];
export const ratioLabel=(ratio:bigint|null)=>ratio===null?'—':'×'+ratio/100n+','+String(ratio%100n).padStart(2,'0');

export function periods(day:string) {
  const size=BigInt(lastDay(day).slice(-2));
  const elapsed=(BigInt(day.slice(5,7))-1n)*size+BigInt(day.slice(-2));
  return {size,elapsed,remaining:size*12n-elapsed};
}

export function projectYear(fact:Point,monthlyCompany:bigint,monthlyFranchise:bigint) {
  // The remaining part of the current month is proportional to calendar days.
  const {size,remaining}=periods(fact.day);
  const extend=(amount:bigint)=>(amount*remaining+size/2n)/size;
  const projected=comparison(fact.franchise+extend(monthlyFranchise),fact.company+extend(monthlyCompany));
  const gap=projected.goal-fact.franchise;
  const needed=remaining===0n?null:gap<=0n?0n:(gap*size+remaining-1n)/remaining;
  return {...projected,needed};
}
