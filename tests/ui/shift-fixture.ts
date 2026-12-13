// UI fixture: fictional shifts only. Every RPC stays inside the fixture.
const day='2026-11-09';
const shiftId='00000000-0000-4000-8000-000000000045';

type FixturePoint = { id: string; name: string; currency: string };

function multiPointFixture(params: URLSearchParams, location: FixturePoint, partner: { id: string; name: string }) {
  const scenario = params.get('multi-point');
  const today = scenario === 'history-correction' ? day : new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const points = [
    { ...location, name: 'Вымышленная точка А' },
    { ...location, id: 'qa-location-b', name: 'Вымышленная точка Б' },
  ];
  const pay = { mode: 'legacy', fee_minor: 50000, rate_bp: 1000 };
  const key = (point: string, date: string) => `${point}:${date}`;

  function makeShift(point: FixturePoint, date: string, cash: number, card: number, firstExit: boolean, closedAt: string) {
    return {
      id: crypto.randomUUID(), revision: 1, employee_id: 'qa-worker', partner_id: partner.id,
      location_id: point.id, location_name: point.name, day: date, currency: point.currency,
      status: 'closed', opened_at: closedAt, closed_at: closedAt, comment: null as string | null,
      cash_minor: cash, card_minor: card, total_minor: cash + card,
      counts_as_exit: firstExit, rate_bp: pay.rate_bp, shift_fee_minor: firstExit ? pay.fee_minor : 0,
      pay_policy: { ...pay, fee_minor: firstExit ? pay.fee_minor : 0 },
      earned_minor: (firstExit ? pay.fee_minor : 0) + Math.round((cash + card) / 10),
    };
  }

  const shifts = new Map<string, ReturnType<typeof makeShift>>();
  if (scenario === 'expired') {
    const closedAt = new Date(Date.now() - 6 * 60_000).toISOString();
    shifts.set(key(points[0].id, today), makeShift(points[0], today, 12500, 7500, true, closedAt));
  }
  if (scenario === 'history-correction') {
    const closedAt = new Date().toISOString();
    const expiredAt = new Date(Date.now() - 6 * 60_000).toISOString();
    const formerPoint = { ...location, id: 'qa-location-former', name: 'Вымышленная бывшая точка' };
    const expired = makeShift(points[0], yesterday, 41000, 23000, true, expiredAt);
    const first = makeShift(points[0], today, 12500, 7500, true, closedAt);
    const target = { ...makeShift(points[1], today, 25000, 6000, false, closedAt), revision: 4 };
    const former = makeShift(formerPoint, today, 98000, 0, false, closedAt);
    for (const shift of [expired, first, target, former]) {
      shifts.set(key(shift.location_id, shift.day), shift);
    }
  }

  function totals() {
    const all = [...shifts.values()];
    return {
      month_earned_minor: all.reduce((sum, shift) => sum + shift.earned_minor, 0),
      month_revenue_minor: all.reduce((sum, shift) => sum + shift.total_minor, 0),
      month_shifts: all.filter(shift => shift.counts_as_exit).length,
    };
  }

  return (name: string | undefined, args: Record<string, unknown>): Response | null => {
    if (name === 'staff_home') return Response.json({
      month: `${today.slice(0, 7)}-01`, today, currency: location.currency, partner_name: partner.name,
      rate_bp: pay.rate_bp, shift_fee_minor: pay.fee_minor, pay_policy: pay, use_partner_motivation: false,
      open_shift: null, employee_kind: 'employee', ...totals(), shifts: [...shifts.values()],
      locations: points.map(point => ({
        location_id: point.id, location_name: point.name, currency: point.currency, today,
        my_today: shifts.get(key(point.id, today)) ?? null, my_yesterday: shifts.get(key(point.id, yesterday)) ?? null,
        pay_today: { ...pay, fee_minor: shifts.size ? 0 : pay.fee_minor, additional_point: shifts.size > 0 },
      })),
    });
    const conflict = (details: string) => Response.json({ message: 'version-conflict', details }, { status: 409 });
    if (name === 'shift_submit') {
      const point = points.find(item => item.id === args.p_location);
      const date = String(args.p_day);
      if (!point || (date !== today && date !== yesterday)) return conflict('Недоступная точка или дата.');
      const shiftKey = key(point.id, date);
      if (shifts.has(shiftKey)) return conflict('Ваша смена за эту дату уже сдана.');
      const firstExit = ![...shifts.values()].some(shift => shift.day === date);
      const shift = makeShift(point, date, Number(args.p_cash), Number(args.p_card), firstExit, new Date().toISOString());
      shifts.set(shiftKey, shift);
      return Response.json({ shift, currency: location.currency, ...totals() });
    }
    if (name === 'shift_close_versioned') {
      const shift = [...shifts.values()].find(item => item.id === args.p_shift);
      if (!shift || shift.revision !== args.p_expected_revision) return conflict('Смена уже изменена. Обновите данные.');
      if (!points.some(point => point.id === shift.location_id)) return conflict('Точка больше не назначена.');
      if (Date.now() >= Date.parse(shift.closed_at) + 5 * 60_000) return conflict('Срок исправления истёк.');
      const cash = Number(args.p_cash);
      const card = Number(args.p_card);
      Object.assign(shift, {
        revision: shift.revision + 1, cash_minor: cash, card_minor: card, total_minor: cash + card,
        comment: args.p_comment ?? null, earned_minor: shift.shift_fee_minor + Math.round((cash + card) / 10),
      });
      return Response.json({ shift, currency: location.currency, ...totals() });
    }
    return null;
  };
}

export function createShiftFixture(params:URLSearchParams,location:{id:string;name:string;currency:string},partner:{id:string;name:string},policy:unknown){
 if (params.has('multi-point')) return multiPointFixture(params, location, partner);
 let shift:any=params.get('shift')==='open'||params.get('shift')==='stale'?{id:shiftId,revision:0,employee_id:'qa-worker',location_id:location.id,partner_id:partner.id,location_name:location.name,currency:'RUB',day:params.get('shift')==='stale'?'2026-10-21':day,status:'open',opened_at:'2026-11-09T07:00:00Z',closed_at:null,cash_minor:0,card_minor:0,total_minor:0,pay_policy:policy,earned_minor:null,comment:null}:null;
 const closed=()=>shift?.status==='closed';
 const trainee=params.get('employee')==='trainee';
 const awaitingOpening=params.get('point-opening')==='awaiting';
 return (name:string|undefined,args:any):Response|null=>{
  if(name==='staff_home')return Response.json({month:'2026-11-01',today:day,currency:'RUB',partner_name:partner.name,rate_bp:0,shift_fee_minor:0,pay_policy:policy,use_partner_motivation:true,
   employee_kind:trainee?'trainee':'employee',...(trainee?{internship_from:'2026-11-01',internship_until:'2026-11-30',internship_floor_minor:50000}:{}),
   open_shift:closed()?null:shift,locations:[{location_id:location.id,location_name:location.name,currency:'RUB',today:day,my_today:closed()?shift:null,
    awaiting_opening_date:awaitingOpening,...(params.has('gaps') && !awaitingOpening ? {missing_count:5,missing_periods:[{from:'2026-11-01',until:'2026-11-01'},{from:'2026-11-04',until:'2026-11-06'},{from:'2026-11-08',until:'2026-11-08'}]} : {})}],
   month_earned_minor:closed()?shift.earned_minor:0,month_revenue_minor:closed()?shift.total_minor:0,month_shifts:closed()?1:0,shifts:closed()?[shift]:[]});
  if(name==='shift_open'){shift={id:shiftId,revision:0,employee_id:'qa-worker',location_id:location.id,partner_id:partner.id,location_name:location.name,currency:'RUB',day,status:'open',opened_at:new Date().toISOString(),closed_at:null,cash_minor:0,card_minor:0,total_minor:0,pay_policy:policy,earned_minor:null,comment:null};return Response.json(shift);}
  if(name==='shift_cancel'){
   if(params.get('cancel')==='error')return Response.json({message:'version-conflict',details:'Смена уже изменена. Обновите данные.'},{status:409});
   shift=null;return Response.json(null);
  }
  if(name==='shift_close_versioned'){shift={...shift,status:'closed',revision:shift.revision+1,closed_at:shift.closed_at??new Date().toISOString(),cash_minor:Number(args.p_cash),card_minor:Number(args.p_card),total_minor:Number(args.p_cash)+Number(args.p_card),earned_minor:100000};return Response.json({shift,month_earned_minor:100000,month_shifts:1,currency:'RUB'});}
  if(name==='shift_record_with_return'){
    shift={...shift,status:'closed',revision:shift.revision+2,closed_at:shift.closed_at??new Date().toISOString(),cash_minor:Number(args.p_cash),
      card_minor:Number(args.p_card),total_minor:Number(args.p_cash)+Number(args.p_card),return_minor:Number(args.p_return),earned_minor:100000};
    return Response.json({shift,month_earned_minor:100000,month_shifts:1,currency:'RUB'});
  }
  if(name==='staff_open_shifts')return Response.json([{id:'qa-forgotten',revision:0,employee_id:'qa-other',location_id:location.id,partner_id:partner.id,location_name:location.name,user_name:'Вымышленный сотрудник',currency:'RUB',day:'2026-11-08',today:day,status:'open',opened_at:'2026-11-08T07:00:00Z',closed_at:null,cash_minor:0,card_minor:0,total_minor:0,can_resolve:true,can_close:true}]);
  if(name==='staff_shift_resolve')return Response.json({ok:true});
  return null;
 };
}
