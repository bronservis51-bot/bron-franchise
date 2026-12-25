import { expect, it } from 'vitest';
import { openingQuantity, positiveInteger } from '../../src/modules/revenue/openingQuantity';

it('6.6.1 — scales per employee with exact arithmetic, including Russian endings', () => {
  const pack = { unit:'pack', quantity:'2', fixed:false } as const;
  expect(openingQuantity(pack,'1','ru')).toBe('2 упаковки');
  expect(openingQuantity(pack,'3','ru')).toBe('6 упаковок');
  expect(openingQuantity({...pack,fixed:true},'3','ru')).toBe('2 упаковки');
  expect(openingQuantity({...pack,unit:'piece'},'6','ru')).toBe('12 штук');
  expect(openingQuantity({...pack,unit:'set',quantity:'1'},'21','ru')).toBe('21 комплект');
  expect(openingQuantity(pack,'100000000000000000000000000000000011','ru')).toBe('200000000000000000000000000000000022 упаковки');
  expect(openingQuantity(pack,'25','tr')).toBe('50 paket');
  expect(openingQuantity({unit:null,quantity:'По согласованию',fixed:true},'5','ru')).toBe('По согласованию');
});
it('6.6.1 — requires a positive integer without a business limit', () => {
  for (const n of ['','0','-3','1.5','2e4',' ','NaN']) expect(positiveInteger(n)).toBe(false);
  expect(positiveInteger('9'.repeat(250))).toBe(true);
});
