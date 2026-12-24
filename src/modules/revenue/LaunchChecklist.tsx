import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { BookOpen, Check, ChevronDown, MessageCircle, Package } from 'lucide-react';
import './launch-checklist.css';
import { useLocale } from '../../platform/locale';
import { command, toAppError } from '../../platform/backend';
import { ActionError, Card, Checkbox, DataState, PageHeader } from '../../ui';
import { useSession } from '../../platform/session';
import { openingKey, type Opening } from './openings';
import { sections } from '../knowledge/api';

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

// These sections group existing tasks. Only the manager changes the server stage.
export function LaunchPath({ partner, launch, request, firstPoint }: {
  partner: string; launch?: Launch | null; request?: Opening; firstPoint: boolean;
}) {
  const { t } = useLocale();
  const { can } = useSession();
  const client = useQueryClient();
  const plan = request ?? launch;
  const stage = plan?.stage;
  const available = stage ? tasksForStage(stage) : [];
  const completed = new Set(plan?.completed_task_ids);
  const next = available.find(id => !completed.has(id));
  const kbSections = useQuery({ queryKey: ['kb', 'sections'], queryFn: sections, enabled: can('kb.read') });
  const path: { title: string; slug: string; ids: TaskId[]; text?: string }[] = [
    {
      title: firstPoint ? t('Договор', 'Sözleşme') : request ? t('Заявка на точку', 'Şube talebi') : t('Повторный запуск', 'Yeniden açılış'),
      slug: firstPoint ? 'dogovor-territoriya' : 'zapusk-podgotovka', ids: [],
      text: firstPoint ? t('Обсудите с менеджером условия договора и территорию работы.', 'Sözleşme koşullarını ve bölgeyi yöneticiyle görüşün.')
        : request ? t('Менеджер получает заявку в кабинете и назначает этап подготовки.', 'Yönetici talebi alır ve hazırlık aşamasını belirler.')
          : t('Обсудите с менеджером, что потребуется для повторного запуска.', 'Yeniden açılış için gerekenleri yöneticiyle görüşün.'),
    },
    { title: t('Выбор места', 'Yer seçimi'), slug: 'zapusk-podgotovka', ids: ['location_requirements', 'location_options', 'location_review'] },
    { title: t('Проект островка', 'Stand projesi'), slug: 'zapusk-podgotovka', ids: ['island_brief', 'island_design'] },
    { title: t('Закупка материалов и инструментов', 'Malzeme ve alet alımı'), slug: 'zakupki', ids: ['purchase_list'] },
    { title: t('Команда и обучение', 'Ekip ve eğitim'), slug: 'komanda', ids: ['launch_learning'] },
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
  return <>
    <PageHeader title={request ? [request.city, request.place].filter(Boolean).join(' · ') : t('Подготовка к открытию', 'Açılışa hazırlık')} />
    {!stage && <p className="launch-intro">{request
      ? t('Заявка у менеджера. Уже можно посмотреть этапы и материалы.', 'Talep yöneticide. Aşamaları ve içerikleri şimdiden inceleyebilirsiniz.')
      : t('Если вы уже обсуждали точку, напишите менеджеру. Чтобы подать заявку, нажмите «+».', 'Şubeyi zaten görüştüyseniz yöneticiye yazın. Talep için “+” düğmesine dokunun.')}</p>}
    {stage && !next && <p role="status">{t('Задачи этапа выполнены. Согласуйте следующий шаг с менеджером.', 'Aşama görevleri tamamlandı. Sonraki adımı yöneticiyle görüşün.')}</p>}
    <ActionError error={change.error} />
    <Card className="launch-path" bodyless>
      <ol aria-label={t('Путь до открытия', 'Açılış planı')}>
        {path.map(({ title, ids, slug, text }, index) => {
          const editable = ids.some(id => available.includes(id));
          const current = next ? ids.includes(next) : !stage && index === 0;
          const count = ids.filter(id => completed.has(id)).length;
          const done = index === 0 && (firstPoint ? stage === 'contract_signed' : !!request && !!stage);
          const section = kbSections.data?.find(item => item.slug === slug);
          const status = current && stage ? t('Сейчас', 'Şimdi')
            : count ? t(`${count} из ${ids.length}`, `${count}/${ids.length}`) : '';
          return <li key={slug + index} data-current={current} data-done={done}>
            <details>
              <summary>
                <span className="launch-number">{done ? <><Check size={16} aria-hidden /><span className="sr-only">{t('Готово', 'Tamamlandı')}</span></> : index + 1}</span>
                <span className="launch-label">{title}{status && <small>{status}</small>}</span>
                <ChevronDown size={17} aria-hidden />
              </summary>
              <div className="launch-detail">
                {text && <p>{text}</p>}
                {index === 0 && request?.note && <p>{request.note}</p>}
                {editable ? <TaskList ids={ids} completed={completed} disabled={change.isPending}
                  onChange={(task, checked) => change.mutate({ task, completed: checked })} />
                  : ids.map(id => <p key={id}>{t(tasks[id].description[0], tasks[id].description[1])}</p>)}
                {editable && ids.length === 1 && <p>{t(tasks[ids[0]].description[0], tasks[ids[0]].description[1])}</p>}
                <div className="launch-links">
                  {can('kb.read') && <Link className="link-btn" to={section ? `/kb/s/${section.id}` : '/kb?path=start'}>
                    <BookOpen size={16} aria-hidden />{t('Материалы по этапу', 'Aşama içerikleri')}
                  </Link>}
                  {slug === 'zakupki' && can('procurement.order') && <Link className="link-btn" to="/order">
                    <Package size={16} aria-hidden />{t('Каталог и заказ', 'Katalog ve sipariş')}
                  </Link>}
                </div>
              </div>
            </details>
          </li>;
        })}
      </ol>
    </Card>
    {can('kb.read') && <div className="launch-links">
      <Link className="link-btn" to="/kb/questions"><MessageCircle size={16} aria-hidden />{t('Написать менеджеру', 'Yöneticiye yaz')}</Link>
    </div>}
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
