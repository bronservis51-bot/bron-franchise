import {afterEach,expect,it} from 'vitest';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
// @ts-expect-error shared Node HTTP service
import {candidatesServer} from '../../gateway/candidates/server.mjs';
// @ts-expect-error shared Node delivery worker
import {hooks,receiver,signature} from '../../gateway/candidates/hooks.mjs';

let server:Server;
let url:string;
async function start(resolve: (key:string)=>unknown,now=Date.now){
  server=candidatesServer(resolve,{now});
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
}
afterEach(async()=>{
  if(server?.listening){
    server.closeAllConnections();
    await new Promise<void>(ok=>server.close(()=>ok()));
  }
});
function send(path:string,key='',method='GET',data?:unknown,headers:Record<string,string>={}){
  return fetch(url+path,{method,headers:{'Content-Type':'application/json',...key?{Authorization:'Bearer '+key}:{},...headers},
    body:data===undefined?undefined:JSON.stringify(data)});
}
it('1.7: live and sandbox credentials cannot cross, demo is isolated and expires',async()=>{
  let now=Date.now(),liveCalls=0;
  const live=randomBytes(32).toString('hex');
  await start(k=>{liveCalls++;return k===live?{list:()=>[]}:null;},()=>now);
  const a=(await (await send('/sandbox/session','','POST')).json()).token;
  const b=(await (await send('/sandbox/session','','POST')).json()).token;
  for(const [path,key] of [['/v1/leads',''],['/v1/leads',a],['/sandbox/v1/leads',live]])expect((await send(path,key)).status).toBe(401);
  const path='/sandbox/v1/leads',hook='/sandbox/v1/webhook';
  expect((await send(hook,a,'PUT',{url:'https://demo.example.org/sales'})).status).toBe(200);
  const id=randomUUID(),headers={'Idempotency-Key':id};
  for(let i=0;i<2;i++)expect((await send(path,a,'POST',{instagram:'demo'},headers)).status).toBe(200);
  expect((await send(path+'/'+id,b)).status).toBe(404);
  const etag=(await send(path+'/'+id,a)).headers.get('etag')!;
  expect(etag).toMatch(/^".+"$/);
  for(const expected of [200,409])expect((await send(path+'/'+id,a,'PATCH',{status:'won'},{'If-Match':etag})).status).toBe(expected);
  const events=(await (await send(hook,a)).json()).events;
  expect(events.map((e:{type:string})=>e.type)).toEqual(['lead.updated','lead.created']);
  expect((await (await send(hook,b)).json()).enabled).toBe(false);
  now+=1800001;
  expect((await send(path,a)).status).toBe(401);
  expect(liveCalls).toBe(0);
  expect((await send('/v1/leads',live)).status).toBe(200);
  expect(liveCalls).toBe(1);
  const spec=await (await send('/openapi.json')).json();
  expect(spec.servers[0].url).toBe('https://api.bronservis.ru/sandbox');
  expect(spec.paths['/v1/webhook'].put).toBeTruthy();
  expect(spec.webhooks.candidateChanged.post).toBeTruthy();
  expect((await send('/docs/')).status).toBe(200);
});
it('1.7: hook delivery pins validated public IPv4 and rejects internal or mixed targets',async()=>{
  const records=async()=>['93.184.216.34'];
  for(const dest of ['http://example.org','https://127.0.0.1/','https://example.org:8080/','https://a:b@example.org/',
    'https://[::1]/','https://localhost/','https://api.bronservis.ru/','https://example.org/path?key=1'])
    await expect(receiver(dest,records)).rejects.toThrow();
  for(const addr of ['127.0.0.1','10.1.2.3','169.254.169.254','100.64.0.4','192.168.3.2','172.30.0.1','::1'])
    await expect(receiver('https://demo.example.org/',async()=>[...await records(),addr])).rejects.toThrow();
  expect((await receiver('https://demo.example.org/',records)).address).toBe('93.184.216.34');
});
it('1.7: signs the exact bytes with a separate secret, acknowledges failure and success by lease',async()=>{
  const master=randomBytes(32).toString('hex'),id=randomUUID(),lease=randomUUID(),event={id:randomUUID()};
  const destination='https://demo.example.org/hook',acks:boolean[]=[];
  let signatureMatches=false, signing='';
  const worker=hooks(master,async(name:string,_headers:unknown,params:Record<string,unknown>)=>{
    if(name==='lead_hook_v1')return {enabled:true,id};
    if(params.p_lease){expect(params.p_lease).toBe(lease);acks.push(Boolean(params.p_success));return null;}
    return {hook_id:id,url:destination,lease,event};
  },{check:async()=>({url:new URL(destination)}),send:async(_url:string,data:unknown,secret:string)=>{
    const bytes=JSON.stringify(data);
    signatureMatches=signature(secret,'123',bytes)==='sha256='+createHmac('sha256',signing).update('123.'+bytes).digest('hex');
    if(!acks.length)throw Error('offline');
    return true;
  }});
  signing=(await worker.manage('fixture','PUT',{url:destination})).signing_secret;
  expect(signing!==master&&signing.length===64).toBe(true);
  expect((await worker.manage('fixture','GET')).signing_secret).toBeUndefined();
  await worker.tick();await worker.tick();
  expect(acks).toEqual([false,true]);expect(signatureMatches).toBe(true);
});
