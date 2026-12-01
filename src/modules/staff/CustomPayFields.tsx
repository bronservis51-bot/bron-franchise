import type { Dispatch, SetStateAction } from 'react';
import { HelpTip } from '../../ui/HelpTip';
import { useLocale } from '../../platform/locale';
import { X } from 'lucide-react';
import { Button, Field, Input, MoneyInput } from '../../ui';
import type { CustomShiftPay } from './api';
import type { FixedPayPolicy, PayPolicy } from './Motivation';

export const maxPolicyMinor = 99_999_999_999;
const maxTiers = 20;
const nameLimit = 100;

type Money = { minor: string; valid: boolean };
type RateTier = { id: string; from: Money; rate: string };
type Tier = RateTier & { bonus: Money };
export type CustomPayDraft = { name: string; floor: Money; tiers: Tier[] };
type FixedPayDraft = { fee: Money; tiers: RateTier[] };

function money(minor = 0): Money { return { minor: String(minor), valid: true }; }

function newTier(id: string): Tier { return { id, from: money(), rate: '0', bonus: money() }; }

export function fixedPayDraft(policy?: FixedPayPolicy): FixedPayDraft {
  const tiers = policy?.rate_tiers ?? [{ from_minor: 0, rate_bp: policy?.rate_bp ?? 0 }];
  return {
    fee: { minor: policy ? String(policy.fee_minor) : '', valid: true },
    tiers: tiers.map((tier, i) => ({ id: `tier-${i}`, from: money(tier.from_minor), rate: String(tier.rate_bp / 100).replace('.', ',') })),
  };
}

export function customPayDraft(policy?: (PayPolicy & { name?: string }) | null): CustomPayDraft {
  return {
    name: policy?.name ?? '', floor: money(policy?.floor_minor),
    tiers: policy?.tiers.map((t, i) => ({ id: `tier-${i}`, from: money(t.from_minor), rate: String(t.rate_bp / 100).replace('.', ','), bonus: money(t.bonus_minor) }))
      ?? [newTier('first')],
  };
}

export function validPolicyMoney(value: Money, limit = maxPolicyMinor) {
  const minor = Number(value.minor);
  return value.valid && Number.isSafeInteger(minor) && minor >= 0 && minor <= limit;
}

export function percentToBp(value: string): number | null {
  const input = value.trim();
  if (input && !/^\d+(?:[,.]\d{1,2})?$/.test(input)) return null;
  const percent = Number(input.replace(',', '.'));
  return percent >= 0 && percent <= 100 ? Math.round(percent * 100) : null;
}

function ratePolicy(tierDraft: RateTier[]) {
  if (!tierDraft.length || tierDraft.length > maxTiers) return null;
  const tiers = [];
  for (const [index, tier] of tierDraft.entries()) {
    const rate = percentToBp(tier.rate);
    const from = Number(tier.from.minor);
    if (rate === null || !validPolicyMoney(tier.from) || (index ? from <= tiers[index - 1].from_minor : from !== 0)) return null;
    tiers.push({ from_minor: from, rate_bp: rate });
  }
  return tiers;
}

function validFixedFee(draft: FixedPayDraft, fixedOnly: boolean, feeLimit: number) {
  return validPolicyMoney(draft.fee, !fixedOnly && draft.tiers.length > 1 ? maxPolicyMinor : feeLimit);
}

export function fixedPayPolicy(draft: FixedPayDraft, fixedOnly: boolean, feeLimit = maxPolicyMinor): FixedPayPolicy | null {
  if (!validFixedFee(draft, fixedOnly, feeLimit) || (fixedOnly && !draft.fee.minor)) return null;
  const fee_minor = Number(draft.fee.minor);
  if (fixedOnly) return { mode: 'legacy', fee_minor, rate_bp: 0 };
  const tiers = ratePolicy(draft.tiers);
  if (!tiers) return null;
  return { mode: 'legacy', fee_minor, rate_bp: tiers[0].rate_bp, ...(tiers.length > 1 ? { rate_tiers: tiers } : {}) };
}

export function tierPolicy(draft: CustomPayDraft): PayPolicy | null {
  const tiers = ratePolicy(draft.tiers);
  if (!tiers || !validPolicyMoney(draft.floor) || draft.tiers.some(tier => !validPolicyMoney(tier.bonus))) return null;
  return { floor_minor: Number(draft.floor.minor),
    tiers: tiers.map((tier, i) => ({ ...tier, bonus_minor: Number(draft.tiers[i].bonus.minor) })) };
}

export function customPayPolicy(draft: CustomPayDraft): CustomShiftPay | null {
  const policy = tierPolicy(draft);
  const name = draft.name.trim();
  return policy && name && name.length <= nameLimit ? { name, ...policy } : null;
}

export function currencySymbol(currency: string) {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).find(part => part.type === 'currency')?.value ?? currency;
}

function PolicyMoney({ label, value, currency, onChange, error, help }: {
  label: string; value: Money; currency: string; onChange: (value: Money) => void; error?: string; help?:string;
}) {
  const {t}=useLocale();
  const message = error ?? (validPolicyMoney(value) ? undefined : t('Проверьте сумму','Tutarı kontrol edin'));
  return <Field label={label} error={message} help={help}>
    {(id, describedBy) => <MoneyInput id={id} describedBy={describedBy} invalid={Boolean(message)}
      value={value.minor} currency={currency} placeholder="0"
      onChange={minor => onChange({ minor, valid: true })}
      onValidityChange={valid => { if (!valid) onChange({ ...value, valid: false }); }} />}
  </Field>;
}

function PayTierFields({ tiers, currency, updateTier, addTier, removeTier, withBonus = false }: {
  tiers: (RateTier & { bonus?: Money })[]; currency: string;
  updateTier: (id: string, next: Partial<Tier>) => void;
  addTier: () => void; removeTier: (id: string) => void; withBonus?: boolean;
}) {
  const { t } = useLocale();
  const unit = currencySymbol(currency);
  const title = t('Ступени оплаты','Ücret kademeleri');
  const revenueHelp = t('Достигнутый порог определяет процент от всей выручки смены.',
    'Ulaşılan eşik vardiyanın tüm cirosunun yüzdesini belirler.');
  return <>
    <div className="pay-tier-wrap">
      <div className="pay-tier-mobile-help">{title}
        <HelpTip label={t('Как читать ступени','Kademeler nasıl okunur')}>{withBonus
          ? t('Достигнутый порог определяет процент от всей выручки и премию за смену.', 'Ulaşılan eşik tüm cironun yüzdesini ve vardiya primini belirler.')
          : revenueHelp}</HelpTip></div>
      <table className="pay-tier-grid" aria-label={title}>
        <thead><tr><th scope="col">{t('Выручка от','Ciro eşiği')}, {unit}<HelpTip label={t('Порог выручки','Ciro eşiği')}>{t('При этой выручке начинает действовать строка.','Bu cirodan itibaren satırdaki koşullar uygulanır.')}</HelpTip></th>
          <th scope="col">{t('Доля, %','Pay, %')}<HelpTip label={t('Доля выручки','Ciro payı')}>{t('Процент применяется ко всей выручке смены.','Yüzde vardiyanın tüm cirosuna uygulanır.')}</HelpTip></th>
          {withBonus && <th scope="col">{t('Премия','Prim')}, {unit}<HelpTip label={t('Премия за смену','Vardiya primi')}>{t('Прибавляется к гарантии или проценту достигнутой ступени.','Ulaşılan kademenin garantisine veya yüzde tutarına eklenir.')}</HelpTip></th>}
          <th scope="col"><span className="sr-only">{t('Действие','İşlem')}</span></th></tr></thead>
        <tbody>{tiers.map((tier, index) => {
          const fromError = index > 0 && Number(tier.from.minor) <= Number(tiers[index - 1].from.minor)
            ? t('Порог должен быть выше предыдущего', 'Eşik bir önceki eşikten yüksek olmalıdır') : undefined;
          const rateError = percentToBp(tier.rate) === null
            ? t('Введите число от 0 до 100 с точностью до сотых', '0 ile 100 arasında en fazla iki ondalık basamaklı bir sayı girin') : undefined;
          const row = t('Ступень','Kademe')+' '+(index+1);
          const fromLabel = row+'. '+t('Выручка от','Ciro eşiği')+', '+unit;
          const rateLabel = (index > 0 || withBonus ? row+'. ' : '') + t('Доля выручки, %','Ciro payı, %');
          return <tr key={tier.id}>
            <td>{index === 0 ? <span className="pay-from-zero"><span className="sr-only">{fromLabel}: </span>0</span>
              : <PolicyMoney label={fromLabel} value={tier.from} currency={currency} error={fromError}
                onChange={from => updateTier(tier.id, { from })} />}</td>
            <td><Field label={rateLabel} error={rateError}>{(id, describedBy) =>
              <Input id={id} inputMode="decimal" value={tier.rate} aria-describedby={describedBy}
                aria-invalid={Boolean(rateError) || undefined} onChange={e => updateTier(tier.id, { rate: e.target.value })} />}</Field></td>
            {tier.bonus && <td><PolicyMoney label={row+'. '+t('Премия','Prim')+', '+unit} value={tier.bonus} currency={currency}
              onChange={bonus => updateTier(tier.id, { bonus })} /></td>}
            <td>{index > 0 && <Button size="sm" variant="ghost" aria-label={t(`Убрать ступень ${index + 1}`, `${index + 1}. kademeyi kaldır`)}
              onClick={() => removeTier(tier.id)}><X size={16} aria-hidden /></Button>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {tiers.length < maxTiers && <Button size="sm" onClick={addTier}>{t('Добавить ступень','Kademe ekle')}</Button>}
  </>;
}

export function FixedPayFields({ currency, draft, setDraft, fixedOnly, canEditTiers = true, feeLimit = maxPolicyMinor }: {
  currency: string; draft: FixedPayDraft; setDraft: Dispatch<SetStateAction<FixedPayDraft>>;
  fixedOnly: boolean; canEditTiers?: boolean; feeLimit?: number;
}) {
  const { t } = useLocale();
  const invalidFee = !validFixedFee(draft, fixedOnly, feeLimit);
  const updateTier = (id: string, next: Partial<RateTier>) => setDraft(current => ({ ...current,
    tiers: current.tiers.map(tier => tier.id === id ? { ...tier, ...next } : tier),
  }));
  const rate = draft.tiers[0].rate;
  const invalidRate = percentToBp(rate) === null;
  return <div className="pay-fields">
    <div className="pay-field-grid">
      <Field label={t('Ставка за выход','Vardiya ücreti')+', '+currencySymbol(currency)} required={fixedOnly}
        help={t('Начисляется один раз за рабочий день.','İş günü başına bir kez hesaplanır.')}
        error={invalidFee ? t('Проверьте сумму','Tutarı kontrol edin') : undefined}>{(id, describedBy) =>
        <MoneyInput key={String(fixedOnly)} id={id} describedBy={describedBy} value={draft.fee.minor} currency={currency}
          invalid={invalidFee} placeholder="0" preserveBlank
          onChange={minor => setDraft(current => ({ ...current, fee: { minor, valid: true } }))}
          onValidityChange={valid => setDraft(current => ({ ...current, fee: { ...current.fee, valid } }))} />}</Field>
      {!fixedOnly && !canEditTiers && <Field label={t('Доля выручки, %','Ciro payı, %')}
        help={t('Процент от выручки смены прибавляется к ставке.','Vardiyanın ciro yüzdesi vardiya ücretine eklenir.')}
        error={invalidRate ? t('Введите число от 0 до 100 с точностью до сотых', '0 ile 100 arasında en fazla iki ondalık basamaklı bir sayı girin') : undefined}>{(id, describedBy) =>
        <Input id={id} inputMode="decimal" value={rate} aria-describedby={describedBy}
          aria-invalid={invalidRate || undefined} onChange={e => updateTier(draft.tiers[0].id, { rate: e.target.value })} />}</Field>}
    </div>
    {!fixedOnly && canEditTiers && <PayTierFields tiers={draft.tiers} currency={currency} updateTier={updateTier}
      addTier={() => {
        const tier = { id: crypto.randomUUID(), from: money(), rate: '0' };
        setDraft(current => ({ ...current, tiers: [...current.tiers, tier] }));
      }}
      removeTier={id => setDraft(current => ({ ...current, tiers: current.tiers.filter(tier => tier.id !== id) }))} />}
  </div>;
}

export function CustomPayFields({ currency, draft, setDraft, named = true }: {
  currency: string; draft: CustomPayDraft; setDraft: Dispatch<SetStateAction<CustomPayDraft>>; named?: boolean;
}) {
  const {t}=useLocale();
  const unit = currencySymbol(currency);
  const updateTier = (id: string, next: Partial<Tier>) => setDraft(current => ({ ...current,
    tiers: current.tiers.map(tier => tier.id === id ? { ...tier, ...next } : tier),
  }));
  return <div className="pay-fields">
    {named && <Field label={t('Название схемы','Plan adı')} help={t('Так условия будут подписаны в карточке сотрудника.','Bu ad çalışanın kartında gösterilir.')} required hint={!draft.name.trim() ? 'Введите название для сохранения условий.' : undefined}>{(id, describedBy) =>
      <Input id={id} aria-describedby={describedBy} value={draft.name} maxLength={nameLimit}
      placeholder="Например, старший продавец" onChange={e => {
        const name = e.target.value;
        setDraft(current => ({ ...current, name }));
      }} />}</Field>}
    <PolicyMoney label={t('Гарантия за смену','Vardiya garantisi')+', '+unit} help={t('Минимум за смену до начисления премии.','Prim eklenmeden önceki asgari vardiya ücreti.')} value={draft.floor} currency={currency}
      onChange={floor => setDraft(current => ({ ...current, floor }))} />
    <PayTierFields tiers={draft.tiers} currency={currency} updateTier={updateTier} withBonus
      addTier={() => {
        const tier = newTier(crypto.randomUUID());
        setDraft(current => ({ ...current, tiers: [...current.tiers, tier] }));
      }}
      removeTier={id => setDraft(current => ({ ...current, tiers: current.tiers.filter(tier => tier.id !== id) }))} />
  </div>;
}
