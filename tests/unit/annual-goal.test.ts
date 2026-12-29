import {expect,it} from 'vitest';
import {annualSeries,comparison,lastDay,periods,projectYear,ratioLabel,type ReportMonth} from '../../src/modules/manager/annualGoal';

const jan:ReportMonth={month:'2027-01-01',last_day:'2027-01-31',through_day:'2027-01-31',currency:'RUB',franchise:'15001',company:'10001',source:'manual',revision:1,missing:2,pending:false};
const feb={...jan,month:'2027-02-01',last_day:'2027-02-14',through_day:'2027-02-14',franchise:'15002',pending:true};
it('4.6 — rounds up only after summing and never shows a premature ×1.50',()=>{
  const [a,b]=annualSeries([jan,feb]);
  expect(a.delta).toBe(-1n);
  expect(ratioLabel(a.ratio)).toBe('×1,49');
  expect(b).toMatchObject({goal:30003n,delta:0n,pending:true,missing:4});
  expect(ratioLabel(b.ratio)).toBe('×1,50');
  expect(comparison(1n,0n).ratio).toBeNull();
  expect(comparison(0n,9007199254740993n).goal).toBe(13510798882111490n);
});
it('4.6.1 — stops at gaps, currency boundaries and partial periods',()=>{
  for(const row of [{...feb,company:null},{...feb,franchise:null},{...feb,currency:'TRY'},{...feb,month:'2027-03-01'}])
    expect(annualSeries([jan,row])).toHaveLength(1);
  expect(annualSeries([feb])).toHaveLength(0);
  expect(annualSeries([{...jan,through_day:'2027-01-22'},feb])).toHaveLength(1);
  expect(annualSeries([{...jan,franchise:'0',company:'0'}])).toHaveLength(1);
});
it('4.6 — monthly scenario prorates partial months and stops in December',()=>{
  const fact=annualSeries([jan,feb])[1];
  expect(lastDay('2028-02-10')).toBe('2028-02-29');
  expect(periods(fact.day)).toEqual({size:28n,elapsed:42n,remaining:294n});
  expect(projectYear(fact,100n,150n)).toMatchObject({needed:150n,delta:0n,company:21052n});
  expect(projectYear({...fact,day:'2027-12-31'},100n,150n)).toMatchObject({needed:null,delta:0n,company:20002n});
});
