import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { command } from '../../platform/backend';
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

export function useAutomaticPayDraft(locationId?: string) {
  const [acceptedStarter, setAcceptedStarter] = useState<PayPolicy>();
  const quote = useQuery({
    queryKey: ['automatic-pay-preview', locationId], enabled: Boolean(locationId),
    queryFn: () => command<{ sample_days: number; policy: PayPolicy | null }>('automatic_pay_preview', { location: locationId! }),
  });
  const proposed = quote.data?.policy;
  const policy = quote.isSuccess && locationId && proposed?.automatic?.location_id === locationId
    && proposed.automatic.currency === 'RUB' ? proposed : null;
  const starter = policy?.automatic?.source === 'starter';
  return {
    locationId, quote, policy, starter,
    canSave: Boolean(policy && (!starter || acceptedStarter === policy)),
    acceptStarter: (checked: boolean) => setAcceptedStarter(checked ? policy ?? undefined : undefined),
  };
}

export function AutomaticPayDraftPreview({ draft }: { draft: ReturnType<typeof useAutomaticPayDraft> }) {
  const { t } = useLocale();
  if (!draft.locationId) return null;
  return <DataState query={draft.quote} skeleton={1}>{data => draft.policy ? <>
    <p className="pay-help">{draft.starter
      ? t(`Стартовые ступени по образцу сети. Дней с отчётом: ${data.sample_days}.`, `Ağ örneğine dayanan başlangıç kademeleri. Kayıtlı ciro günü: ${data.sample_days}.`)
      : t(`Учтено рабочих дней: ${data.sample_days}.`, `Hesaplanan iş günü: ${data.sample_days}.`)}</p>
    <PayExample key={draft.locationId} currency="RUB" policy={draft.policy} automaticMode />
    {draft.starter && <Checkbox label={t('Применить стартовые ступени', 'Başlangıç kademelerini uygula')}
      checked={draft.canSave} onChange={draft.acceptStarter} />}
  </> : <p className="pay-help">{t('Не удалось рассчитать пороги для этой точки.', 'Bu mağaza için ciro eşikleri hesaplanamadı.')}</p>}
  </DataState>;
}
