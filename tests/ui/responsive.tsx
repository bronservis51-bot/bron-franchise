// Browser QA only. Every backend request is intercepted; all data and tokens below are synthetic.
import { createRoot } from 'react-dom/client';
import { startViewport } from '../../src/platform/viewport';
import { App } from '../../src/app/App';
import { markFirstRunGuideSeen } from '../../src/app/FirstRunGuide';
import '../../src/ui/styles.css';
import { procurementFixture } from './procurement-fixture';
import {createShiftFixture} from './shift-fixture';
import {learningFixture} from './learning-fixture';
import { knowledgeFixture } from './knowledge-fixture';
import {createLeadFixture} from './lead-fixture';
import { createNotificationFixture } from './notification-fixture';
import { dailyPlansFixture } from './daily-plans-fixture';
import { opQueue } from '../../src/platform/offline';

const uid = '00000000-0000-4000-8000-000000000001';
const qaParams = new URLSearchParams(window.location.search);
if (qaParams.get('guide') !== 'show') {
  for (const role of ['manager', 'franchisee', 'team', 'staff', 'support'] as const) markFirstRunGuideSeen(uid, role);
}
const launchRequest = qaParams.get('launch');
const lifecycle = qaParams.get('lifecycle');
const launchCycle = lifecycle === 'reopened' ? 1 : 0;
let launchStage = launchRequest === 'contract_signed' || launchRequest === 'location_search' || launchRequest === 'opening_preparation' ? launchRequest : launchCycle ? 'opening_preparation' : null;
const launchDone = new Set<string>();
const firstOpening = launchRequest === 'first' || !!launchStage;
const qaPlan = () => ({shift_size:'1', shift_revision:0, site_brief: qaParams.has('brief') ? 'Островок с открытой витриной. Уточните, разрешает ли ТЦ подвод питания через пол.' : '',
  proposed: qaParams.has('proposed') ? '2027-01-21' : null as string | null,
  agreed: null as string | null, revision: 0, fee_paid: false, deadlines: {} as Record<string,string> });
const legacyPlan = qaPlan();
if(qaParams.has('purchase-first'))legacyPlan.deadlines.purchase='2027-01-19';
if(qaParams.has('deadlines')){
  legacyPlan.deadlines.start='2026-12-15';
  legacyPlan.deadlines.location='2026-12-20';
  legacyPlan.deadlines.island=new Date().toLocaleDateString('sv-SE');
}
let lostReceipt:string|undefined;
const companyReports = new Map<string,{through_day:string;company:string;revision:number}>();
const openings = qaParams.has('opening') ? [{
  id: 'qa-opening', plan:qaPlan(), additional:!firstOpening, city: 'Казань', place: 'ТЦ «Парк»', note: 'Есть варианты площадок для обсуждения.',
  stage: qaParams.get('opening') || null, completed_task_ids: [] as string[], revision: 0,
}] : [];
const kitGroups = [
  {id:'tools',name:qaParams.has('long') ? 'ОченьДлинноеНазвание'.repeat(4) : 'Инструменты',revision:1},
  {id:'supplies',name:'Расходники',revision:1},
  {id:'equipment',name:'Оборудование',revision:1},
];
const kit = qaParams.has('kit') ? [
  { id: 'tool', category_id:'tools' as string|null, sort_order:1, name: qaParams.has('long') ? 'ДлинноеНазвание'.repeat(10) : 'Набор инструментов', quantity: '1', unit:'set', fixed:false,
    description: qaParams.has('long') ? 'ДлинноеОписание'.repeat(33) : 'Для рабочего места сотрудника. Перед заказом сверьте состав набора и проверьте, какие инструменты уже есть.',
    links: ['https://shop.example.invalid/item', 'https://market.example.invalid/item', 'https://wa.me/12025550142'], revision: 1, archived: false, state:'needed', state_revision:0 },
  { id: 'cloth', category_id:'supplies' as string|null, sort_order:1, name:'Салфетки', description:'Для ухода за рабочей поверхностью.', quantity:'2', unit:'pack', fixed:true, links:['https://shop.example.invalid/cloth'], revision:1, archived:false, state:'ready', state_revision:1 },
] : [];
const contractors = qaParams.has('contractors') && kit.length ? [
  {...kit[0],id:'furniture',name:'Мебель',category_id:null,unit:null,quantity:'',supply_mode:'contractor',
    description:'Выберите своего проектировщика или обратитесь к партнёру сети. До изготовления согласуйте проект с менеджером.',
    links:[],contractor_contacts:'Студия мебели\nWhatsApp +1 (202) 555-0142'},
  {...kit[0],id:'sign',name:'Реклама',category_id:null,unit:null,quantity:'',supply_mode:'contractor',
    description:'Обсудите размеры и расположение вывески.',links:[],contractor_contacts:qaParams.has('long')?'НазваниеСтудии'.repeat(10):''},
] : [];
if (qaParams.has('groups') && kit.length) kit.push(
  {...kit[0],id:'measure',sort_order:2,unit:'piece',name:'Рулетка',description:'Для замеров.',state:'ready'},
  {...kit[1],id:'lamp',category_id:'equipment',name:'Настольная лампа',unit:'piece',quantity:'1',description:'Для освещения рабочего места.',state:'needed'},
);
if (qaParams.has('many') && kit.length) {
  for (let n=1; n<=30; n++) {
    kitGroups.push({id:'group-'+n,name:'Категория '+n,revision:1});
    kit.push({...kit[0],id:'item-'+n,category_id:'group-'+n,name:'Товар '+n});
    kit.push({...kit[0],id:'extra-'+n,sort_order:n+2,name:'Инструмент '+n});
  }
}
let openingRead = false;
if (!crypto.randomUUID) crypto.randomUUID = () => `00000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
const user = { id: uid, aud: 'authenticated', role: 'authenticated', email: 'qa@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const exp = Math.floor(Date.now() / 1000) + 3600;
const encode = (v: unknown) => btoa(JSON.stringify(v)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: uid, exp, role: 'authenticated' })}.synthetic-qa`;
const authSession = { access_token: token, refresh_token: 'synthetic-qa-only', token_type: 'bearer', expires_at: exp, expires_in: 3600, user };
localStorage.removeItem('bron.remember-device');
if (qaParams.get('login') === 'fresh') sessionStorage.removeItem('bron.auth');
else sessionStorage.setItem('bron.auth', JSON.stringify(authSession));
const partner = { id: 'qa-partner', name: 'Франчайзи с очень длинным названием города и несколькими торговыми точками', country: 'RU', currency: 'RUB', status: lifecycle === 'suspended' || lifecycle === 'terminated' ? lifecycle : 'active', preparation_stage: launchStage ?? 'opening_preparation', contact_name: 'Вымышленный владелец', contact_phone: null, contact_email: 'long-contact-address-for-responsive-test@example.invalid', order_url: null };
const location = { id: 'qa-location', name: qaParams.has('plan-preview') ? 'ТЦ «Маяк»' : 'Торговый центр с очень длинным названием', partner_id: partner.id, city: 'Вымышленный город', currency: 'RUB', status: 'active', opened_on: null, address: null };
const teamLocation = {...location,id:'qa-location-rotation',name:'Вторая точка для подмен и ротации с очень длинным названием'};
const section = { id: 'qa-section', slug: 'qa-section', title: 'Гарантии и жалобы', description: 'Что делать, если клиент недоволен', icon: 'shield', sort: 10, parent_id: null, count: 3 };
const launchSections = [
  { ...section, id: 'qa-launch-materials', slug: 'zapusk-podgotovka', title: 'Подготовка к открытию', count: 0 },
  { ...section, id: 'qa-launch-purchases', slug: 'zakupki', title: 'Закупки', count: 0 },
];
const articles = ['Гарантия: как принимать обращение', 'Очень длинное название статьи без сокращения текста на маленьком телефоне', 'Что объяснить клиенту после оклейки'].map((title, i) => ({ id: i ? `qa-article-${i}` : 'qa-article', section_id: section.id, title, summary: 'Синтетическое описание для проверки переноса строк и кнопок.', type: i === 2 ? 'checklist' : 'regulation', status: 'published', minutes: 1, views_30: 0, required_ack: false, has_video: false, has_draft: false, read: false }));
const month = '2026-11-01';
const royaltyRows = ['TRY', 'RUB', 'KZT'].map((currency, i) => ({
  partner_id: i ? `qa-partner-${i}` : partner.id,
  partner_name: i ? `Вымышленный партнёр ${i} с длинным названием` : partner.name,
  status: 'active', country: ['TR', 'RU', 'KZ'][i], currency, rate_bp: 700,
  revenue_minor: 123456789, accrued_minor: 8641975, manual_minor: 125000,
  paid_minor: 100000, debt_minor: 8666975, is_open: false,
  current_revenue_minor: 950000, current_accrual_minor: 66500,
  debt_months: [{ month: '2026-10-01', debt_minor: 8666975 }],
  last_payment_on: '2026-11-02', fx_rub: 1,
}));
const detail = { ...location, location_id: location.id, location_name: location.name, partner_id: partner.id, partner_name: partner.name, month, today: '2026-11-04', plan_minor: null, fact_minor: 0, cash_minor: 0, card_minor: 0, pct: null, days_in_month: 30, days_left: 26, need_per_day_minor: null, missing_days: ['2026-11-01', '2026-11-02', '2026-11-03'], last_day: null, fx_rub: 1, editable_from: '2026-10-01', days: [], prev_month_total_minor: 0, prev_same_period_minor: 0, same_period_minor: 0, weekday_avg: [], staff: [] };
const oldMonth = '2026-10-01';
const historic = { ...detail, month: oldMonth, status: 'closed', days_in_month: 31, missing_days: [], fact_minor: 15000, editable_days: ['2026-10-31'],
  days: [{ day: '2026-10-31', total_minor: 15000, comment: 'Историческая выручка', entries: [] }] };
const profile = { social_links: '', owner_name: 'Вымышленный владелец', legal_name: 'Индивидуальный предприниматель с длинным наименованием', legal_address: 'Длинный адрес юридического лица для проверки мобильной карточки', notes: 'Текст для проверки. '.repeat(20), updated_at: '2026-11-04T12:00:00Z' };
const me = { user: { ...user, full_name: 'Тест интерфейса', is_demo: false }, assignments: [{ id: 'qa-role', role: 'franchise_manager', role_name: 'Менеджер по франшизе', scope_type: 'company', scope_id: null as string | null, scope_name: 'Вся сеть', permissions: ['org.manage', 'kb.read', 'kb.edit', 'revenue.read', 'revenue.enter', 'plan.manage', 'royalty.manage', 'staff.manage', 'team.manage', 'rating.read'] }] };
const leadFixture=createLeadFixture(qaParams);
const notificationFixture = createNotificationFixture(qaParams);
if (qaParams.get('theme') === 'light' || qaParams.get('theme') === 'dark') document.documentElement.dataset.theme = qaParams.get('theme')!;
if (qaParams.get('role') === 'franchisee') {
  const owner = { id: 'qa-owner', role: 'franchisee', role_name: 'Франчайзи', scope_type: 'partner', scope_id: partner.id, scope_name: partner.name, permissions: ['kb.read', 'revenue.read', 'revenue.enter', 'staff.manage', 'team.manage', 'procurement.order'] };
  me.assignments = [owner];
  if (lifecycle === 'legacy') me.assignments.push({ ...owner, id: 'qa-legacy-owner', scope_id: 'legacy-partner' });
}
const originalFetch = window.fetch;
if(qaParams.get('role')==='staff' || qaParams.get('role')==='team') {
 const team=qaParams.get('role')==='team';
 const permissions = ['kb.read'];
 if (qaParams.get('shift-work') !== 'deny') permissions.push('shift.work');
 if (team && !['staff-view', 'staff-create', 'procurement-order'].some(flag => qaParams.has(flag))) permissions.push('staff.manage');
 if (qaParams.get('staff-view') === 'allow' || (team && qaParams.get('staff-view') !== 'deny')) permissions.push('staff.view');
 if (qaParams.get('staff-create') === 'allow' || (team && qaParams.get('staff-create') !== 'deny')) permissions.push('staff.create');
 if (qaParams.get('procurement-order') === 'allow' || (team && qaParams.get('procurement-order') !== 'deny')) permissions.push('procurement.order');
 me.assignments=[{id:'qa-worker',role:team?'franchisee_manager':'franchisee_staff',role_name:team?'Управляющий':'Менеджер продаж',scope_type:'partner',scope_id:partner.id,scope_name:partner.name,permissions}];
}
if (qaParams.get('qa-profile') === 'dual') {
  me.user.full_name = 'Вымышленный сотрудник профиля';
  me.assignments = [
    { ...me.assignments[0], scope_name: 'Вымышленный франчайзи профиля' },
    { ...me.assignments[0], id: 'qa-sales', role: 'franchisee_staff', role_name: 'Менеджер продаж', scope_name: 'Вымышленный франчайзи профиля' },
  ];
}
if (qaParams.has('qa-legacy-login')) me.user.email = 'test.owner@access.bron.local';
if(qaParams.get('role')==='support') me.assignments=[{id:'qa-tech',role:'technical_specialist',role_name:'Технический специалист',scope_type:'company',scope_id:null,scope_name:'Техническая поддержка',permissions:['kb.read','kb.edit']}];
if (qaParams.get('role') === 'pending') me.assignments = [];
if (qaParams.has('access-refresh')) {
  const original = me.assignments;
  window.addEventListener('qa:access', event => {
    const permissions = (event as CustomEvent<string[] | null>).detail;
    me.assignments = permissions === null ? [] : original.map(assignment => ({ ...assignment, permissions }));
    window.dispatchEvent(new Event('focus'));
  });
}
const qaPolicy={floor_minor:100000,tiers:[{from_minor:0,rate_bp:1700,bonus_minor:0},{from_minor:500000,rate_bp:1800,bonus_minor:0},{from_minor:600000,rate_bp:1900,bonus_minor:0},{from_minor:800000,rate_bp:2000,bonus_minor:0},{from_minor:1000000,rate_bp:2200,bonus_minor:20000},{from_minor:1300000,rate_bp:2300,bonus_minor:20000},{from_minor:1800000,rate_bp:2500,bonus_minor:30000}]};
const qaTask={id:'qa-task',article_id:'qa-article',revision_id:'qa-revision',title:'Учебный материал для проверки',read_at:null as string|null,completed_at:null as string|null,score:null as number|null,total:1,questions:[{prompt:'Какой ответ указан в учебном материале?',choices:['Проверенный','Случайный']}]};
const emptyStaffHome = {month,currency:'RUB',partner_name:partner.name,rate_bp:0,shift_fee_minor:0,pay_policy:qaPolicy,use_partner_motivation:true,open_shift:null,locations:[{location_id:location.id,location_name:location.name,currency:'RUB',today:'2026-11-09',my_today:null}],month_earned_minor:0,month_revenue_minor:0,month_shifts:0,shifts:[]};
const planFixture = dailyPlansFixture(qaParams, location, teamLocation, detail);
const shiftFixture=createShiftFixture(qaParams,location,partner,qaPolicy);
window.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, locationOrigin());
  if (url.pathname.includes('/auth/v1/')) {
    if (qaParams.get('login') === 'fresh' && url.pathname.endsWith('/token') && url.searchParams.get('grant_type') === 'password') {
      return Response.json(authSession);
    }
    return Response.json(url.pathname.endsWith('/user') ? user : {});
  }
  if (!url.pathname.includes('/rest/v1/')) return originalFetch(input, init);
  const name = url.pathname.split('/').pop();
  const knowledgeResponse = knowledgeFixture(url, init?.body ? JSON.parse(String(init.body)) : {}, qaParams);
  if (knowledgeResponse) return knowledgeResponse;
  if (url.pathname.includes('/rpc/')) {
    if(name==='revenue_annual_goal')return Response.json(['RUB','KZT','TRY'].flatMap(currency=>
      ['01-31','02-28','03-31','04-15'].map((day,i)=>{
        const month='2027-'+day.slice(0,2)+'-01';
        const filled=currency==='RUB';
        return {currency,month,last_day:'2027-'+day,through_day:filled?'2027-'+day:null,
          company:filled?'100000000':null,franchise:currency==='TRY'?null:String([109,132,149,130][i]*1000000),
          missing:0,pending:i===3,source:'manual',revision:filled?1:0,...companyReports.get(currency+month)};
      })));
    if(name==='revenue_company_save'){
      const b=JSON.parse(String(init?.body));
      if(qaParams.has('lost-reply') && lostReceipt){
        if(b.p_operation!==lostReceipt)return Response.json({message:'version-conflict'},{status:409});
        return Response.json(null);
      }
      companyReports.set(b.p_currency+b.p_through_day.slice(0,7)+'-01',
        {through_day:b.p_through_day,company:b.p_amount_minor,revision:b.p_revision+1});
      if(qaParams.has('lost-reply')){
        lostReceipt=b.p_operation;
        throw new TypeError('Failed to fetch');
      }
      return Response.json(null);
    }
    if (firstOpening && name === 'staff_list') return Response.json([]);
    if (name === 'partner_profile_save') {
      Object.assign(profile, JSON.parse(String(init?.body)).p_data);
      return Response.json(null);
    }
    if (name === 'manager_opening_requests') return Response.json(openings.map(o => ({...o,
      created_at:'2026-12-25T10:00:00Z',partner_id:partner.id,partner_name:qaParams.has('plan-preview') ? 'Партнёр · Казань' : partner.name,
      location_id:null,proposed:o.plan.proposed,agreed:o.plan.agreed})));
    if (name === 'opening_outline') return Response.json({steps:null,revision:'0'});
    if (name === 'opening_catalog') return Response.json({
      contractors,items:kit.filter(i => !i.archived || !JSON.parse(String(init?.body)).p_partner)
        .map(i=>qaParams.has('films') && i.id==='lamp' ? {...i,id:'films',name:'Плёнки',supply_mode:'network',
          quantity:'',unit:null,links:[],description:'Плёнки доставляем с нашего склада. Согласуйте с менеджером ассортимент и количество для открытия.'} : i),
      categories:kitGroups,
    });
    if (name === 'opening_category_save') {
      const b = JSON.parse(String(init?.body));
      const index = kitGroups.findIndex(c=>c.id===b.p_id);
      if (b.p_remove) {
        kitGroups.splice(index,1);
        for (const i of kit) if (i.category_id===b.p_id) i.category_id=null;
      } else if (index<0) kitGroups.push({id:b.p_id,name:b.p_name,revision:1});
      else Object.assign(kitGroups[index],{name:b.p_name,revision:b.p_revision+1});
      return Response.json(null);
    }
    if (name === 'opening_catalog_move') {
      const b = JSON.parse(String(init?.body));
      const from = b.p_before.indexOf(b.p_id), to = from+b.p_step;
      if (b.p_kind==='category') kitGroups.splice(to,0,kitGroups.splice(from,1)[0]);
      else {
        const a = kit.find(i=>i.id===b.p_id)!, other = kit.find(i=>i.id===b.p_before[to])!;
        [a.sort_order,other.sort_order]=[other.sort_order,a.sort_order];
      }
      return Response.json(null);
    }
    if (name === 'opening_shift_set') {
      const b = JSON.parse(String(init?.body));
      const d = b.p_request ? openings.find(o=>o.id===b.p_request)!.plan : legacyPlan;
      d.shift_size = b.p_size;
      d.shift_revision++;
      return Response.json(null);
    }
    if (name === 'opening_catalog_save') {
      const b = JSON.parse(String(init?.body));
      const i = kit.find(i => i.id === b.p_id);
      const data = {id:b.p_id,category_id:b.p_category,sort_order:i && i.category_id===b.p_category ? i.sort_order : kit.length+1,
        name:b.p_name, description:b.p_description, quantity:b.p_quantity, unit:b.p_unit, fixed:b.p_fixed, links:b.p_links, archived:b.p_archived, revision:b.p_revision+1};
      if (i) Object.assign(i,data);
      else kit.push({...data,state:'needed',state_revision:0});
      return Response.json(null);
    }
    if (name === 'opening_product_mark') {
      const b = JSON.parse(String(init?.body));
      const i = [...kit,...contractors].find(i => i.id === b.p_product || (b.p_product==='films' && i.id==='lamp'))!;
      i.state = b.p_state;
      i.state_revision++;
      return Response.json(null);
    }
    if (name === 'manager_opening_actions') return Response.json(openings.filter(o=>!o.stage||o.plan.proposed)
      .map(o=>({partner_id:partner.id,id:o.id,label:o.place,proposed:o.plan.proposed,fresh:!o.stage})));
    if (name === 'opening_plan_change') {
      const body = JSON.parse(String(init?.body));
      const d = body.p_request ? openings.find(o=>o.id===body.p_request)!.plan : legacyPlan;
      if (body.p_action==='brief') d.site_brief=body.p_value;
      else if (body.p_action==='propose') d.proposed=body.p_value||null;
      else if (body.p_action==='agree') { d.agreed=d.proposed; d.proposed=null; }
      else if (body.p_action==='fee') d.fee_paid=body.p_value==='true';
      else d.deadlines[body.p_action]=body.p_value;
      d.revision++;
      return Response.json(null);
    }
    if (name === 'opening_list') return Response.json({ working: !firstOpening, requests: openings });
    if (name === 'opening_submit') {
      const body = JSON.parse(String(init?.body));
      openings.push({ id: body.p_operation, plan:qaPlan(), additional:!firstOpening || openings.length>0, city: body.p_city, place: body.p_place, note: body.p_note,
        stage: null, completed_task_ids: [], revision: 0 });
      return Response.json(body.p_operation);
    }
    if (name === 'opening_task' || name === 'opening_stage') {
      const body = JSON.parse(String(init?.body));
      const request = openings.find(o => o.id === body.p_request)!;
      if (name === 'opening_stage') request.stage = body.p_stage;
      else if (body.p_completed) request.completed_task_ids.push(body.p_task);
      else request.completed_task_ids = request.completed_task_ids.filter(id => id !== body.p_task);
      request.revision++;
      return Response.json(null);
    }
    if (name === 'opening_read') { openingRead = true; return Response.json(null); }
    if (name === 'notifications_list' && qaParams.has('opening') && qaParams.get('role') === 'manager')
      return Response.json({ unread_count: 0, items: [], opening_notices: openings.filter(o => !o.stage).map(o =>
        ({...o,partner_id:partner.id,partner_name:partner.name,unread:!openingRead})) });
    const notifications = notificationFixture(name, init?.body ? JSON.parse(String(init.body)) : {});
    if (notifications) return notifications;
    const launchAnswer = () => ({ stage: launchStage, plan:legacyPlan, completed_task_ids: [...launchDone], ...(launchCycle ? { cycle: launchCycle } : {}) });
    if (name === 'partner_launch_get') return Response.json(launchStage ? launchAnswer() : null);
    if (name === 'partner_launch_task_set' || name === 'partner_launch_task_set_checked') {
      const save = qaParams.get('launch-save');
      if (save === 'offline') throw new TypeError('Failed to fetch');
      if (save === 'stale') {
        launchStage = 'opening_preparation';
        return Response.json({ message: 'validation', details: 'Задача недоступна на текущем этапе подготовки' }, { status: 400 });
      }
      if (save === 'error') return Response.json({ message: 'validation', details: 'Не удалось сохранить отметку' }, { status: 400 });
      const task = JSON.parse(String(init?.body));
      if (task.p_completed) launchDone.add(task.p_task); else launchDone.delete(task.p_task);
      return Response.json(launchAnswer());
    }
    const leadResponse=leadFixture(name??'',init?.body?JSON.parse(String(init.body)):{});if(leadResponse)return leadResponse;
    const procurementResponse = procurementFixture(name, init?.body ? JSON.parse(String(init.body)) : {}, qaParams);
    if (procurementResponse) return procurementResponse;
    if(name==='learning_read'){qaTask.read_at=new Date().toISOString();return Response.json(null);}
    if(name==='learning_submit'){qaTask.completed_at=new Date().toISOString();qaTask.score=1;return Response.json({score:1,total:1});}
    const planResponse = planFixture(name, init?.body ? JSON.parse(String(init.body)) : {}, emptyStaffHome);
    if (planResponse) return planResponse;
    const shiftResponse=shiftFixture(name,init?.body?JSON.parse(String(init.body)):{});if(shiftResponse)return shiftResponse;
    const learningResponse=learningFixture(name,init?.body?JSON.parse(String(init.body)):{},qaParams);
    if(learningResponse)return learningResponse;
    const billing = [
      { id: partner.id, name: partner.name, enrolled: true, revision: 1,
        settings: { mode: 'manual', visible: true, days: 30, start: month },
        bill: { state: 'ready', email_ready: true, month, amount: '3000050' },
        history: [{ actor: 'Менеджер сети', at: '2026-12-21T11:00:00Z',
          before: { mode: 'automatic', visible: true, days: 7, start: month },
          after: { mode: 'manual', visible: true, days: 30, start: month } }] },
      { id: 'qa-next', name: 'Франчайзи с очень длинным названием в карточке оплаты', enrolled: true, revision: 0,
        settings: { mode: 'automatic', visible: true, days: 30, start: month },
        bill: { state: 'missing', email_ready: false, month }, history: [] },
    ];
    if (name === 'royalty_billing' && qaParams.has('billingList')) return Response.json([
      ...billing, ...Array.from({ length: 10 }, (_, i) => ({
        ...billing[1], id: 'list-' + i, name: 'Партнёр ' + (i + 1), enrolled: i < 8,
        bill: { state: i === 0 ? 'pending' : 'not_started', email_ready: true,
          ...(i === 0 ? { month, amount: '987654321', until: '2027-01-30T14:00:00Z' } : {}) },
      })),
    ]);
    if (name === 'royalty_billing') return Response.json(qaParams.has('emptyBilling') ? [] : billing);
    if (name === 'royalty_billing_change') {
      const { p_changes } = JSON.parse(String(init?.body));
      return Response.json(p_changes.map((change: {id:string}) => ({...billing.find(r => r.id === change.id),...change})));
    }
    const answers: Record<string, unknown> = {
      manager_purchase_links: [],
      manager_partner_status: [{ partner_id: partner.id, working: !launchStage, owner_access: 'granted' }],
      support_accounts:[],learning_config_get:{for_managers:false,for_sales:false,questions:[],version:0},
      pay_scheme_list:[],location_pay_policy_list:[],staff_location_pay_covered:false,automatic_pay_days:[],staff_team_days:[],motivation_get:{version:0,policy:qaPolicy,currency:'RUB'},learning_report:[],learning_today:{day:'2026-11-09',items:qaParams.get('learning')==='empty'?[]:[qaTask]},
      staff_home:emptyStaffHome, royalty_home:null,
      staff_profile_save:'qa-created',staff_profile_save_phone:'qa-created',account_create_phone:'qa-created-owner',staff_account_create_phone:'qa-created-manager',
      user_set_phone_login:{phone:'79001234567',login:'79001234567',changed:true},
      staff_access_set:null,user_set_password:null,team_set_active:null,
      team_list:qaParams.get('access')==='filled'?[{user_id:'qa-manager',full_name:'Вымышленный управляющий с очень длинным именем и фамилией',phone:'qa.manager',active:true,location_ids:[location.id,teamLocation.id],location_names:[location.name,teamLocation.name]}]:[],
      team_revenue_month:qaParams.get('access')==='empty'?[]:[{location_id:location.id,location_name:location.name,currency:'RUB',total_minor:12500000,days:[{day:'2026-11-15',total_minor:5000000},{day:'2026-11-14',total_minor:7500000}]},{location_id:teamLocation.id,location_name:teamLocation.name,currency:'RUB',total_minor:0,days:[]}],
      staff_access_history:[{id:1,at:'2026-11-15T19:00:00Z',action:'staff.access',actor_name:'Вымышленный франчайзи с длинным именем',user_name:'Вымышленный сотрудник с очень длинным именем и фамилией'},{id:2,at:'2026-11-14T18:00:00Z',action:'user.password',actor_name:'Вымышленный франчайзи',user_name:'Вымышленный сотрудник'}],
      order_link: { url: qaParams.get('order') === 'missing' ? null : 'https://b2b.moysklad.ru/qa-synthetic-not-an-order-link' },
      me, ping: { ok: true }, lead_list: [], lead_inbox: 0, lead_pending_recontacts: 0, kb_inbox: { unanswered: qaParams.has('access-refresh') ? 2 : 0, new_answers: 0 }, kb_to_read: [], kb_search_misses: [], kb_questions: [],
      partner_card: { partner, profile, locations: [location], documents: [{ id: 'qa-document', title: 'ОченьДлинноеНазваниеДокументаБезПробелов'.repeat(3), kind: 'contract', path: 'qa', mime: 'application/pdf', size_bytes: 1000 }], stats: { opened_on: null, revenue_12m_minor: 25000000, rate_bp: 700, users: 1, staff: 0 } },
      partner_access: { users: [{ assignment_id: 'qa-access', user_id: 'qa-owner-account', full_name: 'Вымышленный пользователь с длинным именем', email: '79001234567@staff.bron.local', phone:'79001234567',can_manage:true }], invites: [] },
      staff_list: [{user_id:'qa-worker-edit',employee_kind:'trainee',internship_from:'2026-11-09',internship_until:'2026-12-08',internship_floor_minor:50000,learning_enabled:true,full_name:'Вымышленный сотрудник с длинным именем и фамилией',phone:'70000000000',active:true,use_partner_motivation:true,location_ids:[location.id],location_names:[location.name],rate_bp:2000,shift_fee_minor:50000,open_shift:null,month_shifts:20,month_revenue_minor:100000000,month_earned_minor:20000000,shifts:[]}], revenue_month: detail,
      revenue_overview: { month, rows: firstOpening ? [] : qaParams.has('currencies') ?
        royaltyRows.map((r, i) => ({ ...detail, location_id: 'currency-' + i, currency: r.currency, fact_minor: (i+1)*10000 })) : [detail], fact_rub_minor: 0, plan_rub_minor: null, missing_fx: [] },
      kb_home: { sections: [section, { ...section, id: 'qa-empty', title: 'Раздел для будущего наполнения', count: 0 }], recent: articles, popular: [], continue: [], drafts: 0, total: articles.length },
      kb_section_page: { section, parent: null, children: [], articles }, kb_article_open: { section, parent: null, related: articles.slice(1), my_rating: null, stats: { views_30: 0, helpful: 0, not_helpful: 0, comments: [] } },
      kb_manage: articles.map(a => ({ ...a, section_title: section.title, parent_title: null, helpful: 0, not_helpful: 0, ack_done: null, ack_total: null })),
      royalty_summary: { month: null, current_month: month, rows: royaltyRows, totals: royaltyRows.map(r => ({ currency: r.currency, accrued_minor: r.accrued_minor, paid_minor: r.paid_minor, debt_minor: r.debt_minor })), debt_rub_minor: 26000925 }, royalty_ops: [],
      royalty_partner: { partner_id: partner.id, partner_name: partner.name, currency: 'RUB', rate_bp: 700,
        months: [{ month: '2026-10-01', revenue_minor: 123456789, rate_bp: 700, accrued_minor: 8641975, manual_minor: 125000, paid_minor: 100000, debt_minor: 8666975, is_open: false }, { month, revenue_minor: 950000, rate_bp: 700, accrued_minor: 66500, manual_minor: 0, paid_minor: 0, debt_minor: 66500, is_open: true }], payments: [], manual: [], rates: [] },
      manager_supply_snapshot: {month, fetched_at:null, period_to:null, currency:'RUB', rows:[{partner_id:partner.id,partner_name:partner.name,mapped_count:0,counterparties:[],sales_minor:0,cost_minor:0,profit_minor:0}], unmapped:[]},
      manager_economy: { month, company_expenses: [], company_expense_totals: [],
        partners: [{ partner_id: partner.id, partner_name: partner.name, currency: 'RUB', payroll_minor: 4250750,
          payroll_halves: [2000000, 2250750], closed_shifts: 16, expenses_minor: 900000,
          expense_categories: [{ category: 'Аренда', amount_minor: 900000 }] }] },
    };
    if (name === 'order_link' && qaParams.get('order') === 'error') return Response.json({ message: 'offline', details: 'Тестовый сбой загрузки ссылки' }, { status: 503 });
    if (name === 'manager_supply_snapshot' && qaParams.get('supply') === 'error') return Response.json({ message: 'offline', details: 'Тестовый сбой МойСклад' }, { status: 503 });
    if (lifecycle && (name === 'revenue_month' || name === 'revenue_overview')) {
      const selected = JSON.parse(String(init?.body)).p_month;
      if (name === 'revenue_month') return Response.json(selected === oldMonth ? historic : detail);
      return Response.json({ ...answers.revenue_overview as object, month: selected, rows: selected === oldMonth ? [historic] : [] });
    }
    if (name && name in answers) return Response.json(answers[name]);
    console.warn('Missing QA response', name);
    return Response.json({ message: 'not-found', details: `Нет тестовых данных для ${name}` }, { status: 400 });
  }
  if (name === 'partner') return Response.json([partner]);
  if (firstOpening && name === 'location') return Response.json([]);
  if (name === 'location') return planFixture(name, {}, emptyStaffHome) ?? Response.json(qaParams.get('access')==='filled'?[location,teamLocation]:[location]);
  if (name === 'currency') return Response.json([{ code: 'RUB', minor_unit: 2 }]);
  if (name === 'country') return Response.json([{ code: 'RU', name: 'Россия', default_currency: 'RUB' }]);
  const draftPreview = qaParams.get('kb-draft') === '1';
  const mayEditKnowledge = me.assignments.some(assignment => assignment.permissions.includes('kb.edit'));
  if (name === 'article') {
    if (draftPreview) return Response.json(mayEditKnowledge ? [{ ...articles[0], status: 'draft', published_revision_id: null }] : []);
    return Response.json([{ ...articles[0], slug: 'qa', published_revision_id: 'qa-revision', published: { ...articles[0], rev_no: 1 }, revision: 1, tags: [] }]);
  }
  if (name === 'article_revision') {
    if (draftPreview) return Response.json(mayEditKnowledge ? [{ id: 'qa-draft', article_id: 'qa-article', title: 'Вымышленный черновик', status: 'draft' }] : []);
    const revision = { id: 'qa-revision', article_id: 'qa-article', rev_no: 1, title: articles[0].title, summary: 'Проверка статьи', body: '## Заголовок\n\n' + 'Тест длинной строки и содержания. '.repeat(50) + '\n\nhttps://www.youtube.com/watch?v=5CZntWrxKl8', status: 'published', published_at: '2026-11-04T12:00:00Z' };
    return Response.json([revision]);
  }
  if (name === 'kb_section') return Response.json(launchStage ? [section, ...launchSections] : [section]);
  return Response.json([]);
};
function locationOrigin() { return window.location.origin; }
const textScale = new URLSearchParams(window.location.search).get('text');
if (textScale === '200') {
  const root = document.documentElement, styles = getComputedStyle(root);
  const sizes = ['--fs-xs', '--fs-s', '--fs', '--fs-l', '--fs-xl', '--fs-2xl'].map(key => [key, parseFloat(styles.getPropertyValue(key)) * 2] as const);
  sizes.forEach(([key, value]) => root.style.setProperty(key, `${value}px`));
}
startViewport();
if(qaParams.get('scene')==='queue') {
  await opQueue.add({userId:uid,clientOpId:'00000000-0000-4000-8000-000000000020',kind:'revenue_total_set',
    payload:{operation:'00000000-0000-4000-8000-000000000020',location:'00000000-0000-4000-8000-000000000030',day:'2026-11-11',total:'12300',expected_version:'empty',comment:null},
    createdAt:'2026-11-12T10:00:00Z',attempts:1,lastError:'Сверьте суммы с актуальным днём перед повторным вводом.',lastErrorCode:'version-conflict'});
}
createRoot(document.getElementById('root')!).render(<App />);

// Open real controls for responsive form measurements; no production data is used.
if(qaParams.get('scene')){
 if(qaParams.get('scene')==='queue'){
  let stage=0;
  const timer=setInterval(()=>{
   const button=stage===0?document.querySelector<HTMLButtonElement>('[aria-label="Профиль"]'):document.querySelector<HTMLButtonElement>('[data-local-work]');
   if (button) { button.click(); stage++; }
   if (stage === 2) {
     const recovery = document.querySelector<HTMLDetailsElement>('dialog[open] .queue-recovery');
     if (recovery) { recovery.open = true; clearInterval(timer); }
   }
  },50);setTimeout(()=>clearInterval(timer),10_000);
 }else if(qaParams.get('scene')!.startsWith('lead-')){
  const scene=qaParams.get('scene');let stage=0;
  const timer=setInterval(()=>{
   const buttons=[...document.querySelectorAll('button')];
   if(stage===0){const b=scene==='lead-restore'?buttons.find(b=>b.textContent?.trim()==='Корзина'):document.querySelector<HTMLButtonElement>('.lead-open');if(b){b.click();stage++;}}
   else if(stage===1&&scene!=='lead-edit'){
    const b=buttons.find(b=>b.textContent?.trim()===(scene==='lead-restore'?'Восстановить':'Удалить заявку'));if(b){b.click();clearInterval(timer);}
   }else clearInterval(timer);
  },50);setTimeout(()=>clearInterval(timer),10_000);
 }else{
 const resolving=qaParams.get('scene')==='resolve';
 const desired=qaParams.get('scene')==='close'?'Внести выручку':'Разобрать';
 const timer=setInterval(()=>{
  const buttons=[...document.querySelectorAll('button')];
  const section=resolving&&buttons.find(b=>b.textContent?.trim()==='Смены и начисления'&&b.getAttribute('aria-pressed')==='false');
  if(section){section.click();return;}
  const button=buttons.find(b=>b.textContent?.trim()===desired);
  if(button){clearInterval(timer);button.click();}
 },50);
 setTimeout(()=>clearInterval(timer),10000);
 }
}
