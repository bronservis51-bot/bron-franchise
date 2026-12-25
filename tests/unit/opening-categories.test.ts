import { expect, it } from 'vitest';
import { groupProducts } from '../../src/modules/revenue/OpeningCategories';

it('6.6.2 — renders saved category and product order, including unassigned items last', () => {
  const categories = ['tools','supplies','empty'].map(id=>({id,name:id,revision:1}));
  const items = [
    {id:'a',category_id:'tools',sort_order:2,name:'А'},
    {id:'b',category_id:null,sort_order:1,name:'Б'},
    {id:'c',category_id:'supplies',sort_order:1,name:'В'},
    {id:'d',category_id:'tools',sort_order:1,name:'Г'},
  ];
  const groups = groupProducts({categories,items});
  expect(groups.map(g=>g.rows.map(r=>r.id))).toEqual([['d','a'],['c'],['b']]);
  expect(groupProducts({categories,items},true).map(g=>g.category?.id)).toEqual(['tools','supplies','empty',undefined]);
  expect(groupProducts({categories,items:[]})).toEqual([]);
});
