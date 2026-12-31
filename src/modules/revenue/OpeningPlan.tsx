import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Pencil } from 'lucide-react';
import { command } from '../../platform/backend';
import { formatDate } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, Checkbox, ConfirmDialog, DateInput, Field, Textarea } from '../../ui';
import { openingKey, type Opening } from './openings';
import type { Launch } from './LaunchChecklist';

// Stage deadlines use stable IDs, including manager-created UUIDs.
type PlanAction = string;
export type Plan = {
  shift_size?: string; shift_revision?: number;
  site_brief?: string | null;
  proposed: string | null; agreed: string | null; revision: number; fee_paid: boolean;
  deadlines: Partial<Record<string, string>>;
};
export const openingActionKey = ['manager-opening-actions'] as const;

type Props = { partner: string; project: Launch | Opening };
function usePlanChange({ partner, project }: Props) {
  const client = useQueryClient();
  const request = 'id' in project ? project.id : null;
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: request ? openingKey(partner) : ['partner-launch', partner] }),
    client.invalidateQueries({ queryKey: openingActionKey }),
  ]);
  return useMutation({
    networkMode: 'always',
    mutationFn: ({action, value, revision}: {action: PlanAction; value: string; revision: number}) =>
      command('opening_plan_change', { partner, request, cycle: project.cycle ?? 0, action, value, revision }),
    onSettled: refresh,
  });
}

export function PlanDate({partner, project, field = 'propose', title, deadline, compact}: Props & {field?: string; title?: string; deadline?: React.ReactNode; compact?: boolean}) {
  const { t, locale } = useLocale();
  const plan = project.plan;
  const main = field === 'propose';
  const date = (main ? plan?.proposed ?? plan?.agreed : plan?.deadlines[field]) ?? '';
  const [edit, setEdit] = useState<{value:string; original:string; revision:number} | null>(null);
  const change = usePlanChange({partner, project});
  const label = main ? t('Плановая дата открытия','Planlanan açılış tarihi') : t('Срок этапа','Aşama tarihi');
  const action = main ? (date ? t('Изменить','Değiştir') : t('Предложить дату','Tarih öner')) :
    date ? t('Изменить срок','Tarihi değiştir') : t('Указать срок','Tarih belirle');
  return <div className={main ? 'launch-date launch-target' : 'launch-date'}>
    {main && date && <div className="launch-target-info"><strong>{t('Дата открытия','Açılış tarihi')}</strong>
      {plan?.agreed && <div>{t('Согласовано','Onaylandı')} · {formatDate(plan.agreed,locale)}</div>}
      {plan?.proposed && <div>{t('На согласовании','Onay bekliyor')} · {formatDate(plan.proposed,locale)}</div>}
    </div>}
    <Button size="sm" variant={main ? 'secondary' : 'ghost'} onClick={() => {
      change.reset();
      setEdit({value:date, original:date, revision:plan?.revision ?? 0});
    }}>
      {compact ? <Pencil size={17} aria-hidden /> : <CalendarDays size={16} aria-hidden />}
      {deadline}
      <span className={deadline || compact ? 'sr-only' : undefined}>{action}{compact && ' · '+title}</span>
      {deadline && <Pencil size={14} aria-hidden />}
    </Button>
    {edit && <ConfirmDialog open title={title ?? label}
      confirmLabel={main && edit.value ? t('Предложить дату','Tarih öner') : t('Сохранить','Kaydet')}
      busy={change.isPending} error={change.error} dirty={edit.value !== edit.original}
      disabled={edit.value === edit.original || (main && !edit.value && !plan?.proposed)}
      onClose={() => setEdit(null)} onConfirm={() => change.mutate({action:field,value:edit.value,revision:edit.revision}, {onSuccess:()=>setEdit(null)})}>
      <Field label={label} hint={main ? t('Дату согласует менеджер. Фактическое открытие он подтвердит отдельно.',
        'Tarihi yönetici onaylar. Gerçek açılış ayrıca kaydedilir.') : t('Можно оставить пустым','Boş bırakabilirsiniz')}>
        {id => <DateInput id={id} value={edit.value} onChange={value=>setEdit({...edit,value})} />}
      </Field>
      {main && plan?.proposed && <p>{t('Очистите поле, чтобы отозвать предложение.', 'Öneriyi geri çekmek için alanı temizleyin.')}</p>}
    </ConfirmDialog>}
  </div>;
}

export function ManagerPlan({partner, project}: Props) {
  const plan = project.plan;
  const change = usePlanChange({partner, project});
  const [brief, setBrief] = useState<{value:string; revision:number} | null>(null);
  const save = (action: 'agree' | 'fee', value: string) => change.mutate({action, value, revision: plan?.revision ?? 0});
  return <>
    {plan?.agreed && <div>Плановая дата согласована · {formatDate(plan.agreed)}</div>}
    {plan?.proposed && <div className="launch-date launch-target">
      <strong>Предложение франчайзи · {formatDate(plan.proposed)}</strong>
      <Button size="sm" disabled={change.isPending} onClick={() => save('agree',plan.proposed!)}>Согласовать дату</Button>
    </div>}
    {'additional' in project && project.additional &&
      <fieldset disabled={change.isPending} style={{ border: 0, padding: 0, margin: 0, minInlineSize: 0 }}><Checkbox label="Оплата паушального взноса подтверждена" checked={!!plan?.fee_paid}
        onChange={checked => save('fee', String(checked))} /></fieldset>}
    <div>
      {plan?.site_brief && <p style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}}>{plan.site_brief}</p>}
      <Button size="sm" onClick={() => {
        change.reset();
        setBrief({value:plan?.site_brief ?? '',revision:plan?.revision ?? 0});
      }}>{plan?.site_brief ? 'Изменить требования к месту' : 'Указать требования к месту'}</Button>
    </div>
    {brief && <ConfirmDialog open title="Требования к месту" confirmLabel="Сохранить"
      onClose={() => setBrief(null)} dirty={brief.value !== (plan?.site_brief ?? '')}
      busy={change.isPending} error={change.error} onConfirm={() => change.mutate({action:'brief',...brief}, {onSuccess:()=>setBrief(null)})}>
      <Field label="Островок и монтаж" hint="Франчайзи увидит это при выборе места. Укажите формат, габариты, подключение и важные ограничения.">
        {id => <Textarea id={id} rows={4} maxLength={600} value={brief.value} onChange={event => setBrief({...brief,value:event.target.value})} />}
      </Field>
    </ConfirmDialog>}
    {!brief && <ActionError error={change.error} />}
  </>;
}
