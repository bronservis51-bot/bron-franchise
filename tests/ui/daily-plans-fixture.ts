import { addDays, monthStart, shiftMonth } from '../../src/platform/dates';

type Point = { id: string; name: string; currency: string };
type Draft = { location_id: string; amount_minor: string; work_weekdays?: number[]; planned_days_off?: string[]; staff_visible?: boolean };

export function dailyPlansFixture(params: URLSearchParams, primary: Point, secondary: Point, detail: object) {
  const scenario = params.get('plans');
  const month = monthStart();
  const today = addDays(month, 14);
  const points = ['bulk','multi'].includes(scenario ?? '') ? [primary, { ...secondary, currency: 'KZT' }] : [primary];
  const drafts = new Map<string, Draft>();

  const report = (point: Point, selectedMonth: string) => {
    const kickoff = selectedMonth === month;
    const draft = drafts.get(`${point.id}:${selectedMonth}`);
    const weekdays = draft?.work_weekdays ?? [1, 2, 3, 4, 5, 6, 7];
    const daysOff = draft?.planned_days_off ?? [];
    const length = Number(addDays(shiftMonth(selectedMonth, 1), -1).slice(-2));
    const goal = 2500000;
    const dates = Array.from({ length }, (_, i) => addDays(selectedMonth, i));
    const working = dates.filter(day => weekdays.includes(new Date(`${day}T12:00:00Z`).getUTCDay() || 7) && !daysOff.includes(day));
    const amount = draft ? Number(draft.amount_minor) : kickoff && scenario !== 'empty' ? goal * working.length : 0;
    const days = dates.map((day, i) => ({ day, available: true, working: working.includes(day),
      target_minor: amount && working.includes(day) ? String(Math.floor(amount / working.length) + Number(working.indexOf(day) < amount % working.length)) : null,
      fact_minor: kickoff && i < 15 && i !== 2 ? String(i === 1 ? 0 : i === 14 ? 1840000 : 2680000 + (i % 3) * 250000) : null,
      confirmed: kickoff && i < 14 && i !== 2 }));
    const fact = days.reduce((sum, day) => sum + Number(day.fact_minor), 0);
    const closed = days.filter(day => day.confirmed && day.working);
    const closedTarget = closed.reduce((sum, day) => sum + Number(day.target_minor), 0);
    const closedFact = closed.reduce((sum, day) => sum + Number(day.fact_minor), 0);
    const forecast = kickoff && closedTarget && scenario !== 'pending'
      ? scenario === 'below' ? amount - 5000000 : scenario === 'equal' ? amount : Math.round(amount * closedFact / closedTarget)
      : null;
    return { version: null, location_id: point.id, location_name: point.name, currency: point.currency, month: selectedMonth, today,
      days, work_weekdays: weekdays, planned_days_off: daysOff, staff_visible: draft?.staff_visible ?? false,
      confirmed_days: kickoff ? 13 : 0, missing_days: kickoff ? 1 : 0,
      plan_minor: amount ? String(amount) : null, fact_minor: String(fact),
      forecast_minor: forecast === null ? null : String(forecast) };
  };
  const loadingRows = (selectedMonth: string) => points.map(point => {
    const state = report(point, selectedMonth);
    return { ...detail, ...state, id: point.id, name: point.name, fact_minor: Number(state.fact_minor),
      plan_minor: state.plan_minor ? Number(state.plan_minor) : null,
      pct: state.plan_minor ? Math.round(Number(state.fact_minor) * 1000 / Number(state.plan_minor)) / 10 : null,
      days_in_month: state.days.length, days_left: selectedMonth === month ? state.days.length - 15 : state.days.length,
      missing_days: selectedMonth === month ? [addDays(month, 2)] : [], editable_days: [today], days_off: [],
      days: state.days.filter(d => d.fact_minor !== null).map(d => ({ day: d.day,
        total_minor: Number(d.fact_minor), cash_minor: 0, card_minor: Number(d.fact_minor), entries: [] })) };
  });

  return (name: string | undefined, args: Record<string, unknown>, staffHome: object): Response | null => {
    if (!scenario) return name === 'staff_daily_plan' || name === 'revenue_daily_plans' ? Response.json([]) : null;
    const selected = typeof args.p_month === 'string' ? args.p_month : month;
    if (name === 'revenue_daily_plans') return Response.json(points.filter(p => (args.p_locations as string[]).includes(p.id)).map(p => report(p, selected)));
    if (name === 'revenue_monthly_board') return Response.json({ growth_bp: 300, rows: params.has('empty') ? [] :
      [...points, {...primary,id:'qa-review',name:'Точка с неполной историей'}, {...primary,id:'qa-approved',name:'Утверждённая точка'}].map((p,i) => ({
        location_id: p.id, location_name: p.name, currency: p.currency, partner_name: 'Тестовый франчайзи',
        current_plan_minor: i===3 ? '52500000' : null, version: null, previous_plan_minor: '30000000',
        last_month: shiftMonth(month,-1), preliminary: selected !== month, review:false,
        history: [i===2?null:'30000000','30000000','30000000'], reason:i===2?'incomplete':null,
        proposed_minor: i===2?null:String(30000000+Number(args.p_growth_bp ?? 300)*3000)
      })) });
    if (name === 'revenue_monthly_save') {
      for (const draft of args.p_plans as Draft[]) drafts.set(`${draft.location_id}:${selected}`, draft);
      window.dispatchEvent(new CustomEvent('qa:plan-save', { detail: args }));
      return Response.json(null);
    }
    if (name === 'revenue_month') return Response.json(loadingRows(selected).find(row => row.location_id === args.p_location));
    if (name === 'revenue_overview') return Response.json({ month: selected, rows: loadingRows(selected), fact_rub_minor: 0, plan_rub_minor: null, missing_fx: [] });
    if (name === 'staff_home') return Response.json({ ...staffHome, month: selected, today,
      locations: points.map(p => ({ location_id: p.id, location_name: p.name, currency: p.currency, today, my_today: null })) });
    if (name === 'staff_daily_plan') return Response.json(scenario === 'empty' ? [] : points.map(point => {
      const state = report(point, month);
      const current = state.days.find(day => day.day === today)!;
      return { version: null, location_id: point.id, location_name: point.name, currency: point.currency, day: today,
        working: current.working, target_minor: current.target_minor, fact_minor: current.fact_minor, forecast_minor: state.forecast_minor };
    }));
    if (name === 'location') return Response.json(points);
    return null;
  };
}
