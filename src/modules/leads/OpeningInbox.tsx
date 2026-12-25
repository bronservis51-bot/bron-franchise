import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Hammer, Package } from 'lucide-react';
import { command } from '../../platform/backend';
import { formatDate, formatDateTime } from '../../platform/dates';
import { DataState, Input, PageHeader } from '../../ui';
import { PARTNER_PREPARATION } from '../../ui/status';
import { OpeningCard } from '../manager/OpeningRequests';
import { useOpenings } from '../revenue/openings';
import { openingActionKey } from '../revenue/OpeningPlan';
import { OutlineButton } from '../revenue/OutlineEditor';
import { ProductCatalog, ProjectCatalog } from '../revenue/OpeningProducts';

type Row = {
  id: string; partner_id: string; partner_name: string; city: string; place: string;
  stage: string | null; created_at: string; location_id: string | null; proposed: string | null; agreed: string | null;
};

const root = '/leads?tab=openings';
const filters = { active: 'Все текущие', fresh: 'Новые', progress: 'В работе', opened: 'Открытые' };
const status = (row: Row) => row.location_id ? 'opened' : row.stage ? 'progress' : 'fresh';
const point = (row: Row) => '/partners/' + row.partner_id + '?location=' + row.location_id;

export function useOpeningInbox() {
  return useQuery({
    queryKey: [...openingActionKey, 'inbox'], refetchInterval: 60_000, staleTime: 0,
    queryFn: () => command<Row[]>('manager_opening_requests'),
  });
}

function Detail({ row }: { row: Row }) {
  const navigate = useNavigate();
  const query = useOpenings(row.location_id ? undefined : row.partner_id);
  if (row.location_id) return <Link to={point(row)}>Точка открыта · Перейти к точке</Link>;
  return <DataState query={query}>{({ requests }) => {
    const request = requests.find(r => r.id === row.id);
    return request ? <>
      <Link to={'/partners/' + row.partner_id}>{row.partner_name}</Link>
      <OpeningCard key={request.id + request.stage} partner={row.partner_id} request={request} focused={false}
        onSaved={id => navigate(point({ ...row, location_id: id }), {replace:true})} />
    </> : <p>Заявка больше не в работе.</p>;
  }}</DataState>;
}

export function OpeningInbox({query, tabs}: {query: ReturnType<typeof useOpeningInbox>; tabs: React.ReactNode}) {
  const [params, setParams] = useSearchParams();
  const [search,setSearch] = useState('');
  const selected = params.get('opening');
  const project = params.has('contractors');
  const catalog = project || params.has('products');
  const filter = params.get('filter') || 'active';
  const base = root + (filter === 'active' ? '' : '&filter=' + filter);
  const matches = (query.data ?? []).filter(r => [r.city,r.place,r.partner_name].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const visible = matches.filter(r => filter === 'active' ? !r.location_id : status(r) === filter);
  return <div className="leads-workspace opening-inbox">
    <PageHeader title="Заявки" />
    {tabs}
    <div className="inbox-tools">
      {(selected || catalog) && <Link className="back-link" to={base}><ArrowLeft size={16} aria-hidden />К списку заявок</Link>}
      {!catalog && !selected && <OutlineButton />}
      {!catalog && !selected && <Link className="btn" to={base + '&contractors=1'}><Hammer size={17} aria-hidden />Проект и монтаж</Link>}
      {!catalog && !selected && <Link className="btn" to={base + '&products=1'}><Package size={17} aria-hidden />Список закупки</Link>}
    </div>
    {project ? <ProjectCatalog /> : catalog ? <ProductCatalog /> : <DataState query={query}>{rows => {
      const row = rows.find(r => r.id === selected);
      if (selected) return row ? <Detail row={row} /> : <p>Заявка недоступна.</p>;
      return <>
        <Input type="search" aria-label="Поиск по заявкам на открытие" placeholder="Франчайзи, город или ТЦ"
          value={search} onChange={event => setSearch(event.target.value)} />
        <div className="inbox-tools">{Object.entries(filters).map(([id,label]) =>
          <button key={id} type="button" className="chip" aria-pressed={id === filter}
            onClick={() => setParams({tab:'openings',filter:id},{replace:true})}>{label} · {matches.filter(r => id === 'active' ? !r.location_id : status(r) === id).length}</button>
        )}</div>
        {!visible.length && <p className="faint" role="status">{rows.length ? 'По этим условиям заявок нет.' : 'Заявок на открытие пока нет.'}</p>}
        {visible.map(r => <Link className="card inbox-item" key={r.id} to={r.location_id ? point(r) : base + '&opening=' + r.id}>
          <div>
            <span className="faint">{formatDateTime(r.created_at)}</span>
            <strong>{[r.city,r.place].filter(Boolean).join(' · ')}</strong>
            <span>{r.partner_name}</span>
            <b>{r.location_id ? 'Точка открыта' : r.stage ? PARTNER_PREPARATION[r.stage]?.[0] : 'Новая заявка'}</b>
            {!r.location_id && r.proposed && <span>Согласовать дату · {formatDate(r.proposed)}</span>}
            {!r.location_id && r.agreed && <span>Согласовано · {formatDate(r.agreed)}</span>}
          </div><ChevronRight size={18} aria-hidden />
        </Link>)}
      </>;
    }}</DataState>}
  </div>;
}
