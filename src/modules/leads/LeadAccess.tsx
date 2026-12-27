import {useState} from 'react';
import {useMutation, useQuery} from '@tanstack/react-query';
import {command} from '../../platform/backend';
import {formatDateTime} from '../../platform/dates';
import {Button, Checkbox, ConfirmDialog, Field, Input} from '../../ui';
import {CopyCredential} from '../../ui/CredentialFields';
import {useToast} from '../../ui/toast';
import {LeadWebhook} from './LeadWebhook';
import {createLeadKey} from './leadKey';

type Access = {id:string|null; enabled:boolean; expires_at:string|null};
const manage = (action:'status'|'enable'|'revoke',code:string|null=null,expected:string|null=null) =>
  command<Access>('lead_api_manage',{action,code,expected_id:expected});

function ApiLinks() {
  const docs='https://api.bronservis.ru/docs/';
  return <div style={{overflowWrap:'anywhere'}}>
    <strong>Адрес API</strong>
    <div className="mono">https://api.bronservis.ru/v1</div>
    <div className="row"><a href={docs} target="_blank" rel="noreferrer">Документация</a>
      <CopyCredential kind="docs" value={docs} compact /></div>
    <a href={docs+'#sandbox'} target="_blank" rel="noreferrer">Открыть песочницу</a>
    <p className="account-issued-hint">Для проверки на вымышленных заявках рабочий ключ не нужен.</p>
    <details><summary>Для разработчика</summary>
      <p><a href="https://api.bronservis.ru/openapi.json" target="_blank" rel="noreferrer">OpenAPI</a></p>
      <a href={import.meta.env.BASE_URL+'BronService-Candidates-API-1.2.zip'} download>Локальные примеры (ZIP)</a>
    </details>
  </div>;
}

export function LeadAccess({close}:{close:()=>void}) {
  const toast=useToast();
  const [external,setExternal]=useState(false);
  const [code,setCode]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [issued,setIssued]=useState<{secret:string; until:string}>();
  const [visible,setVisible]=useState(false);
  const state=useQuery({queryKey:['candidate-api'],queryFn:()=>manage('status'),gcTime:0,retry:false,
    refetchOnWindowFocus:false,refetchOnReconnect:false});
  const current=state.data;
  const active=current?.enabled;
  const save=useMutation({
    retry:false, gcTime:0,
    mutationFn:async()=>{
      if (!current || !confirmed) return;
      if (active) {
        await manage('revoke',null,current.id);
        toast('Доступ отозван');
        close();
      } else if (external) {
        await manage('enable',code.trim(),current.id);
        toast('Доступ к заявкам включён');
        close();
      } else {
        // Only the fingerprint is sent. Never put the secret into the query or mutation cache.
        const key=await createLeadKey();
        const result=await manage('enable',key.code,current.id);
        if (!result.enabled || !result.expires_at) throw new Error('Проверьте состояние доступа');
        setIssued({secret:key.secret,until:result.expires_at});
      }
    },
    onError:()=>{setConfirmed(false);void state.refetch();},
  });

  if (issued) return <ConfirmDialog key="issued" open title="Ключ создан" cancelLabel="Закрыть" onClose={close}>
    <div className="account-issued-content">
      <strong>Сохраните ключ сейчас. После закрытия окна его нельзя будет посмотреть.</strong>
      <div className="credential-fields">
        <div className="credential-value access-message"><strong className="mono" translate="no">{visible?issued.secret:'••••••••'}</strong></div>
        <CopyCredential kind="apiKey" value={issued.secret} onFailure={()=>setVisible(true)} />
        <Button size="sm" variant="ghost" onClick={()=>setVisible(!visible)}>{visible?'Скрыть':'Показать'}</Button>
      </div>
      <div>Ключ действует до {formatDateTime(issued.until)}. Сохраните его в хранилище секретов вашей системы. Не отправляйте в чат или ИИ.</div>
      <ApiLinks />
      <LeadWebhook issuedKey={issued.secret} />
    </div>
  </ConfirmDialog>;

  return <ConfirmDialog key="access" open title="Доступ к API заявок" onClose={()=>{if(!save.isPending) close();}}
    confirmLabel={active?'Отозвать доступ':external?'Подключить':'Создать ключ'} danger={active}
    disabled={!current || state.isFetching || !confirmed || (!active && external && !/^bron1-[0-9a-f]{64}$/.test(code.trim()))}
    busy={save.isPending} error={state.error??save.error} onConfirm={()=>save.mutate()}>
    {state.isLoading && <p>Проверяем подключение…</p>}
    {current && <div className="account-issued-content">
      <ApiLinks />
      {active ? <>
        <LeadWebhook />
        <strong>Ключ действует до {formatDateTime(current.expires_at!)}.</strong>
        <div>Для замены отзовите ключ и создайте новый. После отзыва система продаж потеряет доступ. Внесённые изменения сохранятся.</div>
      </> : <>
        <div>Ключ на 90 дней позволит читать и изменять оригиналы всех заявок кандидатов, включая старые, ручные и корзину. Система сможет добавлять, удалять в корзину и восстанавливать заявки.</div>
        <div>
          <Button size="sm" variant="ghost" disabled={save.isPending} onClick={()=>{
            setExternal(!external);setCode('');setConfirmed(false);
          }}>{external?'Создать ключ в кабинете':'У меня есть код подключения'}</Button>
          {external && <Field label="Код из pairing.txt">{id=><Input id={id} autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder="bron1-…" value={code} onChange={e=>{setCode(e.target.value);setConfirmed(false);}} />}</Field>}
        </div>
      </>}
      <Checkbox checked={confirmed} onChange={setConfirmed}
        label={active?'Отключить систему продаж':external?'Я проверил код и разрешаю доступ':'Разрешаю доступ ко всем заявкам кандидатов'} />
    </div>}
  </ConfirmDialog>;
}
