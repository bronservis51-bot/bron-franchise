import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { initialSteps, type Outline } from '../../src/modules/revenue/openingOutline';
import { compareOutlines, OutlineUpdate } from '../../src/modules/revenue/OutlineUpdate';

const original:Outline={steps:null,revision:'0'};
const saved=()=>({steps:structuredClone(initialSteps),revision:'1'});
function preview(shared:Outline,completed:string[]=[]) {
  return renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
    <OutlineUpdate scope={{partner:'one',request:'two',cycle:null}} point="Тестовая точка" variant="additional"
      current={original} shared={shared} completed={completed} close={()=>{}} cancel={()=>{}} />
  </QueryClientProvider>);
}

it('2.6.5 — повторное применение не предлагается для равных версий с разным порядком полей',()=>{
  const shared=saved();
  const task=shared.steps[1].tasks[0];
  shared.steps[1].tasks[0]={title:task.title,id:task.id,hidden:false};
  const html=preview(shared);
  expect(html).toContain('План уже актуален');
  expect(html).not.toContain('Обновить план');
});

it('2.6.5 — выполненная задача следует за своим ID при переименовании и переносе',()=>{
  const shared=saved();
  const [moved,hidden]=shared.steps[1].tasks.splice(0,2);
  const added={...moved,id:'new'};
  shared.steps[2].tasks.push({...moved,title:'После переноса'},added,{...hidden,hidden:true});
  shared.steps[0].additional!.title='Новое начало';
  const completed=[moved.id,hidden.id];
  const diff=compareOutlines(original,shared,completed,'additional');
  expect(diff.checked).toEqual([{...moved,title:'После переноса'}]);
  expect(diff.added).toEqual([added]);
  expect(diff.removed).toEqual([hidden]);
  const html=preview(shared,completed);
  expect(html).toContain('Заявка на точку → Новое начало');
  expect(html).toContain(' · выполнено');
  expect(html).toContain('Обновить план');
  expect(html).toContain('Тестовая точка');
});

it('2.6.5 — скрытие этапа меняет видимый прогресс, возврат восстанавливает отметки',()=>{
  const shared=saved();
  const [step]=shared.steps.splice(1,1);
  shared.steps.splice(2,0,{...step,hidden:true});
  const done=[step.tasks[0].id];
  const diff=compareOutlines(original,shared,done,'first');
  expect(diff.removed).toEqual(step.tasks);
  expect(diff.changed).toContain('Изменится порядок этапов');
  expect(diff.checked).toEqual([]);
  const restored=compareOutlines(shared,original,done,'first');
  expect(restored.checked).toEqual([step.tasks[0]]);
  expect(restored.added).toEqual(step.tasks.slice(1));
});
