import { useState } from 'react';
import { formatMoneyShort, parseMoney } from '../../platform/money';
import { Field, MoneyInput, Select } from '../../ui';
import { currencySymbol } from './CustomPayFields';
import { pctBp } from './api';
import { useLocale } from '../../platform/locale';
import './pay-settings.css';

type RateTier = { from_minor: number; rate_bp: number };
type PayTier = RateTier & { bonus_minor: number };
export type AutomaticPaySettings = { location_id: string; currency: 'RUB' | 'TRY' | 'KZT'; source?: 'history' | 'starter'; staffing: Partial<Record<2 | 3, PayTier[]>> };
export type PayPolicy = { floor_minor: number; tiers: PayTier[]; automatic?: AutomaticPaySettings };
export type FixedPayPolicy = { mode: 'legacy'; rate_bp: number; fee_minor: number; rate_tiers?: RateTier[] };
export type ShiftPolicy = (PayPolicy | FixedPayPolicy) & { additional_point?: boolean; name?:string };
type DatedPolicy<P = ShiftPolicy> = { effective_from: string; policy: P };

export function teamPolicyForDate<P extends ShiftPolicy>(terms: {policy:P;baseline?:P;history?:DatedPolicy<P>[];scheduled?:DatedPolicy<P>[]}, date: string) {
  if (!date) return terms.policy;
  const versions = [...(terms.history ?? []), ...(terms.scheduled ?? [])];
  return versions.reverse().find(v => v.effective_from <= date)?.policy ?? terms.baseline ?? terms.policy;
}

function reachedTier<T extends RateTier>(tiers: T[], total: bigint) {
  return [...tiers].reverse().find(t => BigInt(t.from_minor) <= total);
}

function fixedRate(policy: FixedPayPolicy, total: bigint) {
  return (policy.rate_tiers && reachedTier(policy.rate_tiers, total)?.rate_bp) ?? policy.rate_bp;
}

export function fixedPayHasPercent(policy: FixedPayPolicy) {
  return Boolean(policy.rate_bp || policy.rate_tiers?.length);
}

export function calculatePay(total: bigint, rate: number, fee: number, policy?: ShiftPolicy | null): bigint {
  if (!policy) return BigInt(fee) + (total * BigInt(rate) + 5000n) / 10000n;
  if ('mode' in policy) return BigInt(policy.fee_minor) + (total * BigInt(fixedRate(policy, total)) + 5000n) / 10000n;
  const tier = reachedTier(policy.tiers, total);
  if (!tier) return 0n;
  const percentage = (total * BigInt(tier.rate_bp) + 5000n) / 10000n;
  return (percentage > BigInt(policy.floor_minor) ? percentage : BigInt(policy.floor_minor)) + BigInt(tier.bonus_minor);
}

// The first sale amount where the rounded share exceeds the guarantee by one minor unit.
export function firstShareAboveFloor(policy: PayPolicy) {
  if (!policy.floor_minor) return null;
  const target = BigInt(policy.floor_minor) * 10000n + 5000n;
  for (const [i, tier] of policy.tiers.entries()) {
    if (!tier.rate_bp) continue;
    const rate = BigInt(tier.rate_bp);
    const threshold = (target + rate - 1n) / rate;
    const start = BigInt(tier.from_minor);
    const amount = threshold > start ? threshold : start;
    const next = policy.tiers[i + 1];
    if (!next || amount < BigInt(next.from_minor)) return amount;
  }
  return null;
}

// A guaranteed interval can only be labelled this way if even its last kopeck stays below the floor.
export function guaranteeCoversTier(policy: PayPolicy, index: number) {
  const end = policy.tiers[index + 1]?.from_minor;
  const tier = policy.tiers[index];
  return Boolean(policy.floor_minor && tier && (tier.rate_bp === 0 || (end !== undefined &&
    (BigInt(end - 1) * BigInt(tier.rate_bp) + 5000n) / 10000n <= BigInt(policy.floor_minor))));
}

function ExampleResult({ policy, total, currency, label }: { policy: ShiftPolicy; total: bigint; currency: string; label: string }) {
  const {t,locale}=useLocale();
  const tier = 'tiers' in policy ? reachedTier(policy.tiers, total) : null;
  const rate = 'mode' in policy ? fixedRate(policy, total) : 0;
  const terms = 'mode' in policy
    ? `${formatMoneyShort(policy.fee_minor, currency,locale)} ${t('за выход','vardiya ücreti')}`
      + (rate || policy.rate_tiers?.length ? ` + ${pctBp(rate)} ${t('от выручки','ciro payı')}` : '')
    : tier && guaranteeCoversTier(policy, policy.tiers.indexOf(tier))
      ? `${t('Гарантия', 'Garanti')} ${formatMoneyShort(policy.floor_minor, currency,locale)}, ${t('премия','prim')} ${formatMoneyShort(tier.bonus_minor, currency,locale)}`
    : tier && `${pctBp(tier.rate_bp)} ${t('от выручки, гарантия','ciro payı, garanti')} ${formatMoneyShort(policy.floor_minor, currency,locale)}, ${t('премия','prim')} ${formatMoneyShort(tier.bonus_minor, currency,locale)}`;
  return <div className="pay-result">
    <span>{label}</span>
    <strong className="num">{formatMoneyShort(calculatePay(total, 0, 0, policy), currency,locale)}</strong>
    <small>{terms}</small>
  </div>;
}

export function PayExample({ currency, policy, previous, traineePolicy, automaticMode = false, loading = false }: {
  currency: string; policy: ShiftPolicy | null; previous?: ShiftPolicy | null; traineePolicy?: ShiftPolicy | null; automaticMode?: boolean; loading?: boolean;
}) {
  const {t,locale}=useLocale();
  const [revenue, setRevenue] = useState(() => String(parseMoney('10000', currency)));
  const [valid, setValid] = useState(true);
  const [staffCount, setStaffCount] = useState<1 | 2 | 3>(1);
  const automatic = policy && 'tiers' in policy ? policy.automatic : undefined;
  const staffTiers = automatic && staffCount !== 1 ? automatic.staffing[staffCount] : undefined;
  const oldTiers = previous && 'tiers' in previous && staffCount !== 1 ? previous.automatic?.staffing[staffCount] : undefined;
  const oldExample = previous && 'tiers' in previous && oldTiers ? { ...previous, tiers: oldTiers } : previous;
  const examplePolicy = staffTiers && policy && 'tiers' in policy ? { ...policy, tiers: staffTiers } : policy;
  const tierPolicy = automatic && examplePolicy && 'tiers' in examplePolicy ? examplePolicy : null;
  const shareFrom = tierPolicy && firstShareAboveFloor(tierPolicy);
  const needsRevenue = loading || !policy || [policy, traineePolicy].some(terms =>
    terms && ('tiers' in terms || fixedPayHasPercent(terms)));
  const canCalculate = !needsRevenue || valid;
  if (automaticMode && !policy && !loading && !traineePolicy) return null;
  const exampleLabel = t('Пример расчёта','Hesaplama örneği');
  const tiersLabel = t('Ступени оплаты','Ücret kademeleri');
  const tierColumns = [t('Касса от','Ciro eşiği'), t('Доля','Pay'), t('Премия','Prim')];
  const calculator = <>
    <div hidden={!needsRevenue}><Field label={(automatic || automaticMode ? t('Общая касса точки за день','Mağazanın günlük toplam cirosu') : t('Выручка за смену','Vardiya cirosu'))+', '+currencySymbol(currency)} error={!valid ? t('Введите сумму выручки','Ciro tutarını girin') : undefined}>{(id, describedBy) =>
      <MoneyInput id={id} value={revenue} currency={currency} describedBy={describedBy} placeholder="0"
        onChange={setRevenue} onValidityChange={setValid} />}</Field></div>
    <div aria-live="polite">
      {!loading && valid && !policy && !traineePolicy && <p className="pay-help">{t('Для расчёта проверьте поля схемы.','Hesaplama için plan alanlarını kontrol edin.')}</p>}
      {canCalculate && traineePolicy && <ExampleResult label={t('На стажировке','Staj sırasında')} currency={currency} total={BigInt(revenue || '0')} policy={traineePolicy} />}
      {canCalculate && oldExample && <ExampleResult label={t('Сейчас', 'Şimdi')} currency={currency} total={BigInt(revenue || '0')} policy={oldExample} />}
      {canCalculate && examplePolicy && <ExampleResult label={oldExample ? t('После пересчёта', 'Hesaplama sonrası') : traineePolicy !== undefined ? t('После стажировки','Stajdan sonra') : t('Сотрудник получит','Çalışanın kazancı')} currency={currency} total={BigInt(revenue || '0')} policy={examplePolicy} />}
    </div>
  </>;
  return <section className="pay-example" aria-label={automaticMode ? tiersLabel : exampleLabel}>
    <h4>{automaticMode ? tiersLabel : exampleLabel}</h4>
    {loading && <p className="pay-help" role="status">{t('Загружаем условия оплаты для выбранной точки…','Seçilen mağazanın ödeme koşulları yükleniyor…')}</p>}
    {automatic && Object.keys(automatic.staffing).length > 0 && <Field label={t('Сотрудников в примере', 'Örnek ekip büyüklüğü')}
      hint={t('Для просмотра. При сдаче кассы применяется шкала для фактического состава.', 'Yalnızca önizleme. Ciro gönderildiğinde gerçek ekibin kademeleri uygulanır.')}>{id =>
      <Select id={id} value={staffTiers ? staffCount : 1} onChange={e=>setStaffCount(Number(e.target.value) as 1 | 2 | 3)}>
        <option value="1">{t('1 сотрудник', '1 kişi')}</option>
        {automatic.staffing[2] && <option value="2">{t('2 сотрудника', '2 kişi')}</option>}
        {automatic.staffing[3] && <option value="3">{t('3 сотрудника', '3 kişi')}</option>}
      </Select>}
    </Field>}
    {tierPolicy && <>
      <p>{t('Гарантия за смену','Vardiya garantisi')} <strong>{formatMoneyShort(tierPolicy.floor_minor, currency, locale)}</strong></p>
      <p className="pay-help">{shareFrom !== null
        ? t(`Процент впервые превысит гарантию при кассе ${formatMoneyShort(shareFrom, currency, locale)}. Премия начисляется сверху.`,
          `Pay ilk kez ${formatMoneyShort(shareFrom, currency, locale)} ciroda garantiyi aşar. Prim ayrıca eklenir.`)
        : t('Каждому начисляется большая из сумм — гарантия или процент от кассы. Премия добавляется сверху.',
          'Garanti ile ciro payından yüksek olanı ödenir. Prim ayrıca eklenir.')}</p>
      <div className="pay-preview-tier-wrap">
        <table className="pay-preview-tiers" role="table" aria-label={tiersLabel}>
          <thead role="rowgroup"><tr role="row">{tierColumns.map(label =>
            <th key={label} role="columnheader" scope="col">{label}</th>)}</tr></thead>
          <tbody role="rowgroup">{tierPolicy.tiers.map((tier, i) => {
            const values = [formatMoneyShort(tier.from_minor, currency, locale), guaranteeCoversTier(tierPolicy, i)
              ? <>{t('Гарантия', 'Garanti')} <span className="faint">({pctBp(tier.rate_bp)})</span></> : pctBp(tier.rate_bp), formatMoneyShort(tier.bonus_minor, currency, locale)];
            return <tr key={tier.from_minor} role="row">{values.map((value, index) => <td key={tierColumns[index]} role="cell">
              <span className="pay-preview-label" aria-hidden="true">{tierColumns[index]}</span>
              <span className="pay-preview-value">{value}</span>
            </td>)}</tr>;
          })}</tbody>
        </table>
      </div>
    </>}
    {automaticMode ? <details className="pay-explanation" open={Boolean(previous)}><summary>{exampleLabel}</summary>{calculator}</details> : calculator}
  </section>;
}

export const payTiming = 'При сдаче выручки применяются условия, действовавшие в день смены. Принятые и ранее открытые смены сохраняют свои условия.';
