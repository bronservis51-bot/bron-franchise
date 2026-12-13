export function createNotificationFixture(params: URLSearchParams) {
  const scenario = params.get('notifications');
  const items = scenario === 'filled' || scenario === 'read-error' ? [
    {
      id: '00000000-0000-4000-8000-000000000091',
      created_at: '2026-12-11T08:07:00Z', employee_name: 'Вымышленный сотрудник с длинным именем и фамилией',
      location_name: 'Вымышленная торговая точка с длинным названием', shift_day: '2026-12-10', currency: 'RUB',
      before_minor: '100000', after_minor: '100000', before_cash_minor: '70000', after_cash_minor: '42000',
      before_card_minor: '30000', after_card_minor: '58000', read_at: null as string | null,
    },
    {
      id: '00000000-0000-4000-8000-000000000092',
      created_at: '2026-12-11T07:09:00Z', employee_name: 'Второй вымышленный сотрудник',
      actor_name: 'Вымышленный управляющий',
      location_name: 'Вторая вымышленная точка', shift_day: '2026-12-09', currency: 'KZT',
      before_minor: '500000', after_minor: '540000', before_cash_minor: '300000', after_cash_minor: '340000',
      before_card_minor: '200000', after_card_minor: '200000', read_at: null as string | null,
    },
  ] : [];

  return (name: string | undefined, args: { p_ids?: string[] }) => {
    if (name === 'notifications_list') return Response.json({ unread_count: items.filter(item => item.read_at === null).length,
      items: [...items].sort((a, b) => Number(a.read_at !== null) - Number(b.read_at !== null) || b.created_at.localeCompare(a.created_at)) });
    if (name !== 'notifications_read') return null;
    if (scenario === 'read-error') return Response.json({ message: 'validation', details: 'Вымышленный сбой отметки' }, { status: 400 });
    for (const item of items) {
      if (item.read_at === null && args.p_ids?.includes(item.id)) item.read_at = new Date().toISOString();
    }
    return Response.json(null);
  };
}
