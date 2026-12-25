import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LaunchPath } from '../../src/modules/revenue/LaunchChecklist';
import { OpeningTabs } from '../../src/modules/revenue/OpeningTabs';
import type { Opening } from '../../src/modules/revenue/openings';

vi.mock('../../src/platform/session', () => ({
  useSession: () => ({ can: (scope: string) => ['kb.read', 'procurement.order'].includes(scope) }),
}));

const request: Opening = { id: 'one', city: 'Город', place: 'ТЦ «Парк»', note: '', stage: null, revision: 0, completed_task_ids: [] };

function path(item?: Opening, step?:string) {
  const client = new QueryClient();
  client.setQueryData(['kb', 'sections'], [{ id: 'supplies', slug: 'zakupki' }]);
  const search = step ? '/?opening='+(item?.id ?? 'legacy&cycle=0')+'&step='+step : '/';
  return renderToStaticMarkup(<MemoryRouter initialEntries={[search]}><QueryClientProvider client={client}>
    <LaunchPath partner="qa" request={item} firstPoint={!item} />
  </QueryClientProvider></MemoryRouter>);
}

describe('Путь до открытия', () => {
  it('показывает только название на цветной вкладке, сохраняя статус для экранного диктора', () => {
    const html = renderToStaticMarkup(<OpeningTabs partner="qa" points={[]} requests={[request]} selected="one"
      onSelect={() => {}} onPick={() => {}} />);
    expect(html).toContain('opening-chip');
    expect(html).toContain('ТЦ «Парк» · в подготовке');
    expect(html).toContain('>ТЦ «Парк»</button>');
  });
  it('показывает весь путь и материалы до назначения этапа менеджером', () => {
    const html = path(request);
    expect(html.match(/class="launch-step"/g)).toHaveLength(6);
    expect(html).not.toMatch(/<details|type="checkbox"|условия монтажа|Сверьте список/);
    for (const step of ['start','location','island','purchase','team','finish']) {
      expect(html).toContain('opening=one&amp;step='+step);
      const detail = path(request,step);
      expect(detail).toContain('К этапам');
      expect(detail).toContain('Материалы по этапу');
      expect(detail).not.toContain('launch-path');
    }
    expect(html).toContain('Заявка на точку');
    expect(html).toContain('Открытие точки');
    const purchase = path(request,'purchase');
    expect(purchase).toContain('href="/kb/s/supplies"');
    expect(purchase).toContain('href="/order"');
    expect(purchase).toContain('Сверьте список с тем, что уже есть');
    expect(purchase).not.toContain('условия монтажа');
    expect(path(request,'location')).toContain('условия монтажа');
    expect(path(undefined,'location')).toContain('disabled=""');
    expect(path(request,'unknown')).toContain('launch-path');
    expect(html).toContain('Предложить дату');
    expect(path()).toContain('Договор');
  });
  it('показывает все параллельные работы и сохраняет отметки при смене этапа', () => {
    const item: Opening = { ...request, stage:'opening_preparation', completed_task_ids:['island_brief'] };
    const html = path(item);
    expect(html).toContain('1 из 3');
    expect(html).toContain('Выбор места');
    expect(path(item,'island').match(/checked=""/g)).toHaveLength(1);
    expect(path(item,'team')).not.toContain('checked=""');
    expect(['location','island','purchase','team'].map(step =>
      path(item,step).match(/type="checkbox"/g)?.length)).toEqual([3,3,2,2]);
  });
});
