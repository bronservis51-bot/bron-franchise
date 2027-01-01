import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
import { operationKey } from '../../platform/operation';
import { useLocale } from '../../platform/locale';
import { formatDate } from '../../platform/dates';
import { Button, Card, Checkbox, ConfirmDialog, DataState, Field, Input, Money } from '../../ui';
import { TeamChoice, type Colleague } from './ShiftTeam';

type Day = {
  day: string; version: string; revision: number; cashier: string; cashier_name: string;
  members: string[]; candidates: Colleague[]; total: number; issues: {name: string; reason: string}[];
};
type Point = { id: string; name: string; currency: string; automatic: boolean; revision: number; days: Day[] };

export function TeamReview({partner,month,userId}: {partner:string; month:string; userId:string}) {
  const { t,locale } = useLocale();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['team-days',userId,partner,month],
    queryFn: () => command<Point[]>('staff_team_days',{partner,month}),
    refetchInterval: 30000,
  });
  const [dialog,setDialog] = useState<{point:Point; day?:Day}>();
  const refresh = () => {
    for (const key of ['team-days','staff','staff-list','automatic-pay-days','finance','manager-economy','notifications']) {
      void client.invalidateQueries({queryKey:[key]});
    }
  };
  return <DataState query={query}>{points => !!points.length && <Card title={t('Состав смен', 'Vardiya ekipleri')}>
    {points.map(point => {
      const row = (day:Day) => <div key={day.day} className="shift-team-review">
        <strong>{formatDate(day.day,locale)} · {day.members.length} {t('чел.', 'kişi')}</strong>
        <span>{[day.cashier_name,...day.candidates.filter(c => day.members.includes(c.id)).map(c => c.name)].join(', ')}</span>
        {day.issues.map((item,i) => <div key={i} role="status">{item.name} — {item.reason}</div>)}
        <Button size="sm" onClick={() => setDialog({point,day})}>
          {day.issues.length ? t('Разобрать замечания', 'Bildirimleri incele') : t('Исправить состав', 'Ekibi düzelt')}
        </Button>
      </div>;
      const regular = point.days.filter(d => !d.issues.length);
      return <div key={point.id} className="shift-team-review">
        <strong>{point.name}</strong>
        <Checkbox checked={point.automatic} onChange={() => setDialog({point})}
          label={t('Подтверждать начисления автоматически', 'Kazançları otomatik onayla')}
          hint={point.automatic
            ? t('По автоматической шкале новые отчёты за сегодня принимаются без вашей сверки. Прошлые дни и расхождения нужно проверить.',
              'Otomatik planda bugünkü yeni raporlar incelemeden onaylanır. Geçmiş günler ve farklar kontrol gerektirir.')
            : t('Для общей смены с автоматической шкалой вы проверяете кассу и состав. Включите, чтобы сразу начислять по отчёту за сегодня. Деньги не переводятся.',
              'Otomatik planda ortak vardiyanın cirosunu ve ekibini siz kontrol edersiniz. Bugünkü raporla doğrudan hesaplamak için açın. Para aktarılmaz.')} />
        {point.days.filter(d => d.issues.length).map(row)}
        {!!regular.length && <details><summary>{t('Смены за месяц', 'Ayın vardiyaları')} · {regular.length}</summary>
          {regular.map(row)}</details>}
      </div>;
    })}
    {dialog && <TeamDialog {...dialog} userId={userId} onClose={() => setDialog(undefined)} refresh={refresh}/>}
  </Card>}</DataState>;
}

function TeamDialog({point,day,userId,onClose,refresh}: {
  point:Point; day?:Day; userId:string; onClose:()=>void; refresh:()=>void;
}) {
  const { t,locale } = useLocale();
  const [reason,setReason] = useState('');
  const [selected,select] = useState<string[] | null>(day?.members.filter(id => id !== day.cashier) ?? null);
  const [verified,verify] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      const session = await captureSession(userId);
      const opts = {accessToken:session.access_token};
      if (!day) {
        await command('staff_team_mode',{location:point.id,automatic:!point.automatic,revision:point.revision},opts);
      } else {
        const args = {location:point.id,day:day.day,version:day.version,revision:day.revision,colleagues:selected,reason:reason.trim()};
        const receipt = await operationKey(userId,'staff_team_resolve',args);
        await command('staff_team_resolve',{...args,operation:receipt.id},opts);
        receipt.complete();
      }
    },
    onSuccess:onClose, onSettled:refresh,
  });
  return <ConfirmDialog open title={day ? t('Проверить состав', 'Ekibi kontrol et') : t('Подтверждение начислений', 'Kazanç onayı')}
    confirmLabel={day ? t('Подтвердить и пересчитать', 'Onayla ve yeniden hesapla') : t('Сохранить', 'Kaydet')}
    disabled={!!day && (!verified || !selected || reason.trim().length < 3)} busy={save.isPending}
    onClose={onClose} onConfirm={() => save.mutate()} error={save.error}>
    <strong>{point.name}</strong>
    {day ? <>
      <p>{formatDate(day.day,locale)} · <Money currency={point.currency} minor={day.total} strong /></p>
      {day.issues.map((item,i) => <p key={i}>{item.name} — {item.reason}</p>)}
      <TeamChoice candidates={day.candidates} cashier={day.cashier_name} selected={selected}
        onChange={value => { select(value); verify(false); }} disabled={save.isPending} />
      <Field label={t('Причина решения', 'Karar nedeni')}>{id =>
        <Input id={id} value={reason} onChange={e => setReason(e.target.value)} maxLength={500}/>}</Field>
      <Checkbox checked={verified} onChange={verify} label={t('Касса и состав верны. У исключённых коллег выход и начисление за эту смену будут отменены.',
        'Ciro ve ekip doğru. Çıkarılan çalışanların vardiyası ve kazancı iptal edilecek.')} />
    </> : <p>{point.automatic
      ? t('Для новых смен с автоматической шкалой вы будете сверять кассу и состав перед начислением.', 'Yeni otomatik planlı vardiyalarda kazanç öncesi ciro ve ekibi onaylayacaksınız.')
      : t('Для новых смен с автоматической шкалой начисления за сегодня будут подтверждаться по списку сотрудника. Замечания и отчёты за прошлые дни останутся на вашей проверке.',
        'Otomatik planda bugünkü yeni vardiyalar çalışan listesine göre onaylanır. İtirazlar ve geçmiş günler size iletilir.')}</p>}
  </ConfirmDialog>;
}
