import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { command, toAppError } from '../../platform/backend';
import { sameJson } from '../../platform/offline';
import { formatMoneyShort } from '../../platform/money';
import { useLocale, type UiLocale } from '../../platform/locale';
import { Button, Card, Checkbox, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { CustomPayFields, FixedPayFields, customPayDraft, fixedPayDraft, fixedPayPolicy, tierPolicy } from './CustomPayFields';
import { locationPayPolicies, pctBp } from './api';
import { PayExample, fixedPayHasPercent, type FixedPayPolicy, type PayPolicy, type ShiftPolicy } from './Motivation';

export type NamedPay = ShiftPolicy & {name:string};
export type PayScheme = { id:string; version:number; active:boolean; policy:NamedPay };

export function usePaySchemes(partner:string, enabled=true) {
  return useQuery({queryKey:['pay-schemes',partner],enabled,queryFn:()=>command<PayScheme[]>('pay_scheme_list',{partner})});
}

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

export function fixedSchemeTerms(policy: FixedPayPolicy, currency: string, locale: UiLocale) {
  const fee = formatMoneyShort(policy.fee_minor, currency, locale);
  if (policy.rate_tiers?.length) return locale === 'tr-TR'
    ? `${fee} + ciro kademelerine göre yüzde` : `${fee} + процент по ступеням выручки`;
  return fee + (policy.rate_bp ? ' + ' + pctBp(policy.rate_bp) : '');
}

export function SchemeEditor({partner,scheme,currency,initial,onClose}:{partner:string;scheme?:PayScheme;currency:string;initial?:ShiftPolicy;onClose:()=>void}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const original = scheme?.policy ?? initial;
  const savedAutomatic = original && 'tiers' in original && original.automatic ? original : undefined;
  const [name, setName] = useState(original?.name ?? '');
  const [active, setActive] = useState(scheme?.active ?? true);
  const [createAutomatic, setCreateAutomatic] = useState(false);
  const [pointId, setPointId] = useState('');
  const draft = usePayDraft(original);
  const automatic = Boolean(savedAutomatic || createAutomatic);
  const points = useQuery({
    queryKey: ['location-pay', partner], enabled: automatic,
    queryFn: () => locationPayPolicies(partner),
  });
  const rublePoints = points.data?.filter(point => point.currency === 'RUB') ?? [];
  const point = rublePoints.find(item => item.location_id === (savedAutomatic?.automatic?.location_id ?? pointId));
  const selectedPointId = point?.location_id;
  const automaticDraft = useAutomaticPayDraft(createAutomatic ? selectedPointId : undefined);
  const formula = automatic ? savedAutomatic ?? automaticDraft.policy : draft.policy;
  const policy = { ...formula, name: name.trim() };
  const save = useMutation({
    mutationFn: () => command('pay_scheme_save', { partner, scheme: scheme?.id ?? null, expected_version: scheme?.version ?? 0, policy, active }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['pay-schemes', partner] }); onClose(); },
    onError: error => { if (toAppError(error).code === 'version-conflict') void qc.invalidateQueries({ queryKey: ['pay-schemes', partner] }); },
  });
  const [originalFormula] = useState(() => {
    if (!original) return draft.policy;
    const formula = { ...original };
    delete formula.name;
    return formula;
  });
  const formulaChanged = automatic ? !savedAutomatic : !draft.policy || !sameJson(draft.policy, originalFormula);
  const dirty = name !== (original?.name ?? '') || active !== (scheme?.active ?? true) || formulaChanged;
  return <ConfirmDialog open title={scheme?t('Изменить схему','Planı düzenle'):t('Новая схема','Yeni plan')} dirty={dirty}
    cancelLabel={t('Отмена','İptal')} confirmLabel={t('Сохранить схему','Planı kaydet')} onClose={onClose}
    disabled={!name.trim() || !formula || (createAutomatic && !automaticDraft.canSave)} busy={save.isPending} onConfirm={()=>save.mutate()} error={save.error}>
    <div className="pay-settings"><div className="pay-layout">
      <Field label={t('Название схемы','Plan adı')} required help={t('Название видно в списке схем и на точке, которой назначена схема.','Bu ad plan listesinde ve planın atandığı mağazada görünür.')}>{id=>
        <Input id={id} maxLength={100} value={name} onChange={e=>setName(e.target.value)} />}</Field>
      <Field label={t('Способ расчёта', 'Hesaplama yöntemi')}>{id =>
        <Select id={id} value={automatic ? 'automatic' : draft.mode} disabled={Boolean(savedAutomatic)} onChange={event => {
          const method = event.target.value;
          setCreateAutomatic(method === 'automatic');
          if (isManualPayMethod(method)) draft.changeMode(method);
        }}>
          <option value="tiers">{t('По ступеням выручки', 'Ciro kademelerine göre')}</option>
          <option value="fixed-only">{t('Фикс', 'Sabit ücret')}</option>
          <option value="fixed">{t('Фикс + процент', 'Sabit ücret + yüzde')}</option>
          {(savedAutomatic || !original) && <option value="automatic">{t('Автоматический расчёт', 'Otomatik hesaplama')}</option>}
        </Select>}
      </Field>
      {savedAutomatic && <>
        <p className="pay-help">{point?.location_name ?? t('Схема привязана к исходной точке.', 'Plan ilk mağazaya bağlıdır.')}</p>
        <PayExample currency="RUB" policy={savedAutomatic} automaticMode />
      </>}
      {createAutomatic && <>
        <DataState query={points} skeleton={1}>{() => rublePoints.length
          ? <Field label={t('Торговая точка', 'Mağaza')} required>{id =>
            <Select id={id} value={selectedPointId ?? ''} onChange={event => {
              setPointId(event.target.value);
              automaticDraft.acceptStarter(false);
            }}>
              <option value="">{t('Выберите точку', 'Mağaza seçin')}</option>
              {rublePoints.map(item => <option key={item.location_id} value={item.location_id}>{item.location_name}</option>)}
            </Select>}
          </Field>
          : <p className="pay-help">{t('Для автоматического расчёта нужна точка с выручкой в рублях.', 'Otomatik hesaplama için cirosu ruble olan bir mağaza gerekir.')}</p>}
        </DataState>
        <AutomaticPayDraftPreview draft={automaticDraft} />
      </>}
      {!automatic && <ManualPayFields draft={draft} currency={currency} />}
      {scheme && <Field label={t('Доступность схемы','Plan durumu')} help={t('Архивная схема сохраняется в уже сделанных назначениях точек.','Arşivlenen plan mevcut mağaza atamalarında geçerli kalır.')}>{id=>
        <Select id={id} value={active?'on':'off'} onChange={e=>setActive(e.target.value==='on')}>
          <option value="on">{t('Доступна для выбора','Seçilebilir')}</option><option value="off">{t('В архиве','Arşivde')}</option>
        </Select>}</Field>}
    </div></div>
  </ConfirmDialog>;
}

export function PayCatalogue({partner,currency}:{partner:string;currency:string}) {
  const {t,locale}=useLocale();const schemes=usePaySchemes(partner);
  const [editing,setEditing]=useState<PayScheme|'new'|null>(null);
  return <Card title={t('Схемы оплаты','Ücret planları')} className="pay-settings">
    <div className="pay-layout">
      <Button size="sm" onClick={()=>setEditing('new')}>{t('Создать схему','Plan oluştur')}</Button>
      <DataState query={schemes}>{list=>list.length ? <ul className="list">
        {list.map(s=><li key={s.id} className="pay-scheme-item">
          <div><strong>{s.policy.name}</strong>{!s.active && <span className="faint"> · {t('В архиве','Arşivde')}</span>}
            <div className="faint">{'mode' in s.policy
              ? fixedSchemeTerms(s.policy,currency,locale)
              : t('Гарантия','Garanti')+' '+formatMoneyShort(s.policy.floor_minor,currency,locale)+' · '+t('ступеней','kademe')+' '+s.policy.tiers.length}</div></div>
          <Button size="sm" onClick={()=>setEditing(s)}>{t('Изменить схему','Planı düzenle')}</Button>
        </li>)}</ul> : <p className="pay-help">{t('Сохранённых схем пока нет.','Henüz kayıtlı plan yok.')}</p>}</DataState>
      {editing && <SchemeEditor partner={partner} scheme={editing==='new'?undefined:editing} currency={currency} onClose={()=>setEditing(null)}/>}
    </div>
  </Card>;
}
