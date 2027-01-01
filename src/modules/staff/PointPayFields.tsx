import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { command } from '../../platform/backend';
import { formatMoneyShort } from '../../platform/money';
import { useLocale } from '../../platform/locale';
import { Checkbox, DataState } from '../../ui';
import { CustomPayFields, FixedPayFields, customPayDraft, fixedPayDraft, fixedPayPolicy, tierPolicy } from './CustomPayFields';
import { PayExample, fixedPayHasPercent, type PayPolicy, type ShiftPolicy } from './Motivation';

export type ManualPayMethod = 'fixed-only' | 'fixed' | 'tiers';

export function isManualPayMethod(value: string): value is ManualPayMethod {
  return value === 'fixed-only' || value === 'fixed' || value === 'tiers';
}

export function usePayDraft(initial?: ShiftPolicy) {
  const fixed = initial && 'mode' in initial ? initial : null;
  const [mode,setMode] = useState<ManualPayMethod>(fixed ? fixedPayHasPercent(fixed) ? 'fixed' : 'fixed-only' : 'tiers');
  const [tiers,setTiers] = useState(()=>customPayDraft(initial && 'tiers' in initial ? initial : undefined));
  const [fixedDraft,setFixedDraft] = useState(() => fixedPayDraft(fixed ?? undefined));
  const policy = mode === 'tiers' ? tierPolicy(tiers) : fixedPayPolicy(fixedDraft, mode === 'fixed-only');
  const changeMode = (method: ManualPayMethod) => {
    setMode(method);
    setFixedDraft(current => ({ ...current, fee: { ...current.fee, valid: true } }));
  };
  return { mode, changeMode, tiers, setTiers, fixedDraft, setFixedDraft, policy };
}

export function ManualPayFields({ draft, currency }: { draft: ReturnType<typeof usePayDraft>; currency: string }) {
  return draft.mode === 'tiers' ? <CustomPayFields named={false} currency={currency} draft={draft.tiers} setDraft={draft.setTiers} />
    : <FixedPayFields currency={currency} draft={draft.fixedDraft} setDraft={draft.setFixedDraft} fixedOnly={draft.mode === 'fixed-only'} />;
}

export function useAutomaticPayDraft(locationId: string | undefined, currency: string, localFloor?: string) {
  const [acceptedStarter, setAcceptedStarter] = useState<PayPolicy>();
  type Quote = { sample_days: number; third_tier_minor?: number | null; policy: PayPolicy | null };
  const quote = useQuery({
    queryKey: ['automatic-pay-preview', locationId, localFloor], enabled: Boolean(locationId),
    queryFn: () => localFloor
      ? command<Quote>('automatic_pay_local_preview', { location: locationId!, floor_minor: localFloor })
      : command<Quote>('automatic_pay_preview', { location: locationId! }),
  });
  const proposed = quote.data?.policy;
  const policy = quote.isSuccess && locationId && proposed?.automatic?.location_id === locationId
    && proposed.automatic.currency === currency && (!localFloor || proposed.floor_minor === Number(localFloor)) ? proposed : null;
  const starter = policy?.automatic?.source === 'starter';
  return {
    locationId, quote, policy, starter,
    canSave: Boolean(policy && (!starter || acceptedStarter === policy)),
    acceptStarter: (checked: boolean) => setAcceptedStarter(checked ? policy ?? undefined : undefined),
  };
}

export function AutomaticPayDraftPreview({ draft, unchanged, previous }: { draft: ReturnType<typeof useAutomaticPayDraft>; unchanged?: boolean; previous: ShiftPolicy | null }) {
  const { t, locale } = useLocale();
  const currency = draft.policy?.automatic?.currency;
  const reference = currency && draft.policy && formatMoneyShort(draft.policy.floor_minor * 150, currency, locale);
  if (!draft.locationId) return null;
  return <DataState query={draft.quote} skeleton={1}>{data => draft.policy && currency ? <>
    {previous && <p role="status"><strong>{unchanged
      ? t('Ступени совпадают с действующими. Сохранять повторно не нужно.', 'Kademeler değişmedi. Tekrar kaydetmeniz gerekmez.')
      : t('Ступени изменились. Проверьте их перед сохранением.', 'Kademeler değişti. Kaydetmeden önce kontrol edin.')}</strong></p>}
    <p className="pay-help">{draft.starter
      ? t(`Стартовая шкала для ${reference} в месяц. Отчётных дней — ${data.sample_days} из 15.`,
        `Başlangıç ölçeği ayda ${reference} içindir. Raporlanan gün sayısı ${data.sample_days}/15.`)
      : t(`Расчёт за последние ${data.sample_days} завершённых дней с отчётом.`, `Son ${data.sample_days} raporlu gün kullanıldı.`)}</p>
    {data.third_tier_minor != null && <p className="pay-help">{draft.starter
      ? t('Дневной ориентир — 1/30 месячной кассы.', 'Günlük hedef, aylık cironun 30’a bölünmesiyle hesaplanır.')
      : t('Ориентир на день — средняя касса, включая дни без продаж.', 'Günlük hedef, satışsız günler dahil ortalama cirodur.')}
      {' '}{t('Третья ступень для любого состава начинается с', 'Her ekip için üçüncü kademe başlangıcı')}{' '}
      <strong>{formatMoneyShort(data.third_tier_minor, currency, locale)}</strong>.</p>}
    <PayExample key={draft.locationId} currency={currency} policy={draft.policy} previous={unchanged ? null : previous} automaticMode />
    {draft.starter && !unchanged && <Checkbox label={t('Применить стартовые ступени', 'Başlangıç kademelerini uygula')}
      hint={t('Сохранить стартовую шкалу до первого автоматического пересчёта по кассе.',
        'İlk otomatik hesaplamaya kadar başlangıç kademelerini uygula.')}
      checked={draft.canSave} onChange={draft.acceptStarter} />}
  </> : <p className="pay-help">{t('Не удалось рассчитать пороги для этой точки.', 'Bu mağaza için ciro eşikleri hesaplanamadı.')}</p>}
  </DataState>;
}
