(async()=>{
  const el=id=>document.getElementById(id);
  const status=text=>{el('status').textContent=text;};
  let token='',expires=0;
  const spec=await (await fetch('/openapi.json')).json();
  spec.servers=[{url:location.origin+'/sandbox'}];
  delete spec.paths['/session'];
  delete spec.webhooks;
  const ui=SwaggerUIBundle({spec,dom_id:'#swagger-ui',validatorUrl:null,queryConfigEnabled:false,
    persistAuthorization:false,defaultModelsExpandDepth:-1,docExpansion:'list',requestInterceptor:r=>{
      const url=new URL(r.url,location.origin);
      if(url.origin!==location.origin||!url.pathname.startsWith('/sandbox/v1/')||!token||Date.now()>=expires){
        status('Запустите новую сессию песочницы.');throw Error('Запустите песочницу');
      }
      r.headers.Authorization='Bearer '+token;return r;
    }});
  el('start').onclick=async()=>{
    el('start').disabled=true;
    try{
      const response=await fetch('/sandbox/session',{method:'POST',redirect:'error'});
      if(!response.ok)throw Error();
      const session=await response.json();
      token=session.token;expires=Date.parse(session.expires_at);
      el('value').hidden=true;el('value').textContent='';el('copy').hidden=false;
      el('start').textContent='Новая сессия';
      status('Готово. Учебная сессия действует до '+new Date(expires).toLocaleTimeString('ru-RU')+'.');
      ui.specActions.updateJsonSpec(spec);
    }catch{status('Песочница временно недоступна. Повторите через минуту.');}
    finally{el('start').disabled=false;}
  };
  el('copy').onclick=async()=>{
    try{await navigator.clipboard.writeText(token);status('Тестовый ключ скопирован.');}
    catch{el('value').textContent=token;el('value').hidden=false;}
  };
})().catch(()=>{document.getElementById('status').textContent='Не удалось загрузить документацию. Обновите страницу.'});
