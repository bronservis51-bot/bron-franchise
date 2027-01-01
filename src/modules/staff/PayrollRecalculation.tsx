import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toAppError } from '../../platform/backend';
import { formatDate, formatDateTime } from '../../platform/dates';
import { formatMoneyShort, toBigInt } from '../../platform/money';
import { useLocale } from '../../platform/locale';
import { ActionError, Button, Checkbox, ConfirmDialog, DateInput, Field, Input, Select } from '../../ui';
import { useToast } from '../../ui/toast';
import { payrollRecalculationApply, payrollRecalculationPreview, pctBp,
  type PayrollRecalculationPlan, type PayrollRecalculationRow, type PayStatement } from './api';
import './payroll-recalculation.css';

export interface PayrollReviewRange { location: string; from: string; through: string }

const difference = (row: PayrollRecalculationRow) => toBigInt(row.after_minor) - toBigInt(row.before_minor);

export function PayrollImpact({ plan, paid, onPaid }: {
  plan: PayrollRecalculationPlan; paid?: string[]; onPaid?: (id: string, checked: boolean) => void;
}) {
  const { t, locale } = useLocale();
  const money = (value: number | bigint) => formatMoneyShort(value, plan.currency, locale);
  if (!plan.rows.length) return <p className="faint">{t('За этот период начисления не изменятся.', 'Bu dönemde kazançlar değişmeyecek.')}</p>;
  const net = plan.rows.filter(row => row.after_minor !== null).reduce((total, row) => total + difference(row), 0n);
  return <div className="stack payroll-impact">
    <ul className="list" aria-label={t('Затронутые смены', 'Etkilenen vardiyalar')}>
      {plan.rows.map(row => <li key={row.shift_id}>
        <div><strong>{row.employee}</strong> · {formatDate(row.day, locale)}</div>
        <div>{row.before_minor === null ? t('Ожидает расчёта', 'Hesaplama bekleniyor') : money(row.before_minor)}
          {' → '}{row.after_minor === null ? '—' : money(row.after_minor)}
          {row.after_minor !== null && ` (${difference(row) > 0n ? '+' : ''}${money(difference(row))})`}</div>
        {row.blocked && <div className="faint">{t('Для расчёта проверьте общую кассу, состав и шкалу на этот день.',
          'Hesaplama için günün cirosunu, çalışanlarını ve ücret kademelerini kontrol edin.')}</div>}
        {row.staff_count !== null && row.basis_minor !== null && <div className="faint">
          {t('Общая касса', 'Toplam ciro')} {money(row.basis_minor)} · {t('Сотрудников', 'Çalışan sayısı')} {row.staff_count}
        </div>}
        {onPaid && row.before_minor !== null && row.after_minor !== null && difference(row) !== 0n &&
          <Checkbox checked={paid?.includes(row.shift_id) ?? false} onChange={value => onPaid(row.shift_id, value)}
            label={t('По этой смене уже была выплата', 'Bu vardiya ücreti ödendi')} />}
      </li>)}
    </ul>
    <p><strong>{t('Изменение начислений', 'Kazanç farkı')} {net > 0n ? '+' : ''}{money(net)}</strong></p>
  </div>;
}

export function PayrollRecalculationDialog({ userId, points, initial, onClose }: {
  userId: string; points: { id: string; name: string }[]; initial: PayrollReviewRange; onClose: () => void;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [range, setRange] = useState(initial);
  const [review, setReview] = useState<{ version: string; reason: string; paid: string[] }>();
  const valid = Boolean(range.location && range.from && range.through && range.from <= range.through);
  const preview = useQuery({ queryKey: ['payroll-recalculation', range], enabled: valid,
    queryFn: () => payrollRecalculationPreview(range) });
  const plan = preview.data;
  const decision = review && plan?.version === review.version ? review : { version: plan?.version ?? '', reason: '', paid: [] };
  const apply = useMutation({ mutationFn: () => {
    if (!plan) throw new Error('Сначала сверьте расчёт');
    return payrollRecalculationApply(userId, { ...range, expected_version: plan.version,
      paid: [...decision.paid].sort(), reason: decision.reason.trim() });
  }, onSuccess: ({ updated }) => {
    for (const key of ['staff-list', 'staff', 'automatic-pay-days', 'finance', 'manager-economy', 'payroll-recalculation', 'payroll-change-impact']) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
    toast(t(`Пересчитано смен: ${updated}`, `Yeniden hesaplanan vardiya: ${updated}`));
    onClose();
  } });
  const outdated = apply.isError && toAppError(apply.error).code === 'version-conflict';
  const changeRange = (key: keyof PayrollReviewRange, value: string) => {
    setRange(previous => ({ ...previous, [key]: value }));
    setReview(undefined);
    apply.reset();
  };
  return <ConfirmDialog open title={t('Пересчитать закрытые смены', 'Kapalı vardiyaları yeniden hesapla')}
    confirmLabel={t('Применить перерасчёт', 'Yeniden hesaplamayı uygula')} onClose={onClose}
    busy={apply.isPending} error={apply.error} dirty={Boolean(decision.reason || decision.paid.length)}
    disabled={!valid || preview.isFetching || !plan?.rows.some(row => row.after_minor !== null)
      || decision.reason.trim().length < 3 || outdated} onConfirm={() => apply.mutate()}>
    <div className="stack payroll-recalculation">
      <Field label={t('Точка', 'Mağaza')}>{id => <Select id={id} value={range.location} disabled={apply.isPending}
        onChange={event => changeRange('location', event.target.value)}>
        <option value="">{t('Выберите точку', 'Mağaza seçin')}</option>
        {points.map(point => <option key={point.id} value={point.id}>{point.name}</option>)}
      </Select>}</Field>
      <div className="grid grid-2">
        <Field label={t('С даты', 'Başlangıç')}>{id => <DateInput id={id} value={range.from} disabled={apply.isPending} onChange={value => changeRange('from', value)} />}</Field>
        <Field label={t('По дату', 'Bitiş')}>{id => <DateInput id={id} value={range.through} disabled={apply.isPending} onChange={value => changeRange('through', value)} />}</Field>
      </div>
      {preview.isFetching && <p role="status">{t('Сверяем начисления…', 'Kazançlar karşılaştırılıyor…')}</p>}
      <ActionError error={preview.error} />
      {plan && !preview.isFetching && <PayrollImpact plan={plan} paid={decision.paid} onPaid={apply.isPending ? undefined : (id, value) =>
        setReview({ ...decision, paid: value ? [...decision.paid, id] : decision.paid.filter(row => row !== id) })} />}
      {outdated && <Button size="sm" onClick={async () => { await preview.refetch(); setReview(undefined); apply.reset(); }}>
        {t('Обновить сверку', 'Karşılaştırmayı yenile')}</Button>}
      {plan?.rows.some(row => row.after_minor !== null) && <Field label={t('Причина перерасчёта', 'Yeniden hesaplama nedeni')} required>{id =>
        <Input id={id} value={decision.reason} maxLength={1000} disabled={apply.isPending}
          onChange={event => setReview({ ...decision, reason: event.target.value })} />}</Field>}
    </div>
  </ConfirmDialog>;
}

export function PayrollTerms({ statement, timezone }: { statement: PayStatement; timezone?: string }) {
  const { t, locale } = useLocale();
  const money = (amount: number | bigint) => formatMoneyShort(amount, statement.currency, locale);
  const { mode, basis_minor, rate_bp, base_pay_minor, bonus_minor, effective_from, corrections } = statement;
  return <div className="payroll-breakdown">
    {statement.confirmation && <p>{statement.confirmation.automatic
      ? t('Начислено автоматически', 'Otomatik hesaplandı')
      : t('Начислено после сверки кассы и состава', 'Ciro ve ekip onayından sonra hesaplandı')}
      {' · '}{formatDateTime(statement.confirmation.at, locale, timezone)}</p>}
    {mode && <ul>
      {effective_from && <li>{t('Схема действует с', 'Plan başlangıcı')} {formatDate(effective_from, locale)}</li>}
      {basis_minor !== null && <li>{mode === 'automatic' ? t('Общая касса', 'Toplam ciro') : t('Выручка смены', 'Vardiya cirosu')} {money(basis_minor)}</li>}
      {rate_bp !== null && <li>{t('Процент', 'Yüzde')} {pctBp(rate_bp)}</li>}
      {base_pay_minor !== null && <li>{mode === 'fixed' ? t('Фикс за выход', 'Sabit vardiya ücreti') : t('Гарантия', 'Garanti')} {money(base_pay_minor)}</li>}
      {bonus_minor !== null && mode !== 'fixed' && <li>{t('Премия', 'Prim')} {money(bonus_minor)}</li>}
    </ul>}
    {corrections.map(correction => {
      const delta = toBigInt(correction.after_minor) - toBigInt(correction.before_minor);
      return <div className="payroll-correction" key={correction.at}>
        <strong>{correction.prior_payment ? t('Корректировка выплаты', 'Ödeme düzeltmesi') : t('Перерасчёт', 'Yeniden hesaplama')}
          {' '}{delta > 0n ? '+' : ''}{money(delta)}</strong>
        <div>{correction.before_minor === null ? '—' : money(correction.before_minor)} → {money(correction.after_minor)}</div>
        <div className="faint">{formatDateTime(correction.at, locale)} · {correction.author} · {correction.reason}</div>
      </div>;
    })}
  </div>;
}
