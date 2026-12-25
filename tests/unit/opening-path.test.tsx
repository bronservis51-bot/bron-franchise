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

function path(item?: Opening) {
  const client = new QueryClient();
  client.setQueryData(['kb', 'sections'], [{ id: 'supplies', slug: 'zakupki' }]);
  return renderToStaticMarkup(<MemoryRouter><QueryClientProvider client={client}>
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
    expect(html.match(/<details>/g)).toHaveLength(6);
    expect(html).toContain('Заявка на точку');
    expect(html).toContain('Открытие точки');
    expect(html).toContain('href="/kb/s/supplies"');
    expect(html).toContain('href="/order"');
    expect(html.match(/type="checkbox"/g)).toHaveLength(10);
    expect(html).toContain('условия монтажа');
    expect(html).toContain('Предложить дату');
    expect(path()).toContain('Договор');
  });
  it('показывает все параллельные работы и сохраняет отметки при смене этапа', () => {
    const html = path({ ...request, stage: 'opening_preparation', completed_task_ids: ['island_brief'] });
    expect(html.match(/type="checkbox"/g)).toHaveLength(10);
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain('Выбор места');
    expect(html).toContain('Сверьте список с тем, что уже есть');
  });
});
