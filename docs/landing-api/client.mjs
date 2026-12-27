// Серверный клиент. Адрес фиксирован. Не передаём ключ браузеру и не следуем перенаправлениям.
export function candidateRepository(rpc) {
  return {
    list: (view,limit,after,after_id)=>rpc({action:'list',view,limit,after,after_id}),
    get: id=>rpc({action:'get',id}),
    create: (id,patch)=>rpc({action:'create',id,patch}),
    change: (id,expected,action,patch)=>rpc({action,id,expected,patch}),
  };
}

export function productionClient(publicKey, secret) {
  if (!publicKey || !/^[0-9a-f]{64}$/.test(secret)) throw Error('Проверьте параметры подключения');
  return candidateRepository(async p_request=>{
    const r=await fetch('https://api.bronservis.ru/rest/v1/rpc/lead_api_v1',{
      method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',apikey:publicKey,'X-Bron-Leads-Key':secret},
      body:JSON.stringify({p_request})
    });
    const data=await r.json();
    if (r.ok) return data;
    const known=['unauthenticated','rate-limited','validation','not-found','version-conflict','transition-not-allowed','idempotency-conflict'];
    throw Object.assign(Error(known.includes(data?.message)?data.message:'unavailable'),{code:'P0001'});
  });
}
