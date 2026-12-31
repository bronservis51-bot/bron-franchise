import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LaunchPath } from '../../src/modules/revenue/LaunchChecklist';
import { OpeningProducts, openingContact } from '../../src/modules/revenue/OpeningProducts';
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
  it('6.6.2 — один список в порядке категорий, отметки видны, ссылки и описание только в карточке', () => {
    const html = render('');
    expect(html).toMatch(/Ящик.*2 штуки.*Салфетки/);
    expect(html).toContain('opening=one&amp;step=purchase&amp;product=box');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('data-checked="false"');
    expect(html).not.toMatch(/category=|Пустая|type="checkbox"|example.invalid|Размеры ящика/);
  });
  it('6.6 — одна обратимая отметка в карточке, единый статус для ordered и ready', () => {
    const url = 'opening=one&step=purchase&product=box';
    for (const state of ['ordered','ready','needed']) {
      const card = render(url,false,{...catalog,items:[{...item,state}]});
      expect(card).toContain('К товарам');
      expect(card).toMatch(/Заказано \/ в наличии.*example.invalid\/shop.*Размеры ящика/);
      expect(card.match(/type="checkbox"/g)).toHaveLength(1);
      expect(card.includes('checked=""')).toBe(state!=='needed');
      expect(card).not.toContain('disabled=""');
    }
  });
  it('6.6 — рабочий номер открывает чат отдельно от магазина и не меняет отметку', () => {
    const url = 'opening=one&step=purchase&product=box';
    const chat = openingContact(' +1 (202) 555-0142 ');
    expect(chat).toBe('https://wa.me/12025550142');
    expect(openingContact(item.links[0])).toBe(item.links[0]);
    const view = (links:string[]) => render(url,false,{...catalog,items:[{...item,links}]});
    expect(view([chat])).toContain('Написать в WhatsApp');
    expect(view([chat])).not.toContain('Ссылок на магазины пока нет');
    const card = view([chat,...item.links]);
    expect(card).toContain('href="'+chat+'" target="_blank" rel="noopener noreferrer"');
    expect(card).toContain('example.invalid/shop');
    expect(card.match(/type="checkbox"/g)).toHaveLength(1);
    expect(view(['https://wa.me.example.invalid/12025550142'])).not.toContain('Написать в WhatsApp');
  });
  it('старые категории ведут в общую закупку, чужие проекты и старые циклы недоступны', () => {
    expect(render('opening=one&category=other&product=box')).toContain('Товара больше нет');
    expect(render('opening=one&category=tools&product=box')).toContain('Размеры ящика');
    expect(render('opening=one&category=deleted')).toContain('Салфетки');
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
    expect(network).toContain('Склад сети');
    expect(network).not.toContain('href="/order"');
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
    expect(render('opening=one&step=purchase',false,source)).toContain('Заказано / в наличии · 1 из 2');
    const contractor = render(projectUrl+'&product=desk',false,source);
    const contact = (text:string) => render(projectUrl+'&product=desk',false,{...source,
      contractors:[{...projectCard,contractor_contacts:text,links:[]}],
    });
    const direct = contact('Студия\nWhatsApp +1 (202) 555-0142');
    expect(direct).toContain('href="https://wa.me/12025550142"');
    expect(direct).not.toMatch(/запросить у менеджера|Материалы для подрядчика/);
    expect(contact('Офис +1 (202) 555-0142')).not.toContain('wa.me');
    expect(contact('WhatsApp +12x')).not.toContain('wa.me');
    expect(contractor).toContain('К проекту и монтажу');
    expect(contractor).toMatch(/Материалы для подрядчика.*example.invalid.*Как заказать.*Контакты подрядчика.*Студия/);
    expect(contractor).not.toMatch(/Уточнить количество|Ссылок на магазины/);
    expect(render(projectUrl+'&product=sign',false,source)).toContain('запросить у менеджера');
    expect(render(projectUrl+'&product=box',false,source)).toContain('Карточка недоступна');
    expect(render('opening=one&step=purchase&category=tools&product=desk',false,source)).not.toContain('Студия');
    expect(render('opening=legacy&cycle=2&step=island&product=desk',true,source)).toContain('Студия');
  });
});
