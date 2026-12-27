import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createTestDb, type TestDb } from './harness';
// @ts-expect-error server module has no declaration file
import { landingServer } from '../../scripts/landing-api.mjs';

// @ts-expect-error server module has no declaration file
import { candidateRepository } from '../../docs/landing-api/client.mjs';

let t: TestDb, server: Server, url: string;
const token = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(token).digest('hex');
let key = {sha256:digest, expires_at:new Date(Date.now()+3600000).toISOString()};
const manager = 'fm@demo.example.com';
const form = {name:'Тест', phone:'+00000000001', city:'Омск', contact_via:'telegram',
  budget:'full', timing:'month', manage:'self', experience:'some', place:'has', source:'manual'};
type Card = {id:string, updated_at:string, deleted_at:string|null, name:string, phone:string, note:string|null, status:string};
const submit = (phone:string) => t.as(null,'select public.lead_submit($1::jsonb) result',[JSON.stringify({...form,phone})]);
const originals = async () => (await t.as<{cards:Card[]}>(manager,'select public.lead_list() cards'))[0].cards;
const manage = (action:string,code:string|null=null,grantId:string|null=null) =>
  t.as<{r:{id:string,enabled:boolean}}>(manager,'select public.lead_api_manage($1,$2,$3) r',[action,code,grantId]);
async function direct(request:unknown, auth:string|null=token) {
  return t.db.transaction(async tx=>{
    await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify(auth?{'x-bron-leads-key':auth}:{})]);
    await tx.exec('set local role anon');
    return (await tx.query<{r:unknown}>('select public.lead_api_v1($1::jsonb) r',[JSON.stringify(request)])).rows[0].r;
  });
}
beforeAll(async ()=>{
  t=await createTestDb();
  server=landingServer(candidateRepository(direct),()=>key);
  await new Promise<void>((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  url='http://127.0.0.1:'+(server.address() as AddressInfo).port;
});
beforeEach(async ()=>{
  await t.admin('delete from public.franchise_lead');
  await t.admin('delete from app_private.lead_api_access');
  await manage('enable','bron1-'+digest);
});
afterAll(async ()=>{
  server?.closeAllConnections();
  if(server) await new Promise<void>(ok=>server.close(()=>ok()));
  await t?.db.close();
});
async function call(path='', method='GET', patch?:unknown, version?:string, auth=token) {
  const response=await fetch(url+'/v1/leads'+path,{method,headers:{
    Authorization:'Bearer '+auth, 'Content-Type':'application/json', ...(version?{'If-Match':'"'+version+'"'}:{})
  },body:patch===undefined?undefined:JSON.stringify(patch)});
  expect(response.headers.get('cache-control')).toBe('no-store');
  return {code:response.status, data:await response.json()};
}
it('1.7: denies invalid, expired or revoked keys, anonymous and authenticated SQL and other resources', async ()=>{
  expect((await call('','GET',undefined,undefined,'bad')).code).toBe(401);
  const old=key;
  key={...key,expires_at:'2000-01-01T00:00:00Z'};
  expect((await call()).code).toBe(401);
  key={...old,sha256:'0'.repeat(64)};
  expect((await call()).code).toBe(401);
  key=old;
  expect((await call('/../partners')).code).toBe(404);
  for (const who of [null,manager,'alpha.owner@demo.example.com']) {
    await expect(t.as(who,"select app_private.lead_api_list('all',10,null,null)")).rejects.toMatchObject({code:'42501'});
  }
  for(const sql of ['select * from public.franchise_lead','select * from public.partner','select public.lead_list()',
    'select public.lead_link_partner(null,null,null,null,null)','select * from app_private.lead_recontact',
    'delete from public.franchise_lead','select * from public.app_user','select * from public.audit_event']) {
    await expect(t.as(null,sql)).rejects.toMatchObject({code:'42501'});
  }
});
it('1.4, 1.7: includes existing manual cards, Instagram only and nullable answers', async ()=>{
  const id=randomUUID();
  await t.as(manager,'select public.lead_save($1::jsonb,null,$2)',[JSON.stringify({name:'Демо',column:'111'}),id]);
  const m=(await originals()).find(x=>x.id===id)!;
  expect((await call('?view=all')).data.items[0]).toMatchObject({id,source:'manual',budget:null,phone:''});
  const edit=await call('/'+id,'PATCH',{instagram:'demo_ig',contact_via:'instagram'},m.updated_at);
  expect(edit.data).toMatchObject({instagram:'demo_ig',contact_via:'instagram'});
  const archived=await call('/'+id,'DELETE',undefined,edit.data.updated_at);
  expect((await call('?view=trash')).data.items[0].id).toBe(id);
  expect((await call('/'+id+'/restore','POST',undefined,archived.data.updated_at)).data.deleted_at).toBeNull();
  const another=randomUUID(), request={action:'create',id:another,patch:{instagram:'sample_ig'}};
  expect(await direct(request)).toMatchObject({id:another,source:'manual',name:'@sample_ig'});
  expect(await direct(request)).toMatchObject({id:another});
  await expect(direct({...request,patch:{name:'Другой'}})).rejects.toThrow('idempotency-conflict');
  await expect(direct({...request,id:randomUUID()})).rejects.toThrow('validation');
  await expect(direct({...request,id:randomUUID(),patch:{name:'Проверка',partner_id:id}})).rejects.toThrow('validation');
  expect(await originals()).toHaveLength(2);
});
it('1.1–1.5, 1.7: actual landing form, deduplication, versions, original card and trash', async ()=>{
  expect(await submit(form.phone)).toEqual([{result:{ok:true}}]);
  await submit(form.phone);
  const list=await call();
  expect(list.code).toBe(200);
  expect(list.data.items).toHaveLength(1);
  const l=list.data.items[0];
  expect(l).toMatchObject({status:'new',source:'manual',score:12});
  for (const k of ['updated_by','updated_by_name','partner_id','deleted_by','phone_digits','submitted_on_landing']) expect(l).not.toHaveProperty(k);
  const path='/'+l.id;
  expect((await call(path,'PATCH',{note:'abc'})).code).toBe(428);
  for (const invalid of [{},{note:42},{phone:'x'},{status:null},{status:'bad'},{column:'123'},
    {status:'won',column:'auto'},{budget:'none'},{source:'x'},{partner_id:randomUUID()},{submitted_on_landing:true},{note:'x'.repeat(2001)}]) {
    expect((await call(path,'PATCH',invalid,l.updated_at)).code).toBe(400);
  }
  const updated=await call(path,'PATCH',{status:'meeting',note:'Связаться',name:'Демо',city:'Томск',contact_via:'call',phone:'+00000000002'},l.updated_at);
  expect(updated.code).toBe(200);
  expect((await originals()).find(x=>x.id===l.id)).toMatchObject({status:'meeting',note:'Связаться',city:'Томск',phone:'+00000000002'});
  expect((await call(path,'DELETE',undefined,l.updated_at)).code).toBe(409);
  await t.as(manager,"select public.lead_move($1,'won',$2)",[l.id,updated.data.updated_at]);
  expect((await call(path,'PATCH',{status:'lost'},updated.data.updated_at)).code).toBe(409);
  const fresh=(await call(path)).data;
  expect(fresh.status).toBe('won');
  const removed=(await call(path,'DELETE',undefined,fresh.updated_at)).data;
  expect(removed.deleted_at).toBeTruthy();
  expect((await originals()).some(c=>c.id===l.id)).toBe(false);
  expect((await call(path,'PATCH',{note:'x'},removed.updated_at)).code).toBe(409);
  await submit('+00000000002');
  expect((await call('?view=trash')).data.items[0]).toMatchObject({id:l.id,pending_recontact:true});
  const restored=await call(path+'/restore','POST',undefined,removed.updated_at);
  expect(restored.data).toMatchObject({status:'won',note:'Связаться',deleted_at:null});
  const move=(await call(path,'PATCH',{column:'010',note:null},restored.data.updated_at)).data;
  expect(move).toMatchObject({pipeline_column:'010',status:'new',note:null});
  expect((await call(path,'PATCH',{status:'new'},move.updated_at)).data.pipeline_column).toBeNull();
  const events=await t.admin<{action:string,diff:unknown}>("select action,diff from public.audit_event where entity_id=$1 and action like 'lead.api.%'",[l.id]);
  expect(events).toHaveLength(5);
  expect(JSON.stringify(events)).not.toContain('Связаться');
});
it('1.7: bounded pages with tied timestamps and stable cursors, invalid payloads',async()=>{
  for (const n of [3,4,5,6]) await submit('+0000000000'+n);
  await t.admin("update public.franchise_lead set updated_at='2026-12-27T00:00:00Z'");
  const a=await call('?limit=2'), b=await call('?limit=2&cursor='+a.data.cursor);
  expect(new Set([...a.data.items,...b.data.items].map(x=>x.id)).size).toBe(4);
  expect((await call('?cursor='+b.data.cursor)).data.items).toEqual([]);
  for(const q of ['limit=0','limit=101','limit=2&limit=2','cursor=bad','view=bad','select=*']) expect((await call('?'+q)).code).toBe(400);
  const l=a.data.items[0];
  expect((await call('/'+l.id,'PATCH',{note:'x'.repeat(17000)},l.updated_at)).code).toBe(413);
});

it('1.7: webhook leases, retry, no contact data, revoke and continued intake',async()=>{
  const worker=randomBytes(32).toString('hex');
  const hash=createHash('sha256').update(worker).digest('hex');
  const api=async(sql:string,params:unknown[],auth=token,delivery=worker)=>t.db.transaction(async tx=>{
    await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify({'x-bron-leads-key':auth,'x-bron-delivery':delivery})]);
    await tx.exec('set local role anon');
    return (await tx.query<{r:any}>('select public.'+sql+' r',params)).rows[0].r;
  });
  const hook=(action:string,auth=token)=>api('lead_hook_v1($1,$2,$3)',[action,'https://example.org/hook',hash],auth);
  const poll=(lease:string|null=null,success:boolean|null=null,key=worker)=>api('lead_delivery_v1($1,$2)',[lease,success],'',key);
  await expect(hook('set','')).rejects.toThrow('unauthenticated');
  expect((await hook('set')).enabled).toBe(true);
  await submit(form.phone);
  expect(await poll(null,null,token)).toBeNull();
  const first=await poll();
  expect(first.event.type).toBe('lead.created');
  expect(Object.keys(first.event).sort()).toEqual(['id','lead_id','occurred_at','type']);
  expect(await poll()).toBeNull();
  await poll(first.lease,false);
  expect(await poll()).toBeNull();
  await t.admin("update app_private.candidate_delivery set available_at=now()");
  const retry=await poll();
  expect(retry.event.id).toBe(first.event.id);
  await poll(first.lease,true);
  expect((await hook('status')).pending).toBe(1);
  await poll(retry.lease,true);
  const id=randomUUID();
  const manual=await direct({action:'create',id,patch:{name:'Тест'}}) as Card;
  const created=await poll();
  expect(created.event).toMatchObject({lead_id:id,type:'lead.created'});
  await poll(created.lease,true);
  expect(await poll()).toBeNull();
  const updated=await direct({action:'edit',id,expected:manual.updated_at,patch:{status:'meeting'}}) as Card;
  expect((await poll()).event.type).toBe('lead.updated');
  const trashed=await direct({action:'trash',id,expected:updated.updated_at}) as Card;
  expect((await poll()).event.type).toBe('lead.trashed');
  await direct({action:'restore',id,expected:trashed.updated_at});
  expect((await poll()).event.type).toBe('lead.restored');
  await hook('delete');
  expect(await poll()).toBeNull();
  await hook('set');
  await submit('+00000000678');
  await manage('revoke',null,(await manage('status'))[0].r.id);
  expect(await poll()).toBeNull();
  expect((await t.admin('select * from app_private.candidate_delivery')).length).toBe(0);
  expect(await submit('+00000000999')).toEqual([{result:{ok:true}}]);
});

it('1.7: checks the actual API credential, manager authority, expiry and immediate revocation',async()=>{
  for(const key of [null,'','0'.repeat(64),digest]) await expect(direct({action:'list'},key)).rejects.toThrow('unauthenticated');
  const status=(await manage('status'))[0].r;
  expect(status.enabled).toBe(true);
  await expect(manage('enable','bron1-'+digest,null)).rejects.toThrow('version-conflict');
  await expect(manage('enable','bron1-'+digest,status.id)).rejects.toThrow('transition-not-allowed');
  await expect(t.as(null,"select public.lead_api_manage('status',null,null)")).rejects.toMatchObject({code:'42501'});
  await expect(t.as('alpha.owner@demo.example.com',"select public.lead_api_manage('status',null,null)")).rejects.toThrow('forbidden');
  const managerId=await t.userId(manager);
  await expect(t.db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({sub:managerId,session_id:randomUUID()})]);
    await tx.exec('set local role authenticated');
    await tx.query("select public.lead_api_manage('revoke',null,$1)",[status.id]);
  })).rejects.toThrow('unauthenticated');
  await manage('revoke',null,status.id);
  await expect(direct({action:'list'})).rejects.toThrow('unauthenticated');
  await manage('enable','bron1-'+digest);
  await t.admin("update app_private.lead_api_access set expires_at=now()-interval '1 minute'");
  await expect(direct({action:'list'})).rejects.toThrow('unauthenticated');
  await t.admin("update app_private.lead_api_access set expires_at=now()+interval '1 day',hits=120");
  await expect(direct({action:'list'})).rejects.toThrow('rate-limited');
  await t.admin('update public.role_assignment set revoked_at=now() where id in (select assignment_id from app_private.lead_api_access)');
  await expect(direct({action:'list'})).rejects.toThrow('unauthenticated');
});
