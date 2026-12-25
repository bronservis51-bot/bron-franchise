import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { missingActions, NetworkPage } from '../../src/modules/manager/NetworkPage';
import { monthStart } from '../../src/platform/dates';

vi.mock('../../src/platform/session', () => ({
  useSession: () => ({ can: (permission: string) => ['org.manage', 'revenue.read', 'plan.manage'].includes(permission) }),
}));

function renderNetwork() {
  const client = new QueryClient();
  const month = monthStart();
  client.setQueryData(['manager-opening-actions'], [{partner_id:'planned', id:'opening',label:'Новый ТЦ',proposed:'2027-01-21',fresh:true}]);
  client.setQueryData(['partners'], [
    { id: 'working', code: 'WORK', name: 'Рабочая франшиза', status: 'active', preparation_stage: 'opening_preparation' },
    { id: 'planned', code: 'PLAN', name: 'Новая франшиза', status: 'active', preparation_stage: 'location_search' },
    { id: 'ended', code: 'END', name: 'Бывшая франшиза', status: 'terminated', preparation_stage: 'contract_signed' },
    { id: 'paused', code: 'PAUSE', name: 'Пауза без точки', status: 'suspended', preparation_stage: 'contract_signed' },
  ]);
  client.setQueryData(['manager-partner-status'], [
    { partner_id: 'working', working: true, owner_access: 'granted' },
    { partner_id: 'planned', working: false, owner_access: 'none' },
    { partner_id: 'ended', working: false, owner_access: 'granted' },
    { partner_id: 'paused', working: false, owner_access: 'none' },
  ]);
  client.setQueryData(['revenue', 'overview', month], { rows: [{
    partner_id: 'working', partner_name: 'Рабочая франшиза', location_id: 'point', location_name: 'Рабочая точка',
    currency: 'RUB', city: 'Москва', plan_minor: null, fact_minor: 0, pct: null, missing_days: [],
  }], fact_rub_minor: 0, plan_rub_minor: null, missing_fx: [] });
  return renderToStaticMarkup(<MemoryRouter><QueryClientProvider client={client}><NetworkPage /></QueryClientProvider></MemoryRouter>);
}

describe('manager network and archived partners', () => {
  it('labels the current stage without retaining preparation next to a working point', () => {
    const html = renderNetwork();
    expect(html).toContain('Работает');
    expect(html).not.toContain('Подготовка к открытию');
    expect(html).toContain('Поиск локации');
  });

  it('keeps both inactive projects without points findable and shows assigned access separately', () => {
    const html = renderNetwork();
    expect(html).toContain('Поиск франчайзи');
    expect(html).toContain('href="/partners/paused"');
    expect(html).toContain('href="/partners/ended"');
    expect(html).toContain('Доступ франчайзи выдан');
  });
});

it('2.6.1 — keeps opening actions separate from revenue and filters out today, days off and pre-launch dates', () => {
  const html = renderNetwork();
  expect(html).toContain('Требует действия · 1');
  expect(html).toContain('Согласовать дату · 21.01.2027');
  expect(html).toContain('opening=opening');
  const point = {partner_id: 'p', location_id: 'l', status:'active', opened_on:'2026-12-03', today:'2026-12-07',
    month:'2026-12-01', days_off:['2026-12-05'], missing_days:['2026-12-01','2026-12-05','2026-12-06','2026-12-07']};
  const items = missingActions([point, {...point,status:'closed'}] as Parameters<typeof missingActions>[0]);
  expect(items).toHaveLength(1);
  expect(items[0].reason).toContain('06.12.2026');
});
