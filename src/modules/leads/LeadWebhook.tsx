import {useState} from 'react';
import {Button, Checkbox, Field, Input} from '../../ui';
import {CopyCredential} from '../../ui/CredentialFields';

type Hook={enabled:boolean;url?:string;pending?:number;failed?:number;signing_secret?:string};
export function LeadWebhook({issuedKey}:{issuedKey?:string}){
  const [key,setKey]=useState('');
  const [url,setUrl]=useState('');
  const [state,setState]=useState<Hook>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [show,setShow]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const secret=issuedKey??key.trim();
  const valid=/^[a-f0-9]{64}$/.test(secret);
  async function send(method:'GET'|'PUT'|'DELETE'){
    if(!valid||busy)return;
    setBusy(true);setError('');setShow(false);
    try{
      const response=await fetch('https://api.bronservis.ru/v1/webhook',{
        method,cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
        body:method==='PUT'?JSON.stringify({url:url.trim()}):undefined
      });
      if(!response.ok){
        setError(response.status===401?'Проверьте ключ.':response.status===400?'Проверьте публичный HTTPS-адрес.':'Не удалось проверить результат. Обновите статус.');
        return;
      }
      const result:Hook=await response.json();
      setState(result);setUrl(result.url??'');setConfirmed(false);
    }catch{setError('Нет ответа сервера. Проверьте статус перед повтором.');}
    finally{setBusy(false);}
  }
  return <details>
    <summary>Уведомления о заявках (вебхук)</summary>
    <div className="account-issued-content" style={{marginTop:12,overflowWrap:'anywhere'}}>
      <p className="account-issued-hint">Уведомления о новых и изменённых заявках содержат только тип события, время и идентификаторы.</p>
      {!issuedKey&&<Field label="Действующий ключ API">{id=><Input id={id} type="password" autoComplete="off" disabled={busy}
        value={key} onChange={e=>{setKey(e.target.value);setState(undefined);setConfirmed(false);setError('');setUrl('');}} />}</Field>}
      <Button block size="sm" disabled={busy||!valid} onClick={()=>void send('GET')}>Проверить статус</Button>
      {error&&<div role="alert">{error}</div>}
      {state&&<>
        {state.enabled?<div>Подключено к {state.url}. В очереди — {state.pending}. Не доставлено — {state.failed}.</div>:<div>Уведомления отключены.</div>}
        {state.signing_secret&&<div className="credential-fields">
          <div className="access-message">Сохраните секрет подписи сейчас. Повторно его получить нельзя.
            {show&&<div className="mono" translate="no">{state.signing_secret}</div>}
          </div>
          <CopyCredential kind="signature" value={state.signing_secret} onFailure={()=>setShow(true)} />
        </div>}
        <Field label="Адрес обработчика">{id=><Input id={id} type="url" disabled={busy} autoComplete="off" autoCapitalize="none"
          placeholder="https://example.org/hook" value={url} onChange={e=>{setUrl(e.target.value);setConfirmed(false);}} />}</Field>
        <Checkbox checked={confirmed} onChange={setConfirmed}
          label={state.enabled?'При замене или отключении очистится очередь и перестанет действовать прежний секрет':'Разрешаю отправку на этот адрес'} />
        <Button block size="sm" disabled={busy||!confirmed||!url.startsWith('https://')} onClick={()=>void send('PUT')}>
          {state.enabled?'Заменить вебхук':'Подключить вебхук'}
        </Button>
        {state.enabled&&<Button block size="sm" variant="danger" disabled={busy||!confirmed} onClick={()=>void send('DELETE')}>Отключить вебхук</Button>}
      </>}
    </div>
  </details>;
}
