import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { captureSession, command } from '../../platform/backend';
import { useLocale } from '../../platform/locale';
import { formatDate } from '../../platform/dates';
import { Button, ConfirmDialog, Field, Input, Money } from '../../ui';
import type { StaffHomeData } from './api';
import './shift-team.css';

export type Colleague = { id: string; name: string };
export type TeamDay = {
  day: string; revision: number; count: number; included: boolean; removed: boolean;
  names: string[] | null; reported: boolean; disputed: boolean; amount: number | null; estimate: number | null;
};

export function TeamChoice({ candidates, selected, onChange, cashier, disabled }: {
  candidates: Colleague[]; selected: string[] | null; onChange: (value: string[] | null) => void;
  cashier?: string; disabled?: boolean;
}) {
  const { t } = useLocale();
  const ids = selected ?? [];
  return <fieldset className="shift-team" disabled={disabled}>
    <legend>{cashier ? t('Состав смены', 'Vardiya ekibi') : t('Кто работал с вами?', 'Sizinle kim çalıştı?')}</legend>
    {cashier && <p>{t('Кассу внёс сотрудник', 'Ciroyu kaydeden')} · {cashier}</p>}
    <label className="check"><input type="checkbox" checked={selected?.length === 0}
      onChange={e => onChange(e.target.checked ? [] : null)} />
      <span>{cashier ? t('Без коллег', 'Tek başına') : t('Только я', 'Sadece ben')}</span></label>
    {candidates.map(person => <label key={person.id} className="check">
      <input type="checkbox" checked={ids.includes(person.id)} disabled={ids.length >= 2 && !ids.includes(person.id)}
        onChange={e => {
          const next = e.target.checked ? [...ids, person.id] : ids.filter(id => id !== person.id);
          onChange(next.length ? next : null);
        }} />
      <span>{person.name}</span>
    </label>)}
    <span className="faint" role="status">{selected
      ? t(`Всего на смене — ${ids.length + 1}`, `Vardiyadaki kişi sayısı — ${ids.length + 1}`)
      : t('Выберите до двух коллег или укажите, что работали без них.', 'En fazla iki kişi seçin veya yalnız çalıştığınızı belirtin.')}</span>
  </fieldset>;
}

export function TeamNotice({ point, team, userId, readOnly, showPay = false }: {
  point: StaffHomeData['locations'][number]; team: TeamDay; userId: string; readOnly: boolean; showPay?: boolean;
}) {
  const { t, locale } = useLocale();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ revision: number; reason: string }>();
  const report = useMutation({
    mutationFn: async ({revision, reason}: {revision:number; reason:string}) => {
      const session = await captureSession(userId);
      await command('shift_team_report', { location: point.location_id, day: team.day, revision, reason },
        { accessToken: session.access_token });
    },
    onSuccess: () => setDialog(undefined),
    onSettled: () => void qc.invalidateQueries({queryKey: ['staff']}),
  });
  const amount = team.amount ?? team.estimate;
  return <div className="shift-team-notice">
    {showPay && <strong>{point.location_name} · {formatDate(team.day,locale)}</strong>}
    <div>{team.included ? t('На смене', 'Vardiyada') + ' · ' + team.names?.join(', ')
      : team.removed ? t('Вас исключили из состава смены.', 'Vardiya listesinden çıkarıldınız.')
      : t('Смена закрыта без вас.', 'Vardiya siz olmadan kapatıldı.')}</div>
    {showPay && amount != null && <div>{team.amount == null ? t('Предварительно', 'Tahmini') : t('Начислено', 'Kazanç')}
      {' '}<Money minor={amount} currency={point.currency} strong /></div>}
    {team.reported ? <p role="status">{t('Замечание отправлено руководителю.', 'Bildirim yöneticiye iletildi.')}</p>
      : !readOnly && <Button size="sm" onClick={() => {
        report.reset();
        setDialog({revision:team.revision, reason:team.included ? '' : t('Я тоже работал на этой точке', 'Ben de bu mağazada çalıştım')});
      }}>{team.included ? t('Ошибка в составе', 'Ekip hatalı') : t('Я тоже работал', 'Ben de çalıştım')}</Button>}
    {team.disputed && !team.reported && <span className="faint">{t('Состав на проверке', 'Ekip kontrol ediliyor')}</span>}
    {dialog && <ConfirmDialog open title={t('Сообщить об ошибке', 'Hatayı bildir')}
      confirmLabel={t('Отправить руководителю', 'Yöneticiye gönder')} error={report.error} busy={report.isPending}
      disabled={dialog.reason.trim().length < 3 || dialog.revision !== team.revision}
      onClose={() => setDialog(undefined)} onConfirm={() => report.mutate(dialog)}>
      <p>{point.location_name} · {formatDate(team.day,locale)}</p>
      <Field label={t('Что исправить?', 'Ne düzeltilmeli?')}>{id =>
        <Input id={id} maxLength={500} value={dialog.reason} onChange={e => setDialog({...dialog,reason:e.target.value})}/>}</Field>
      {dialog.revision !== team.revision && <p role="alert">{t('Список изменился. Откройте смену заново.', 'Liste değişti. Vardiyayı tekrar açın.')}</p>}
    </ConfirmDialog>}
  </div>;
}
