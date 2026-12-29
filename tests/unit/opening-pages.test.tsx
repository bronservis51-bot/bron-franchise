import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LaunchPath } from '../../src/modules/revenue/LaunchChecklist';
import { OpeningProducts } from '../../src/modules/revenue/OpeningProducts';
import { useOpeningPages } from '../../src/modules/revenue/useOpeningPages';

vi.mock('../../src/platform/session', () => ({ useSession: () => ({ can: () => false }) }));

const request = { id:'one', city:'Город', place:'ТЦ', note:'', stage:null, revision:1, completed_task_ids:[] };
const launch = { stage:'location_search' as const, cycle:2, completed_task_ids:[] };
const item = { id:'box', name:'Ящик', quantity:'2', unit:'piece', category_id:'tools', sort_order:1,
  links:['https://example.invalid/shop'], description:'Размеры ящика', state:'ready' };
const catalog = {
  contractors:[],
  categories:[{id:'tools',name:'Инструменты'}, {id:'empty',name:'Пустая'}],
  items:[item,{...item,id:'cloth',name:'Салфетки',category_id:null,state:'needed'}],
};
function Index() {
  const pages = useOpeningPages(request);
  return <OpeningProducts partner="qa" project={request} pages={pages} />;
}
function render(query:string, first=false, source:unknown=catalog) {
  const client = new QueryClient();
  client.setQueryData(['opening-outline','qa',first ? null : 'one',first ? 2 : null],{revision:'0',steps:null});
  client.setQueryData(['opening-products','qa',first ? null : 'one',first ? 2 : 0],source);
  return renderToStaticMarkup(<MemoryRouter initialEntries={['/?'+query]}>
    <QueryClientProvider client={client}>
      {query ? <LaunchPath partner="qa" request={first ? undefined : request} launch={first ? launch : undefined}
        tabs={<span>Выбор точки</span>} firstPoint={first} /> : <Index />}
    </QueryClientProvider>
  </MemoryRouter>);
}

describe('Навигация в закупке', () => {
  it('показывает счётчики и ссылки только на непустые категории без списка товаров', () => {
    const html = render('');
    expect(html).toContain('В наличии · 1 из 2');
    expect(html).toContain('opening=one&amp;category=tools');
    expect(html).toContain('category=other');
    expect(html).not.toMatch(/Ящик|Салфетки|Пустая|kit-row/);
  });
  it('оставляет галочку и количество в категории, а ссылки и описание переносит в карточку', () => {
    const url = 'opening=one&step=purchase&category=tools';
    const html = render(url);
    expect(html).toContain('К категориям');
    expect(html).toContain('2 штуки');
    expect(html).toContain('checked=""');
    expect(html).toContain('step=purchase&amp;category=tools&amp;product=box');
    expect(html).not.toMatch(/Выбор точки|Салфетки|example.invalid|Размеры ящика/);
    const card = render(url+'&product=box');
    expect(card).toContain('К товарам');
    expect(card).toMatch(/example.invalid\/shop.*Размеры ящика/);
    expect(card).not.toContain('aria-expanded');
  });
  it('не открывает перенесённый товар, удалённую категорию, чужую заявку или старый цикл', () => {
    expect(render('opening=one&category=other&product=box')).toContain('Товара больше нет');
    expect(render('opening=one&category=deleted')).toContain('больше нет товаров');
    expect(render('opening=two&category=tools')).toContain('Выбор точки');
    expect(render('opening=legacy&cycle=1&category=other',true)).toContain('Выбор точки');
    expect(render('opening=legacy&cycle=2&category=other',true)).toContain('Салфетки');
  });
  it('6.6.3 — у подрядчика показаны материалы, инструкция и контакт, у сети нет подсказки про магазин', () => {
    const url = 'opening=one&step=purchase&category=tools&product=box';
    const card = (values:Record<string,unknown>)=>render(url,false,{
      ...catalog,items:[{...item,quantity:'',unit:null,fixed:true,links:[],...values}],
    });
    const network = card({supply_mode:'network'});
    expect(network).toContain('Подбирает команда франшизы');
    expect(network).not.toMatch(/магазин|Уточнить количество|Контакты подрядчика/);
    const projectUrl = 'opening=one&step=island';
    const projectCard = {...item,id:'desk',name:'Мебель',category_id:null,quantity:'',unit:null,
      supply_mode:'contractor',contractor_contacts:'Студия',links:item.links};
    const source = {...catalog,contractors:[projectCard,{...projectCard,id:'sign',name:'Реклама',state:'needed',links:[],contractor_contacts:''}]};
    const project = render(projectUrl,false,source);
    expect(project).toContain('Мебель');
    expect(project).toContain('Реклама');
    expect(project).toContain('step=island&amp;product=desk');
    expect(project).not.toMatch(/kit-counter|Ящик|Салфетки/);
    const path = render('opening=one&preparation=steps',false,source);
    expect(path).toContain('1 из 5');
    expect(path).toContain('1 из 2');
    expect(render('opening=one&step=purchase',false,source)).toContain('В наличии · 1 из 2');
    const contractor = render(projectUrl+'&product=desk',false,source);
    expect(contractor).toContain('К проекту и монтажу');
    expect(contractor).toMatch(/Материалы для подрядчика.*example.invalid.*Как заказать.*Контакты подрядчика.*Студия/);
    expect(contractor).not.toMatch(/Уточнить количество|Ссылок на магазины/);
    expect(render(projectUrl+'&product=sign',false,source)).toContain('запросить у менеджера');
    expect(render(projectUrl+'&product=box',false,source)).toContain('Карточка недоступна');
    expect(render('opening=one&step=purchase&category=tools&product=desk',false,source)).not.toContain('Студия');
    expect(render('opening=legacy&cycle=2&step=island&product=desk',true,source)).toContain('Студия');
  });
});
