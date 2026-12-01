import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { command, toAppError } from '../../platform/backend';
import { sameJson } from '../../platform/offline';
import { formatMoneyShort } from '../../platform/money';
import { useLocale, type UiLocale } from '../../platform/locale';
import { Button, Card, ConfirmDialog, DataState, Field, Input, Select } from '../../ui';
import { CustomPayFields, FixedPayFields, customPayDraft, fixedPayDraft, fixedPayPolicy, tierPolicy } from './CustomPayFields';
import { pctBp } from './api';
import { fixedPayHasPercent, type FixedPayPolicy, type ShiftPolicy } from './Motivation';

export type NamedPay = ShiftPolicy & {name:string};
export type PayScheme = { id:string; version:number; active:boolean; policy:NamedPay };

export function usePaySchemes(partner:string, enabled=true) {
  return useQuery({queryKey:['pay-schemes',partner],enabled,queryFn:()=>command<PayScheme[]>('pay_scheme_list',{partner})});
}

function usePayDraft(initial?:ShiftPolicy) {
  const fixed = initial && 'mode' in initial ? initial : null;
  const [mode,setMode] = useState<'fixed-only'|'fixed'|'tiers'>(fixed ? fixedPayHasPercent(fixed) ? 'fixed' : 'fixed-only' : 'tiers');
  const [tiers,setTiers] = useState(()=>customPayDraft(initial && 'tiers' in initial ? initial : undefined));
  const [fixedDraft,setFixedDraft] = useState(() => fixedPayDraft(fixed ?? undefined));
  const policy = mode === 'tiers' ? tierPolicy(tiers) : fixedPayPolicy(fixedDraft, mode === 'fixed-only');
  return { mode,setMode,tiers,setTiers,fixedDraft,setFixedDraft,policy };
}

function PayDraftFields({draft,currency}:{draft:ReturnType<typeof usePayDraft>;currency:string}) {
  const {t}=useLocale();
  return <>
    <Field label={t('Способ расчёта','Hesaplama yöntemi')}>{id=>
      <Select id={id} value={draft.mode} onChange={e => {
        draft.setMode(e.target.value as typeof draft.mode);
        draft.setFixedDraft(current => ({ ...current, fee: { ...current.fee, valid: true } }));
      }}>
        <option value="tiers">{t('По ступеням выручки','Ciro kademelerine göre')}</option>
        <option value="fixed-only">{t('Фикс','Sabit ücret')}</option>
        <option value="fixed">{t('Фикс + процент','Sabit ücret + yüzde')}</option>
      </Select>}</Field>
    {draft.mode==='tiers' ? <CustomPayFields named={false} currency={currency} draft={draft.tiers} setDraft={draft.setTiers} />
      : <FixedPayFields currency={currency} draft={draft.fixedDraft} setDraft={draft.setFixedDraft} fixedOnly={draft.mode === 'fixed-only'} />}
  </>;
}

export function fixedSchemeTerms(policy: FixedPayPolicy, currency: string, locale: UiLocale) {
  const fee = formatMoneyShort(policy.fee_minor, currency, locale);
  if (policy.rate_tiers?.length) return locale === 'tr-TR'
    ? `${fee} + ciro kademelerine göre yüzde` : `${fee} + процент по ступеням выручки`;
  return fee + (policy.rate_bp ? ' + ' + pctBp(policy.rate_bp) : '');
}

export function SchemeEditor({partner,scheme,currency,initial,onClose}:{partner:string;scheme?:PayScheme;currency:string;initial?:ShiftPolicy;onClose:()=>void}) {
  const {t}=useLocale();const qc=useQueryClient();
  const [name,setName]=useState(scheme?.policy.name ?? initial?.name ?? '');
  const [active,setActive]=useState(scheme?.active ?? true);
  const draft=usePayDraft(scheme?.policy ?? initial);
  const policy={...draft.policy,name:name.trim()};
  const save=useMutation({mutationFn:()=>command('pay_scheme_save',{partner,scheme:scheme?.id ?? null,expected_version:scheme?.version ?? 0,
    policy,active}),onSuccess:async()=>{await qc.invalidateQueries({queryKey:['pay-schemes',partner]});onClose();},
    onError:error=>{if(toAppError(error).code==='version-conflict')void qc.invalidateQueries({queryKey:['pay-schemes',partner]});}});
  const original=scheme?.policy ?? initial;
  const [originalFormula] = useState(() => {
    if (!original) return draft.policy;
    const formula = { ...original };
    delete formula.name;
    return formula;
  });
  const dirty=name!==(original?.name ?? '') || active!==(scheme?.active ?? true)
    || !draft.policy || !sameJson(draft.policy,originalFormula);
  return <ConfirmDialog open title={scheme?t('Изменить схему','Planı düzenle'):t('Новая схема','Yeni plan')} dirty={dirty}
    cancelLabel={t('Отмена','İptal')} confirmLabel={t('Сохранить схему','Planı kaydet')} onClose={onClose}
    disabled={!name.trim() || !draft.policy} busy={save.isPending} onConfirm={()=>save.mutate()} error={save.error}>
    <div className="pay-settings"><div className="pay-layout">
      <Field label={t('Название схемы','Plan adı')} required help={t('Это название будет видно в списке и у сотрудников, которым назначена схема.','Bu ad listede ve planın atandığı çalışanın kartında görünür.')}>{id=>
        <Input id={id} maxLength={100} value={name} onChange={e=>setName(e.target.value)} />}</Field>
      <PayDraftFields draft={draft} currency={currency}/>
      {scheme && <Field label={t('Доступность схемы','Plan durumu')} help={t('Архивная схема сохраняется у тех, кому её уже назначили.','Arşivlenen plan mevcut atamalarda geçerli kalır.')}>{id=>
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
