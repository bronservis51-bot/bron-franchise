import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, BookOpen, Check, ChevronRight, MessageCircle, Package } from 'lucide-react';
import './launch-checklist.css';
import { useOpeningPages } from './useOpeningPages';
import { OpeningProducts, ProjectContractors, useCatalogProgress } from './OpeningProducts';
import { useLocale } from '../../platform/locale';
import { command, toAppError } from '../../platform/backend';
import { ActionError, Card, Checkbox, DataState, PageHeader, Tabs } from '../../ui';
import { useSession } from '../../platform/session';
import { openingKey, type Opening } from './openings';
import { sections } from '../knowledge/api';
import { formatDate } from '../../platform/dates';
import { ManagerPlan, PlanDate, type Plan } from './OpeningPlan';
import { outlineScope, useOutline, visibleSteps, type Outline, type Task } from './openingOutline';
import { OpeningBoard, openingStages, useOpeningView, workStages } from './OpeningBoard';
import { OutlineButton } from './OutlineEditor';

type TaskId = string;
type Stage = 'contract_signed' | 'location_search' | 'opening_preparation';
export type Launch = { stage: Stage; completed_task_ids: readonly string[]; cycle?: number; plan?: Plan | null };

const launchQueryKey = (partner?: string | null) => ['partner-launch', partner] as const;
export function usePartnerLaunch(partner?: string | null) {
  return useQuery({ queryKey: launchQueryKey(partner), enabled: Boolean(partner), staleTime: 0, refetchInterval: q => q.state.data ? 60_000 : false,
    queryFn: () => command<Launch | null>('partner_launch_get', { partner }) });
}

function TaskList({ tasks, completed, disabled, onChange }: {
  tasks: Task[]; completed: Set<TaskId>; disabled?: boolean; onChange?: (task: TaskId, completed: boolean) => void;
}) {
  const { t } = useLocale();
  return <fieldset aria-label={t('Задачи этапа', 'Aşama görevleri')} disabled={disabled || !onChange} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
    {tasks.map(({id,title}) => <Checkbox key={id} label={<span style={{ overflowWrap: 'anywhere' }}>{title}</span>}
      checked={completed.has(id)} onChange={checked => onChange?.(id, checked)} />)}
  </fieldset>;
}

// These sections group existing tasks. Only the manager changes the server stage.
type PathProps = {
  tabs?: ReactNode; partner: string; launch?: Launch | null; request?: Opening; firstPoint: boolean;
};
export function LaunchPath(props:PathProps) {
  const query = useOutline(outlineScope(props.partner,props.request ?? props.launch));
  return <>
    {!query.data && props.tabs}
    <DataState query={query}>{outline=><PathBody {...props} outline={outline} />}</DataState>
  </>;
}

function PathBody({partner,launch,request,firstPoint,tabs,outline}:PathProps & {outline:Outline}) {
  const { t, locale } = useLocale();
  const { can,me } = useSession();
  const client = useQueryClient();
  const project = request ?? launch;
  const path = visibleSteps(outline,firstPoint,!!request,t);
  const pages = useOpeningPages(project,path.map(s=>s.id));
  const stage = project?.stage;
  const completed = new Set(project?.completed_task_ids);
  const view = useOpeningView(JSON.stringify(['opening-focus',me?.user.id,partner,request?.id,project?.cycle??0]));
  const catalog = useCatalogProgress(partner,pages.step ? null : project);
  const stages = openingStages(path,project,catalog);
  const work = workStages(stages);
  const allDone = work.length>0 && work.every(row=>row.done);
  const kbSections = useQuery({ queryKey: ['kb', 'sections'], queryFn: sections, enabled: !!pages.step && can('kb.read') });
  const change = useMutation({
    networkMode: 'always',
    mutationFn: async ({ task, completed }: { task: TaskId; completed: boolean }) => {
      if (request) {
        await command('opening_task', { partner, request: request.id, revision: request.revision, task, completed });
        return;
      }
      if (!launch) return;
      return command<Launch | null>('partner_launch_task_set_checked', { partner, task, completed, cycle: launch.cycle ?? 0 });
    },
    onSuccess: data => {
      if (request) return client.invalidateQueries({ queryKey: openingKey(partner) });
      if (!launch || data === undefined) return;
      client.setQueryData<Launch | null>(launchQueryKey(partner), current =>
        current?.stage === launch.stage && (current.cycle ?? 0) === (launch.cycle ?? 0) ? data : current);
      void client.invalidateQueries({ queryKey: launchQueryKey(partner) });
    },
    onError: error => {
      if (request) return client.invalidateQueries({ queryKey: openingKey(partner) });
      const { code } = toAppError(error);
      if (code === 'validation' || code === 'version-conflict' || code === 'unauthenticated' || code === 'forbidden' || code === 'not-found') {
        void client.invalidateQueries({ queryKey: launchQueryKey(partner) });
      }
    },
  });
  const point = request ? [request.city, request.place].filter(Boolean).join(' · ') : t('Подготовка к открытию', 'Açılışa hazırlık');
  if (pages.step === 'island' && pages.product && project)
    return <ProjectContractors partner={partner} project={project} pages={pages} stageTitle={path.find(s=>s.id==='island')?.title} />;
  if (pages.category && project) return <OpeningProducts partner={partner} project={project} pages={pages} />;
  if (pages.step) {
    const {title,slug,tasks,text,links,id} = path.find(step=>step.id===pages.step)!;
    const field = id==='start' || id==='finish' ? undefined : id;
    const deadline = field && project?.plan?.deadlines[field];
    const section = kbSections.data?.find(item => item.slug === slug);
    return <>
      <button type="button" className="link-btn" id="opening-back" onClick={pages.back}>
        <ArrowLeft size={18} aria-hidden />{t('К этапам','Aşamalara dön')}
      </button>
      <PageHeader title={title} sub={point} />
      <ActionError error={change.error} />
      <Card className="launch-detail">
        {field === 'location' && project?.plan?.site_brief && <p style={{whiteSpace:'pre-line'}}>
          <strong>{t('Островок и монтаж', 'Stand ve montaj')}</strong><br />{project.plan.site_brief}
        </p>}
        {text && <p style={{whiteSpace:'pre-line'}}>{text}</p>}
        {links.length>0 && <div className="outline-links">{links.map((url,i)=>
          <a key={i} href={url} target="_blank" rel="noopener noreferrer">{t('Материал','İçerik')} {i+1} · {new URL(url).hostname}</a>)}</div>}
        {id === 'start' && request?.note && <p>{request.note}</p>}
        {id === 'start' && request?.additional && <p>{request.plan?.fee_paid
          ? t('Паушальный взнос оплачен', 'Giriş bedeli ödendi')
          : t('Паушальный взнос · оплата не подтверждена', 'Giriş bedeli · ödeme onaylanmadı')}</p>}
        {id === 'purchase' && project && <OpeningProducts pages={pages} partner={partner} project={project} />}
        {!!tasks.length && <TaskList tasks={tasks} completed={completed} disabled={!project || change.isPending}
          onChange={(task, checked) => change.mutate({ task, completed: checked })} />}
        {field === 'island' && project && <ProjectContractors pages={pages} partner={partner} project={project} />}
        {deadline && <p>{t('Срок этапа','Aşama tarihi')} · {formatDate(deadline,locale)}</p>}
        {pages.step === 'finish' && project && <PlanDate partner={partner} project={project} />}
        {field && project && <PlanDate partner={partner} project={project} field={field} title={title} key={id} />}
        <div className="launch-links">
          {slug && can('kb.read') && <Link className="link-btn" to={section ? `/kb/s/${section.id}` : '/kb?path=start'}>
            <BookOpen size={16} aria-hidden />{t('Материалы по этапу', 'Aşama içerikleri')}
          </Link>}
          {id === 'purchase' && can('procurement.order') && <Link className="link-btn" to="/order">
            <Package size={16} aria-hidden />{t('Каталог и заказ', 'Katalog ve sipariş')}
          </Link>}
        </div>
      </Card>
    </>;
  }
  return <>
    {tabs}
    <PageHeader title={point} />
    {!stage && <p className="launch-intro">{request
      ? t('Заявка у менеджера. Можно заниматься несколькими этапами сразу.', 'Talep yöneticide. Birden fazla aşamada aynı anda çalışabilirsiniz.')
      : t('Если вы уже обсуждали точку, напишите менеджеру. Чтобы подать заявку, нажмите «+».', 'Şubeyi zaten görüştüyseniz yöneticiye yazın. Talep için “+” düğmesine dokunun.')}</p>}
    {project && <PlanDate partner={partner} project={project} />}
    {project && allDone && <p role="status">{t('Подготовка отмечена. Сообщите менеджеру о фактическом открытии.', 'Hazırlık tamamlandı. Gerçek açılışı yöneticiye bildirin.')}</p>}
    <ActionError error={change.error} />
    {project && <div className="opening-nav">
      <Tabs value={view.section} onChange={view.setSection} label={t('Подготовка точки','Şube hazırlığı')} tabs={[
        {id:'island',label:t('Островок','Stand')},
        {id:'steps',label:t('Все этапы','Tüm aşamalar')},
        {id:'calendar',label:t('Календарь','Takvim')},
      ]}/>
    </div>}
    {project && view.section!=='steps' ? <OpeningBoard partner={partner} project={project} pages={pages}
      view={view} catalog={catalog} stages={stages} allDone={allDone} busy={change.isPending}
      onTask={(task,checked)=>change.mutate({task,completed:checked})}/> :
    <Card className="launch-path" bodyless>
      <ol aria-label={t('Путь до открытия', 'Açılış planı')}>
        {stages.map(({step:{id,title},date:deadline,entries,count,known,done:checked}, index) => {
          const total=entries.length;
          const done=checked || (id==='start' && !total && !!stage);
          const held=!done && total>0 && view.held.includes(id);
          const current = !done && (count>0 || (id==='start' && !stage) || (id==='location' && !!stage && stage!=='opening_preparation'));
          const status = known && (id==='purchase' ? total>0 : count>0 && !done) ? t(`${count} из ${total}`, `${count}/${total}`) : '';
          return <li key={id} data-current={current} data-done={done}>
            <Link className="launch-step" {...pages.stepLink(id)}>
              <span className="launch-number">{done ? <><Check size={16} aria-hidden /><span className="sr-only">{t('Готово', 'Tamamlandı')}</span></> : index + 1}</span>
              <span className="launch-label">{title}{held && <small>{t('Отложено','Ertelendi')}</small>}{status && <small>{status}</small>}{deadline && <small>{formatDate(deadline,locale)}</small>}</span>
              <ChevronRight size={17} aria-hidden />
            </Link>
          </li>;
        })}
      </ol>
    </Card>}
    {can('kb.read') && <div className="launch-links">
      <Link className="link-btn" to="/kb/questions"><MessageCircle size={16} aria-hidden />{t('Написать менеджеру', 'Yöneticiye yaz')}</Link>
    </div>}
  </>;
}

export function OpeningProgress({ partner, project, title, partnerName }: { partner:string; project: Opening | Launch; title:string; partnerName?:string }) {
  const [open,setOpen] = useState(false);
  const { t } = useLocale();
  const completed = new Set(project.completed_task_ids);
  const scope = outlineScope(partner,project);
  const query = useOutline(scope,open);
  const request = 'id' in project;
  const first = request ? !project.additional : !project.cycle;
  return <>
    <OutlineButton key={JSON.stringify(scope)} scope={scope} completed={project.completed_task_ids}
      variant={first ? 'first' : request ? 'additional' : 'repeat'}
      point={request ? [project.city,project.place].filter(Boolean).join(' · ') : partnerName ?? title} />
    <details onToggle={event=>setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open && <DataState query={query}>{outline=>visibleSteps(outline,first,request,t).map(({id,tasks,title,text,links}) => {
        const deadline = project.plan?.deadlines[id];
        return <div key={id} className="outline-preview">
          <strong>{title}{deadline && ' · ' + formatDate(deadline)}</strong>
          {text && <p>{text}</p>}
          {links.map((url,i)=><a key={i} href={url} target="_blank" rel="noopener noreferrer">{url}</a>)}
          {!!tasks.length && <TaskList tasks={tasks} completed={completed} />}
          {id==='purchase' && <OpeningProducts partner={partner} project={project} preview />}
          {id==='island' && <ProjectContractors partner={partner} project={project} preview />}
          {id!=='start' && id!=='finish' && <PlanDate partner={partner} project={project} field={id} title={title} key={id} />}
        </div>;
      })}</DataState>}
    </details>
  </>;
}

export function PartnerLaunchPreview({ partner, partnerName }: { partner: string; partnerName:string }) {
  const { t } = useLocale();
  const query = usePartnerLaunch(partner);
  if (query.isLoading || query.data === null) return null;
  return <Card className="partner-launch-preview">
    <DataState query={query}>{launch => launch && <>
      <ManagerPlan partner={partner} project={launch} />
      <OpeningProgress title={t('План подготовки', 'Hazırlık planı')} partner={partner} partnerName={partnerName} project={launch} />
    </>}</DataState>
  </Card>;
}
