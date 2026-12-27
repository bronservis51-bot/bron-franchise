import {useState} from 'react';
import {useMutation, useQuery} from '@tanstack/react-query';
import {command} from '../../platform/backend';
import {formatDateTime} from '../../platform/dates';
import {Checkbox, ConfirmDialog, Field, Input} from '../../ui';
import {useToast} from '../../ui/toast';

type Access = {id:string|null; enabled:boolean; expires_at:string|null};
const manage = (action:'status'|'enable'|'revoke',code:string|null=null,expected:string|null=null) =>
  command<Access>('lead_api_manage',{action,code,expected_id:expected});

export function LeadAccess({close}:{close:()=>void}) {
  const toast=useToast();
  const [code,setCode]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const state=useQuery({queryKey:['candidate-api'],queryFn:()=>manage('status'),gcTime:0,retry:false,refetchOnWindowFocus:false});
  const current=state.data;
  const active=current?.enabled;
  const save=useMutation({
    mutationFn:()=>manage(active?'revoke':'enable',active?null:code.trim(),current?.id??null),
    onSuccess:result=>{toast(result.enabled?'Доступ к заявкам включён':'Доступ отозван');close();},
  });
  return <ConfirmDialog open title="Доступ к API заявок" onClose={()=>{if(!save.isPending) close();}}
    confirmLabel={active?'Отозвать доступ':'Подключить на 90 дней'} danger={active}
    disabled={!current || state.isFetching || !confirmed || (!active && !/^bron1-[0-9a-f]{64}$/.test(code.trim()))}
    busy={save.isPending} error={state.error??save.error} onConfirm={()=>save.mutate()}>
    {state.isLoading && <p>Проверяем подключение…</p>}
    {current && <>
      {active ? <p>Доступ действует до {formatDateTime(current.expires_at!)}. После отзыва система продаж потеряет доступ. Уже внесённые изменения сохранятся.</p> :
        <Field label="Код подключения от директора">{id=><Input id={id} autoComplete="off" autoCapitalize="none" spellCheck={false}
          placeholder="bron1-…" value={code} onChange={e=>{setCode(e.target.value);setConfirmed(false);}} />}</Field>}
      <p>Внешняя система сможет читать и изменять все карточки кандидатов, включая контакты, заметки, старые и ручные заявки. Она сможет добавлять заявки, отправлять их в корзину и восстанавливать.</p>
      <Checkbox checked={confirmed} onChange={setConfirmed} label={active?'Отключить систему продаж':'Я проверил код с директором и разрешаю доступ'} />
    </>}
  </ConfirmDialog>;
}
