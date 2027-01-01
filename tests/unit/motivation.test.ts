import { expect,it } from 'vitest';
import { calculatePay,firstShareAboveFloor,guaranteeCoversTier,type PayPolicy } from '../../src/modules/staff/Motivation';
const p:PayPolicy={floor_minor:100000,tiers:[{from_minor:0,rate_bp:1700,bonus_minor:0},{from_minor:500000,rate_bp:1800,bonus_minor:0},{from_minor:600000,rate_bp:1900,bonus_minor:0},{from_minor:800000,rate_bp:2000,bonus_minor:0},{from_minor:1000000,rate_bp:2200,bonus_minor:20000},{from_minor:1300000,rate_bp:2300,bonus_minor:20000},{from_minor:1800000,rate_bp:2500,bonus_minor:30000}]};
it('shows the guaranteed floor or percentage plus the tier bonus at exact boundaries',()=>{
 for(const [cash,result] of [[0,100000],[499999,100000],[500000,100000],[599999,108000],[600000,114000],[799999,152000],[800000,160000],[999999,200000],[1000000,240000],[1299999,306000],[1300000,319000],[1799999,434000],[1800000,480000]])expect(calculatePay(BigInt(cash),0,0,p)).toBe(BigInt(result));
});
it('preserves individual historic rates and uses the snapshot instead of new settings',()=>{
 expect(calculatePay(1000000n,1000,50000,null)).toBe(150000n);
 expect(calculatePay(1000000n,2500,0,{mode:'legacy',rate_bp:1000,fee_minor:50000})).toBe(150000n);
});

it('3.4 labels only bands fully covered by the guarantee and keeps real percentages on additional exits',()=>{
 const plan={floor_minor:100000,tiers:[{from_minor:0,rate_bp:1400,bonus_minor:0},
  {from_minor:600000,rate_bp:1500,bonus_minor:0},{from_minor:800000,rate_bp:1700,bonus_minor:0}]};
 expect(guaranteeCoversTier(plan,0)).toBe(true);
 expect(guaranteeCoversTier(plan,1)).toBe(false);
 expect(guaranteeCoversTier({...plan,floor_minor:0},0)).toBe(false);
 for(const [cash,result] of [[0,100000],[599999,100000],[600000,100000],[700000,105000],[800000,136000]])
  expect(calculatePay(BigInt(cash),0,0,plan)).toBe(BigInt(result));
});

it('3.4 shows the first rounded share above the floor, including a change of rate', () => {
  const two={floor_minor:100000,tiers:[{from_minor:0,rate_bp:600,bonus_minor:0},
    {from_minor:3500000,rate_bp:700,bonus_minor:0}]};
  expect(firstShareAboveFloor(two)).toBe(1666675n);
  expect(calculatePay(1666674n,0,0,two)).toBe(100000n);
  expect(calculatePay(1666675n,0,0,two)).toBe(100001n);
  expect(firstShareAboveFloor({...two,tiers:[two.tiers[0],{from_minor:1200000,rate_bp:900,bonus_minor:0}]})).toBe(1200000n);
  expect(firstShareAboveFloor({...two,tiers:[{from_minor:0,rate_bp:0,bonus_minor:5000}]})).toBeNull();
});
