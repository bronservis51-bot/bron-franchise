// No manager sessions or working credentials. Only the ephemeral sandbox is mutated.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
const base=process.argv[2]??'https://api.bronservis.ru';
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)&&base!=='https://api.bronservis.ru')throw Error('Unexpected origin');
async function call(path,method='GET',token='',body,headers={}){
  return fetch(base+path,{method,headers:{'Content-Type':'application/json',...token?{Authorization:'Bearer '+token}:{},...headers},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000),redirect:'error'});
}
assert.equal((await call('/docs/')).status,200);
assert.ok((await (await call('/openapi.json')).json()).paths['/v1/webhook']);
const path='/v1/leads/00000000-0000-0000-0000-000000000000';
const {token}=await (await call('/sandbox/session','POST')).json();
assert.ok(/^test_[0-9a-f]{64}$/.test(token));
for(const key of ['',token,...(base.startsWith('https:')?[randomBytes(32).toString('hex')]:[])])assert.equal((await call(path,'GET',key)).status,401);
const url='/sandbox/v1/leads',id=randomUUID(),hook='/sandbox/v1/webhook';
assert.equal((await call(hook,'PUT',token,{url:'https://demo.example.org/hook'})).status,200);
const created=await call(url,'POST',token,{name:'Учебный кандидат'},{'Idempotency-Key':id});
assert.equal(created.status,200);
const match={'If-Match':created.headers.get('etag')};
const edited=await call(url+'/'+id,'PATCH',token,{status:'meeting'},match);
assert.equal(edited.status,200);
assert.equal((await call(url+'/'+id,'DELETE',token,null,match)).status,409);
const trash=await call(url+'/'+id,'DELETE',token,null,{'If-Match':edited.headers.get('etag')});
assert.equal(trash.status,200);
assert.equal((await call(url+'/'+id+'/restore','POST',token,null,{'If-Match':trash.headers.get('etag')})).status,200);
assert.equal((await (await call(hook,'GET',token)).json()).events.length,4);
console.log('Docs, OpenAPI, access denial, sandbox CRUD, conflicts and simulated webhook passed.');
