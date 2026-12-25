import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, BookOpen, Check, ChevronRight, MessageCircle, Package } from 'lucide-react';
import './launch-checklist.css';
import { steps, useOpeningPages } from './useOpeningPages';
import { OpeningProducts, ProjectContractors, useCatalogProgress } from './OpeningProducts';
import { useLocale } from '../../platform/locale';
import { command, toAppError } from '../../platform/backend';
import { ActionError, Card, Checkbox, DataState, PageHeader } from '../../ui';
import { useSession } from '../../platform/session';
import { openingKey, type Opening } from './openings';
import { sections } from '../knowledge/api';
import { formatDate } from '../../platform/dates';
import { deadlineKeys, ManagerPlan, PlanDate, type Plan } from './OpeningPlan';

const tasks = {
  location_requirements: ['Проверьте, поместится ли островок и разрешён ли монтаж', 'Stand ölçülerini ve kurulum iznini kontrol edin'],
  location_options: ['Соберите варианты площадок', 'Yer seçeneklerini toplayın'],
  location_review: ['Обсудите варианты с менеджером', 'Seçenekleri yöneticiyle görüşün'],
  island_brief: ['Передайте подрядчику данные площадки', 'Yer bilgilerini yükleniciye iletin'],
  island_design: ['Согласуйте проект островка', 'Stand projesini onaylayın'],
  island_installed: ['Примите готовый островок после монтажа', 'Montajdan sonra standı teslim alın'],
  launch_learning: ['Изучите материалы по открытию', 'Açılış içeriklerini inceleyin'],
  team_ready: ['Определите, кто выйдет в первую смену', 'İlk vardiyada kimin çalışacağını belirleyin'],
} as const;
type TaskId = keyof typeof tasks;
type Stage = 'contract_signed' | 'location_search' | 'opening_preparation';
export type Launch = { stage: Stage; completed_task_ids: readonly TaskId[]; cycle?: number; plan?: Plan | null };

const groups = [
  { title: ['Выбор места', 'Yer seçimi'], slug: 'zapusk-podgotovka', ids: ['location_requirements', 'location_options', 'location_review'],
    text: ['До аренды сверьте эскиз с планом места. Уточните у ТЦ допустимые размеры, подключение электричества и условия монтажа.',
      'Kiralamadan önce taslağı yer planıyla karşılaştırın. AVM ile izin verilen ölçüleri, elektrik bağlantısını ve montaj koşullarını görüşün.'] },
  { title: ['Проект и монтаж', 'Proje ve montaj'], slug: 'zapusk-podgotovka', ids: ['island_brief', 'island_design', 'island_installed'] },
  { title: ['Закупка материалов и инструментов', 'Malzeme ve alet alımı'], slug: 'zakupki', ids: [] },
  { title: ['Команда и обучение', 'Ekip ve eğitim'], slug: 'komanda', ids: ['launch_learning', 'team_ready'] },
] as const;
const launchQueryKey = (partner?: string | null) => ['partner-launch', partner] as const;
export function usePartnerLaunch(partner?: string | null) {
  return useQuery({ queryKey: launchQueryKey(partner), enabled: Boolean(partner), staleTime: 0, refetchInterval: q => q.state.data ? 60_000 : false,
    queryFn: () => command<Launch | null>('partner_launch_get', { partner }) });
}

function TaskList({ ids, completed, disabled, onChange }: {
  ids: readonly TaskId[]; completed: Set<TaskId>; disabled?: boolean; onChange?: (task: TaskId, completed: boolean) => void;
}) {
  const { t } = useLocale();
  return <fieldset aria-label={t('Задачи этапа', 'Aşama görevleri')} disabled={disabled || !onChange} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
    {ids.map(id => <Checkbox key={id} label={<span style={{ overflowWrap: 'anywhere' }}>{t(tasks[id][0], tasks[id][1])}</span>}
      checked={completed.has(id)} onChange={checked => onChange?.(id, checked)} />)}
  </fieldset>;
}

// These sections group existing tasks. Only the manager changes the server stage.
export function LaunchPath({ partner, launch, request, firstPoint, tabs }: {
  tabs?: ReactNode;
  partner: string; launch?: Launch | null; request?: Opening; firstPoint: boolean;
}) {
  const { t, locale } = useLocale();
  const { can } = useSession();
  const client = useQueryClient();
  const project = request ?? launch;
  const pages = useOpeningPages(project);
  const stage = project?.stage;
  const available = groups.flatMap(group => [...group.ids]);
  const completed = new Set(project?.completed_task_ids);
  const {purchase,contractors,loaded} = useCatalogProgress(partner,pages.step ? null : project);
  const allDone = purchase.total > 0 && purchase.ready === purchase.total &&
    contractors.ready === contractors.total && available.every(id => completed.has(id));
  const kbSections = useQuery({ queryKey: ['kb', 'sections'], queryFn: sections, enabled: !!pages.step && can('kb.read') });
  const path: { title: string; slug: string; ids: readonly TaskId[]; text?: string }[] = [
    {
      title: firstPoint ? t('Договор', 'Sözleşme') : request ? t('Заявка на точку', 'Şube talebi') : t('Повторный запуск', 'Yeniden açılış'),
      slug: firstPoint ? 'dogovor-territoriya' : 'zapusk-podgotovka', ids: [],
      text: firstPoint ? t('Здесь можно сверить условия работы с менеджером.', 'Çalışma koşullarını yöneticiyle görüşebilirsiniz.')
        : request ? t('Менеджер видит заявку и ваши отметки.', 'Yönetici talebinizi ve ilerlemenizi görür.')
          : t('Обсудите с менеджером, что потребуется для повторного запуска.', 'Yeniden açılış için gerekenleri yöneticiyle görüşün.'),
    },
    ...groups.map(group => ({ title: t(group.title[0], group.title[1]), slug: group.slug, ids: group.ids,
      text: 'text' in group ? t(group.text[0], group.text[1]) : undefined })),
    {
      title: t('Открытие точки', 'Şube açılışı'), slug: 'upravlenie-tochkoy', ids: [],
      text: t('Согласуйте дату с менеджером. После подтверждения открытия на главной появится выручка этой точки.',
        'Tarihi yöneticiyle netleştirin. Açılış onaylanınca ana sayfada bu şubenin cirosu görünecek.'),
    },
  ];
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
    return <ProjectContractors partner={partner} project={project} pages={pages} />;
  if (pages.category && project) return <OpeningProducts partner={partner} project={project} pages={pages} />;
  if (pages.step) {
    const index = steps.indexOf(pages.step);
    const {title,slug,ids,text} = path[index];
    const field = deadlineKeys[index - 1];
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
        {text && <p>{text}</p>}
        {index === 0 && request?.note && <p>{request.note}</p>}
        {index === 0 && request?.additional && <p>{request.plan?.fee_paid
          ? t('Паушальный взнос оплачен', 'Giriş bedeli ödendi')
          : t('Паушальный взнос · оплата не подтверждена', 'Giriş bedeli · ödeme onaylanmadı')}</p>}
        {slug === 'zakupki' && project && <OpeningProducts pages={pages} partner={partner} project={project} />}
        {!!ids.length && <TaskList ids={ids} completed={completed} disabled={!project || change.isPending}
          onChange={(task, checked) => change.mutate({ task, completed: checked })} />}
        {field === 'island' && project && <ProjectContractors pages={pages} partner={partner} project={project} />}
        {deadline && <p>{t('Срок этапа','Aşama tarihi')} · {formatDate(deadline,locale)}</p>}
        {pages.step === 'finish' && project && <PlanDate partner={partner} project={project} />}
        {field && project && <PlanDate partner={partner} project={project} field={field} title={title} />}
        <div className="launch-links">
          {can('kb.read') && <Link className="link-btn" to={section ? `/kb/s/${section.id}` : '/kb?path=start'}>
            <BookOpen size={16} aria-hidden />{t('Материалы по этапу', 'Aşama içerikleri')}
          </Link>}
          {slug === 'zakupki' && can('procurement.order') && <Link className="link-btn" to="/order">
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
    <Card className="launch-path" bodyless>
      <ol aria-label={t('Путь до открытия', 'Açılış planı')}>
        {path.map(({ title, ids }, index) => {
          const field = deadlineKeys[index - 1];
          const deadline = field && project?.plan?.deadlines[field];
          const isPurchase = field === 'purchase';
          const isProject = field === 'island';
          const total = isPurchase ? purchase.total : ids.length + (isProject ? contractors.total : 0);
          const count = isPurchase ? purchase.ready :
            ids.filter(id => completed.has(id)).length + (isProject ? contractors.ready : 0);
          const done = index === 0 ? !!stage : total > 0 && count === total && (!isProject || loaded);
          const current = !done && (count > 0 || (index === 0 && !stage) || (index === 1 && !count && !!stage && stage !== 'opening_preparation'));
          const status = (isPurchase ? total > 0 : count > 0 && !done && (!isProject || loaded)) ? t(`${count} из ${total}`, `${count}/${total}`) : '';
          return <li key={steps[index]} data-current={current} data-done={done}>
            <Link className="launch-step" {...pages.stepLink(steps[index])}>
              <span className="launch-number">{done ? <><Check size={16} aria-hidden /><span className="sr-only">{t('Готово', 'Tamamlandı')}</span></> : index + 1}</span>
              <span className="launch-label">{title}{status && <small>{status}</small>}{deadline && <small>{formatDate(deadline,locale)}</small>}</span>
              <ChevronRight size={17} aria-hidden />
            </Link>
          </li>;
        })}
      </ol>
    </Card>
    {can('kb.read') && <div className="launch-links">
      <Link className="link-btn" to="/kb/questions"><MessageCircle size={16} aria-hidden />{t('Написать менеджеру', 'Yöneticiye yaz')}</Link>
    </div>}
  </>;
}

export function OpeningProgress({ partner, project, title }: { partner:string; project: Opening | Launch; title:string }) {
  const [open,setOpen] = useState(false);
  const { t } = useLocale();
  const completed = new Set(project.completed_task_ids);
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {groups.map(({ids,title}, index) => {
      const deadline = project.plan?.deadlines[deadlineKeys[index]];
      return <div key={index}>
        <strong>{t(title[0], title[1])}{deadline && ' · ' + formatDate(deadline)}</strong>
        {deadlineKeys[index] === 'purchase' && open && <OpeningProducts partner={partner} project={project} preview />}
        {!!ids.length && <TaskList ids={ids} completed={completed} />}
        {deadlineKeys[index] === 'island' && open && <ProjectContractors partner={partner} project={project} preview />}
      </div>;
    })}
  </details>;
}

export function PartnerLaunchPreview({ partner }: { partner: string }) {
  const { t } = useLocale();
  const query = usePartnerLaunch(partner);
  if (query.isLoading || query.data === null) return null;
  return <Card className="partner-launch-preview">
    <DataState query={query}>{launch => launch && <>
      <ManagerPlan partner={partner} project={launch} />
      <OpeningProgress title={t('План подготовки', 'Hazırlık planı')} partner={partner} project={launch} />
    </>}</DataState>
  </Card>;
}
