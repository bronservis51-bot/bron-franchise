import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LaunchPath } from '../../src/modules/revenue/LaunchChecklist';
import { OpeningTabs } from '../../src/modules/revenue/OpeningTabs';
import { initialSteps, visibleSteps, type Step } from '../../src/modules/revenue/openingOutline';
import type { Opening } from '../../src/modules/revenue/openings';

vi.mock('../../src/platform/session', () => ({
  useSession: () => ({ can: (scope: string) => ['kb.read', 'procurement.order'].includes(scope) }),
}));

const request: Opening = { id: 'one', city: 'Город', place: 'ТЦ «Парк»', note: '', stage: null, revision: 0, completed_task_ids: [] };

function path(item?: Opening, step?:string, states?:string[],steps:Step[]|null=null,view='steps') {
  const client = new QueryClient();
  client.setQueryData(['opening-outline','qa',item?.id ?? null,null],{revision:'0',steps});
  client.setQueryData(['kb', 'sections'], [{ id: 'supplies', slug: 'zakupki' }]);
  if (states) client.setQueryData(['opening-products','qa','one',0],{
    categories:[],contractors:[],items:states.map((state,n)=>({id:String(n),state,links:[],name:'Товар',unit:null,category_id:null,sort_order:n})),
  });
  const search = step ? '/?opening='+(item?.id ?? 'legacy&cycle=0')+'&step='+step : '/';
  return renderToStaticMarkup(<MemoryRouter initialEntries={[search+(step?'&':'?')+'preparation='+view]}><QueryClientProvider client={client}>
    <LaunchPath partner="qa" request={item} firstPoint={!item} />
  </QueryClientProvider></MemoryRouter>);
}

describe('Путь до открытия', () => {
  it('2.6.6 — на старой ссылке открывается весь план с переходами к этапам и календарём',()=>{
    const html=path(request,undefined,[],null,'island');
    expect(html).toContain('opening-island');
    expect(html).not.toContain('Отложить этап');
    expect(html).toContain('Весь план');
    expect(html).toContain('Календарь');
    expect(html).not.toMatch(/type="checkbox"|Проверьте, поместится ли островок/);
    expect(html).toContain('opening-step-location');
    const calendar=path(request,undefined,[],null,'calendar');
    expect(calendar).toContain('opening-week');
    expect(calendar.match(/Указать срок/g)).toHaveLength(5);
    expect(calendar).not.toContain('Отложить этап');
  });
  it('2.6.1 и 6.6 — общий счётчик учитывает отдельные задачи и товары, пустая закупка не завершает подготовку',()=>{
    const tasks=initialSteps.flatMap(step=>step.tasks.map(task=>task.id));
    const project={...request,completed_task_ids:tasks.slice(0,1)};
    const html=path(project,undefined,['ordered','ready','needed']);
    expect(html).toContain(`Выполнено 3 из ${tasks.length+3}`);
    const empty=path({...request,completed_task_ids:tasks},undefined,[]);
    expect(empty).toContain('Список закупки пока пуст');
    expect(empty).not.toContain('Островок собран!');
  });
  it('2.6.6 — срок задаёт приоритет только видимым незавершённым этапам',()=>{
    const plan={revision:1,fee_paid:false,proposed:null,agreed:null,deadlines:{team:'2027-01-03',location:'2027-01-08'}};
    const custom:Step={...initialSteps[1],id:'extra',title:'Печать',tasks:[
      {id:'hidden',title:'Скрытый пункт',hidden:true},{id:'print',title:'Проверить тираж'}]};
    const steps=[custom,...initialSteps];
    const focus=(done:string[])=>path({...request,plan,completed_task_ids:done},undefined,[],steps,'island')
      .match(/<li data-current="true"[^>]*><a [^>]*id="opening-step-([^"]+)"/)?.[1];
    expect(focus([])).toBe('team');
    const team=['launch_learning','team_ready'];
    expect(focus(team)).toBe('location');
    expect(focus([...team,...initialSteps[1].tasks.map(t=>t.id)])).toBe('extra');
    const extra=path(request,'extra',[],steps);
    expect(extra).toContain('Проверить тираж');
    expect(extra).not.toContain('Скрытый пункт');
  });
  it('2.6.1 — сроки в плане, разделах и календаре, завершённые этапы не просрочены',()=>{
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2027,0,2,12));
      const plan={revision:1,fee_paid:false,proposed:null,agreed:null,
        deadlines:{start:'2027-01-01',location:'2027-01-02',purchase:'2027-01-08'}};
      const project={...request,plan};
      for(const view of ['steps','calendar']){
        const html=path(project,undefined,[],null,view);
        expect(html).toMatch(/Просрочено · .*01.01.2027/);
        expect(html).toMatch(/Сегодня · .*02.01.2027/);
        expect(html).toMatch(/До <time[^>]*>08.01.2027/);
        expect(html).toContain('Без срока');
      }
      expect(path(project,'start')).toContain('Изменить срок');
      expect(path(project,'start')).toContain('Просрочено');
      expect(path({...project,stage:'location_search'},'start')).not.toContain('Просрочено');
      expect(path(project,'finish')).not.toContain('Указать срок');
      expect(path({...project,completed_task_ids:initialSteps[1].tasks.map(t=>t.id)},'location')).not.toContain('Сегодня');
    } finally {vi.useRealTimers();}
  });
  it('2.6.5 — короткое название закупки в плане и разделе, включая старые версии и ручные названия',()=>{
    const old='Закупка материалов и инструментов';
    const steps=initialSteps.map(s=>s.id==='purchase'?{...s,title:old}:s);
    for(const source of [null,steps]){
      expect(path(request,undefined,[],source)).toContain('>Закупка<');
      expect(path(request,'purchase',[],source)).toContain('<h1>Закупка</h1>');
      expect(path(request,undefined,[],source,'calendar')).not.toContain(old);
    }
    const custom=[{...initialSteps[3],title:'Инвентарь'}];
    expect(path(request,'purchase',[],custom)).toContain('<h1>Инвентарь</h1>');
  });
  it('показывает только название на цветной вкладке, сохраняя статус для экранного диктора', () => {
    const html = renderToStaticMarkup(<OpeningTabs partner="qa" points={[]} requests={[request]} selected="one"
      onSelect={() => {}} onPick={() => {}} />);
    expect(html).toContain('opening-chip');
    expect(html).toContain('ТЦ «Парк» · в подготовке');
    expect(html).toContain('>ТЦ «Парк»</button>');
  });
  it('2.6.1 — каждый этап ведёт в отдельный раздел до назначения этапа менеджером', () => {
    const html = path(request);
    expect(html.match(/class="launch-step"/g)).toHaveLength(6);
    expect(html).not.toMatch(/условия монтажа|aria-expanded|launch-detail|type="checkbox"/);
    for (const step of ['start','location','island','purchase','team','finish']) {
      expect(html).toContain('step='+step);
      const detail = path(request,step);
      expect(detail).toContain('launch-detail');
      expect(detail).toContain('К этапам');
      expect(detail).not.toMatch(/Материалы по этапу|Изучите материалы/);
      expect(detail).not.toContain('launch-path');
    }
    expect(html).toContain('Заявка на точку');
    expect(html).toContain('Открытие точки');
    const purchase = path(request,'purchase');
    expect(purchase).not.toContain('href="/kb/s/supplies"');
    expect(purchase).toContain('href="/order"');
    expect(purchase).not.toMatch(/Сверьте список|Проверьте комплектность|type="checkbox"|<fieldset/);
    expect(purchase).toContain('Указать срок');
    expect(purchase).not.toContain('условия монтажа');
    expect(path(request,'location')).toContain('условия монтажа');
    expect(path(undefined,'location')).toContain('disabled=""');
    expect(path(request,'unknown')).toContain('launch-path');
    expect(html).toContain('Предложить дату');
    expect(path()).toContain('Договор');
  });
  it('показывает все параллельные работы и сохраняет отметки при смене этапа', () => {
    const item: Opening = { ...request, stage:'opening_preparation', completed_task_ids:['island_brief'] };
    const html = path(item,undefined,[]);
    expect(html).toContain('1 из 3');
    expect(html).toContain('Выбор места');
    expect(path(item,'island').match(/checked=""/g)).toHaveLength(1);
    expect(path(item,'team')).not.toContain('checked=""');
    expect(['location','island','purchase','team'].map(step =>
      path(item,step).match(/type="checkbox"/g)?.length ?? 0)).toEqual([3,3,0,1]);
  });
  it('6.6 — считает наличие по товарам этой заявки и игнорирует прежние общие отметки', () => {
    const item:Opening = {...request,completed_task_ids:[
      'location_requirements','location_options','location_review','island_brief','island_design',
      'island_installed','launch_learning','team_ready',
    ]};
    const legacy = {...item,completed_task_ids:[...item.completed_task_ids,'purchase_list','kit_received']} as Opening;
    const partial = path(legacy,undefined,['ready','ordered','needed']);
    expect(partial).toContain('2 из 3');
    expect(path(item,undefined,['ordered'])).toContain('Подготовка отмечена');
    expect(partial).not.toContain('Подготовка отмечена');
    expect(path(item,undefined,['ready'])).toContain('Подготовка отмечена');
    expect(path(item,undefined,[])).not.toContain('Подготовка отмечена');
    expect(path({...item,id:'two'},undefined,['ready'])).not.toContain('Подготовка отмечена');
    const preview = visibleSteps({revision:'0',steps:null},false,true,ru=>ru);
    expect(JSON.stringify(preview)).not.toMatch(/Сверьте список|Проверьте комплектность/);
    expect(preview.flatMap(step=>step.tasks)).toHaveLength(7);
  });
  it('2.6.6 — прежнее задание об изучении не влияет на готовность, переименованная задача остаётся',()=>{
    const team=initialSteps[4];
    const legacy={id:'launch_learning',title:'Изучите материалы по открытию'};
    const render=(title:string)=>path({...request,completed_task_ids:['team_ready']},'team',[],[
      {...team,tasks:[...team.tasks,{...legacy,title}]}]);
    expect(render(legacy.title)).not.toContain(legacy.title);
    expect(render(legacy.title)).toContain('checked=""');
    expect(render('Проверить график')).toContain('Проверить график');
  });
  it('2.6.5 — custom order, material, independent tasks, hidden stage and stale deep links',()=>{
    const extra = {id:'extra',tasks:[{id:'one',title:'Принять заказ'},{id:'two',title:'Уточнить адрес',hidden:true}],
      title:'Подготовка заказа',links:['https://example.invalid/order'],slug:'',text:'Заранее согласуйте доставку'};
    const steps = [initialSteps[0],extra,{...initialSteps[3],hidden:true},initialSteps[2],initialSteps[5]];
    const render = (step?:string)=>path({...request,completed_task_ids:['one']},step,['needed'],steps);
    expect(render()).toMatch(/Подготовка заказа.*Проект и монтаж/);
    expect(render()).not.toContain('Закупка');
    expect(render('extra')).toMatch(/Заранее согласуйте доставку.*example.invalid.*checked="".*Принять заказ/);
    expect(render('extra')).not.toMatch(/Уточнить адрес|Материалы по этапу/);
    expect(render('purchase&category=tools')).toContain('launch-path');
  });
});
