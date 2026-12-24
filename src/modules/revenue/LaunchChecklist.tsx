import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowUpRight, BookOpen, ClipboardCheck, MessageCircle, Package } from 'lucide-react';
import './launch-checklist.css';
import { useLocale } from '../../platform/locale';
import { command, toAppError } from '../../platform/backend';
import { ActionError, Button, Card, Checkbox, DataState, PageHeader } from '../../ui';
import { PARTNER_PREPARATION } from '../../ui/status';
import { openingKey, type Opening } from './openings';
import { sections } from '../knowledge/api';

const finished = {
  location_requirements: ['Требования понятны', 'Koşulları anladım'],
  location_options: ['Варианты собраны', 'Seçenekler hazır'],
  location_review: ['Обсудили с менеджером', 'Yöneticiyle görüştük'],
  island_brief: ['Данные переданы', 'Bilgiler iletildi'],
  island_design: ['Проект готов', 'Proje hazır'],
  purchase_list: ['Список готов', 'Liste hazır'],
  launch_learning: ['Материалы изучены', 'İçerikler incelendi'],
} as const;

const tasks = {
  location_requirements: { title: ['Уточните, какое место подойдёт', 'Mağaza yeri gerekliliklerini öğren'] as const, description: ['Узнайте у менеджера, на что смотреть при выборе площадки и какие данные собрать по каждому варианту.', 'Seçim ölçütlerini franchise yöneticinizle teyit edin.'] as const },
  location_options: { title: ['Соберите варианты площадок', 'Mağaza yeri seçeneklerini topla'] as const, description: ['Подготовьте названия или адреса площадок для обсуждения.', 'Görüşmek için yerlerin adlarını veya adreslerini hazırlayın.'] as const },
  location_review: { title: ['Обсудите варианты с менеджером', 'Seçenekleri yöneticiyle görüş'] as const, description: ['Передайте варианты и уточните, какой из них проверить дальше.', 'Seçenekleri iletin ve hangisinin önce inceleneceğini sorun.'] as const },
  island_brief: { title: ['Соберите данные для проекта островка', 'Stand projesi için bilgi topla'] as const, description: ['Передайте проектировщику известные параметры площадки.', 'Yerin bilinen ölçülerini tasarımcıya bildirin.'] as const },
  island_design: { title: ['Подготовьте проект островка', 'Stand projesini hazırla'] as const, description: ['Обсудите макет и внесите согласованные правки.', 'Çizimi görüşün ve kararlaştırılan değişiklikleri uygulayın.'] as const },
  purchase_list: { title: ['Составьте список для закупки', 'Alışveriş listesi hazırla'] as const, description: ['Сверьте плёнки, расходные материалы для оклейки и оборудование. Уточните состав заказа у менеджера.', 'Film, kaplama sarf malzemesi ve ekipmanı kontrol edin. Sipariş içeriğini yöneticinizle teyit edin.'] as const },
  launch_learning: { title: ['Изучите материалы по открытию', 'Açılış içeriklerini incele'] as const, description: ['Откройте материалы по запуску в базе знаний.', 'Bilgi bankasında açılış içeriklerini açın.'] as const },
};

type TaskId = keyof typeof tasks;
type Stage = 'contract_signed' | 'location_search' | 'opening_preparation';
export type Launch = { stage: Stage; completed_task_ids: TaskId[]; cycle?: number };

const searchTasks: TaskId[] = ['location_requirements', 'location_options', 'location_review', 'launch_learning'];
const openingTasks: TaskId[] = ['island_brief', 'island_design', 'purchase_list', 'launch_learning'];
const tasksForStage = (stage: Stage) => stage === 'opening_preparation' ? openingTasks : searchTasks;
const launchQueryKey = (partner?: string | null) => ['partner-launch', partner] as const;
const kbSearch = (query: string) => `/kb?q=${encodeURIComponent(query)}`;
const stageTranslation = { contract_signed: 'Sözleşme imzalandı', location_search: 'Mağaza yeri arama', opening_preparation: 'Açılışa hazırlık' };

export function LaunchNotScheduled({ request }: { request?: Opening }) {
  const { t } = useLocale();
  return <>
    <PageHeader title={request ? t('Заявка у менеджера', 'Talep yöneticide') : t('Подготовка к открытию', 'Açılışa hazırlık')} />
    <Card title={request ? [request.city, request.place].filter(Boolean).join(' · ') : t('С чего начать', 'Nereden başlamalı?')}>
      {request?.note && <p>{request.note}</p>}
      <p>{request
        ? t('Менеджер укажет этап подготовки. Здесь появится ваш следующий шаг.', 'Yönetici hazırlık aşamasını belirlediğinde sonraki adımı burada göreceksiniz.')
        : t('Нажмите «+» и укажите город. Менеджер получит заявку и подскажет, с чего начать. Если вы уже обсуждали точку, напишите ему.', '“+” düğmesine dokunup şehri girin. Yönetici ilk adımı belirleyecek. Şubeyi zaten görüştüyseniz yöneticiye yazın.')}</p>
      <LaunchLinks />
    </Card>
  </>;
}

function LaunchLinks({ materials = '/kb?path=start', orders = false, hideContact = false }: {
  materials?: string; orders?: boolean; hideContact?: boolean;
}) {
  const { t } = useLocale();
  return <div className="launch-links">
    <Link className="link-btn" to={materials}><BookOpen size={16} aria-hidden />{t('Материалы по открытию', 'Açılış içerikleri')}</Link>
    {orders && <Link className="link-btn" to="/order"><Package size={16} aria-hidden />{t('Каталог и заказ', 'Katalog ve sipariş')}</Link>}
    {!hideContact && <Link className="link-btn" to="/kb/questions"><MessageCircle size={16} aria-hidden />{t('Написать менеджеру', 'Yöneticiye yaz')}</Link>}
  </div>;
}

export function usePartnerLaunch(partner?: string | null) {
  return useQuery({ queryKey: launchQueryKey(partner), enabled: Boolean(partner), staleTime: 0,
    queryFn: () => command<Launch | null>('partner_launch_get', { partner }) });
}

function TaskList({ ids, completed, disabled, onChange }: {
  ids: TaskId[]; completed: Set<TaskId>; disabled?: boolean; onChange?: (task: TaskId, completed: boolean) => void;
}) {
  const { t } = useLocale();
  return <fieldset aria-label={t('Задачи этапа', 'Aşama görevleri')} disabled={disabled || !onChange} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}>
    {ids.map(id => <Checkbox key={id} label={<span style={{ overflowWrap: 'anywhere' }}>{t(tasks[id].title[0], tasks[id].title[1])}</span>}
      checked={completed.has(id)} onChange={checked => onChange?.(id, checked)} />)}
  </fieldset>;
}

export function LaunchChecklist({ partner, launch, request }: { partner: string; launch: Launch; request?: Opening }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const ids = tasksForStage(launch.stage);
  const completed = new Set(launch.completed_task_ids);
  const done = ids.filter(id => completed.has(id)).length;
  const nextId = ids.find(id => !completed.has(id));
  const kbSections = useQuery({ queryKey: ['kb', 'sections'], queryFn: sections });
  const sectionLink = (slug: string, fallback: string) => {
    const section = kbSections.data?.find(item => item.slug === slug);
    return section ? `/kb/s/${section.id}` : fallback;
  };
  const launchMaterials = sectionLink('zapusk-podgotovka', '/kb?path=start');
  const purchaseMaterials = sectionLink('zakupki', kbSearch('заказ материалов'));
  const change = useMutation({
    networkMode: 'always',
    mutationFn: async ({ task, completed }: { task: TaskId; completed: boolean }) => {
      if (request) {
        await command('opening_task', { partner, request: request.id, revision: request.revision, task, completed });
        return;
      }
      return command<Launch | null>('partner_launch_task_set_checked', { partner, task, completed, cycle: launch.cycle ?? 0 });
    },
    onSuccess: data => {
      if (request) return client.invalidateQueries({ queryKey: openingKey(partner) });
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
  const opening = launch.stage === 'opening_preparation';
  const ask = nextId === 'location_requirements' || nextId === 'location_review';
  const nextLink = ask ? '/kb/questions'
    : nextId === 'launch_learning' ? launchMaterials : nextId === 'purchase_list' ? purchaseMaterials : null;

  return <>
    <PageHeader title={request ? [request.city, request.place].filter(Boolean).join(' · ') : t('Подготовка к открытию', 'Açılışa hazırlık')} />
    <div className="launch-stage">
      <strong>{t(PARTNER_PREPARATION[launch.stage][0], stageTranslation[launch.stage])}</strong>
      <span>{t(`Выполнено ${done} из ${ids.length}`, `${done}/${ids.length} tamamlandı`)}</span>
      <progress value={done} max={ids.length} aria-label={t('Прогресс этапа', 'Aşama ilerlemesi')} />
    </div>
    <div aria-live="polite">
      {nextId ? <Card className="launch-next" title={t(tasks[nextId].title[0], tasks[nextId].title[1])}>
        <p>{t(tasks[nextId].description[0], tasks[nextId].description[1])}</p>
        <div className="launch-next-actions">
          {nextLink && <Link className="btn btn-primary" to={nextLink}>
            {ask ? t('Написать менеджеру', 'Yöneticiye yaz') : t('Открыть материалы', 'İçerikleri aç')}<ArrowUpRight size={16} aria-hidden />
          </Link>}
          <Button variant={nextLink ? 'secondary' : 'primary'} disabled={change.isPending} loading={change.isPending && change.variables?.task === nextId}
            onClick={() => change.mutate({ task: nextId, completed: true })}>{t(finished[nextId][0], finished[nextId][1])}</Button>
        </div>
      </Card> : <Card title={t('Задачи выполнены', 'Görevler tamamlandı')}>
        <p>{t('Сообщите менеджеру, что вы готовы перейти к следующему этапу.', 'Bir sonraki aşamaya hazır olduğunuzu yöneticinize bildirin.')}</p>
      </Card>}
    </div>
    <ActionError error={change.error} />
    <Card><details>
      <summary><ClipboardCheck size={16} aria-hidden /> {t('План этапа', 'Aşamanın tüm görevleri')}</summary>
      <TaskList ids={ids} completed={completed} disabled={change.isPending}
        onChange={(task, completed) => change.mutate({ task, completed })} />
    </details></Card>
    <LaunchLinks materials={launchMaterials} orders={opening} hideContact={ask} />
  </>;
}

export function OpeningProgress({ request }: { request: Opening }) {
  if (!request.stage) return null;
  return <TaskList ids={tasksForStage(request.stage)} completed={new Set(request.completed_task_ids)} />;
}

export function PartnerLaunchPreview({ partner }: { partner: string }) {
  const { t } = useLocale();
  const query = usePartnerLaunch(partner);
  if (query.isLoading || query.data === null) return null;
  return <Card className="partner-launch-preview">
    <details>
      <summary>{t('Чек-лист подготовки', 'Hazırlık kontrol listesi')}</summary>
      <DataState query={query}>{launch => {
        if (!launch) return null;
        const ids = tasksForStage(launch.stage);
        const completed = new Set(launch.completed_task_ids);
        return <TaskList ids={ids} completed={completed} />;
      }}</DataState>
    </details>
  </Card>;
}
