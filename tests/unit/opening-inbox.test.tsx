import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { OpeningInbox, useOpeningInbox } from '../../src/modules/leads/OpeningInbox';
import { outlineKey, outlineScope } from '../../src/modules/revenue/openingOutline';

function Inbox() {
  const query = useOpeningInbox();
  return <OpeningInbox query={query} tabs={null} />;
}

function render(search='') {
  const client = new QueryClient();
  client.setQueryData(outlineKey(outlineScope(null)),{steps:null,revision:'0'});
  client.setQueryData(['opening-products',null,null,null],{items:[],contractors:[],categories:[]});
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/leads?tab=openings'+search]}>
    <QueryClientProvider client={client}><Inbox /></QueryClientProvider>
  </MemoryRouter>);
}

it('2.6.5 — в списке заявок один вход в план, без отдельных ссылок на закупку и подрядчиков',()=>{
  const html=render();
  expect(html.match(/План открытия/g)).toHaveLength(1);
  expect(html).not.toMatch(/Проект и монтаж|Список закупки|contractors=|products=/);
  expect(render('&opening=one')).not.toContain('План открытия');
});

it('6.6 и 6.6.3 — старые ссылки открывают нужный список с возвратом к этапу',()=>{
  const products=render('&products=1');
  expect(products).toContain('Добавить товар');
  expect(products).toContain('К этапу');
  const project=render('&contractors=1');
  expect(project).toContain('Подрядчики');
  expect(project).toContain('К этапу');
  expect(project).not.toContain('Добавить товар');
});
