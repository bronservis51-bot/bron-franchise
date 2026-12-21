import { expect, it } from 'vitest';
import { groupByCurrency, rublesFirst } from '../../src/platform/money';

it('keeps RUB first in totals without mixing amounts or changing source order', () => {
  const rows = ['TRY', 'RUB', 'KZT', 'RUB'].map((currency, i) => ({ currency, amount: i + 1 }));
  const sorted = rublesFirst(rows, row => row.currency);
  expect(sorted.map(row => row.amount)).toEqual([2, 4, 1, 3]);
  expect([...groupByCurrency(rows, r => r.currency, r => r.amount)])
    .toEqual([['RUB', 6n], ['TRY', 1n], ['KZT', 3n]]);
  expect(rows[0].currency).toBe('TRY');
  expect(rublesFirst(['TRY', 'KZT'], code => code)).toEqual(['TRY', 'KZT']);
});
