// Локальный тренажёр HTTP-контракта для интегратора. Только память процесса и учебные записи.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { landingServer } from './landing-api.mjs';

const rows = new Map(), receipts = new Map();
const statuses=['new','in_work','call_back','meeting','won','lost'];
function fail(message) { throw Object.assign(new Error(message), {code:'P0001'}); }
function sample(i,city,contact_via) {
  const at=new Date(Date.now()-60000*i).toISOString();
  const id=randomUUID();
  rows.set(id,{id,created_at:at,updated_at:at,deleted_at:null,name:'Кандидат '+i,
    city,instagram:null,phone:'+0000000000'+i,contact_via,budget:'full',timing:'month',manage:'self',
    experience:'some',place:'has',comment:null,source:'demo',score:12,tier:'hot',status:'new',
    pipeline_column:null,note:null,pending_recontact:false,last_recontact:null,last_recontact_at:null});
}
sample(1,'Омск','call'); sample(2,'Самара','telegram'); sample(3,'Пермь','whatsapp');
const mock={
  list(view,limit,time,id) {
    return [...rows.values()].filter(l=>(view==='all'||(view==='trash')===!!l.deleted_at)
      && (!time || l.updated_at>time || (l.updated_at===time && l.id>id)))
      .sort((a,b)=>a.updated_at.localeCompare(b.updated_at)||a.id.localeCompare(b.id)).slice(0,limit);
  },
  get:id=>rows.get(id),
  create(id,patch) {
    const body=JSON.stringify(Object.entries(patch).sort(([a],[b])=>a.localeCompare(b)));
    if (rows.has(id)) {
      if(receipts.get(id)!==body) fail('idempotency-conflict');
      return rows.get(id);
    }
    if (!patch.name && !patch.instagram) fail('validation');
    const at=new Date().toISOString();
    rows.set(id,{id,created_at:at,updated_at:at,deleted_at:null,name:patch.name||'@'+patch.instagram,
      city:'',instagram:null,phone:'',contact_via:patch.instagram?'instagram':patch.phone?'call':'other',
      budget:null,timing:null,manage:null,experience:null,place:null,comment:null,source:'manual',score:0,
      tier:'cold',status:'new',pipeline_column:null,note:null,pending_recontact:false,last_recontact:null,last_recontact_at:null});
    try {
      const row=this.change(id,at,'edit',patch);
      receipts.set(id,body);
      return row;
    } catch (e) { rows.delete(id); throw e; }
  },
  change(id,version,action,patch) {
    const l=rows.get(id);
    if (!l) fail('not-found');
    if (version!==l.updated_at) fail('version-conflict');
    const now=new Date(Math.max(Date.now(),Date.parse(l.updated_at)+1)).toISOString();
    if (action!=='edit') {
      if ((action==='trash')===!!l.deleted_at) return l;
      l.deleted_at=action==='trash'?now:null;
    } else {
      if (l.deleted_at) fail('transition-not-allowed');
      if (!Object.keys(patch).length || ('column' in patch && 'status' in patch)) fail('validation');
      for (const [k,v] of Object.entries(patch)) {
        if ((k==='note'||k==='instagram') && v===null) continue;
        if (typeof v!=='string' || !['name','phone','city','contact_via','instagram','status','column','note'].includes(k)
            || (k==='name' && (!v.trim()||v.trim().length>80)) || (k==='city' && v && (v.trim().length<2||v.trim().length>80))
            || (k==='phone' && v && (!/^[+0-9 ().-]{10,30}$/.test(v)||!/^\d{10,15}$/.test(v.replace(/\D/g,''))))
            || (k==='contact_via' && !['call','whatsapp','telegram','instagram','other'].includes(v))
            || (k==='instagram' && !/^[A-Za-z0-9_][A-Za-z0-9_.]{0,29}$/.test(v))
            || (k==='status' && !statuses.includes(v)) || (k==='note' && v.length>2000)
            || (k==='column' && !/^(?:auto|[01]{3})$/.test(v) && !statuses.slice(1).includes(v))) fail('validation');
      }
      if ((patch.contact_via??l.contact_via)==='instagram' && !('instagram' in patch?patch.instagram:l.instagram)) fail('validation');
      if (patch.instagram && [...rows.values()].some(x=>x.id!==id && x.instagram?.toLowerCase()===patch.instagram.toLowerCase())) fail('validation');
      const {column,status,...fields}=patch;
      for(const [k,v] of Object.entries(fields)) l[k]=v?.trim()||(['phone','city'].includes(k)?'':null);
      if (column || status) {
        const col=column??status;
        l.status=statuses.includes(col)?col:'new';
        if (l.status==='new') l.pipeline_column=/^[01]{3}$/.test(col)?col:null;
      }
    }
    l.updated_at=now;
    return l;
  }
};
mock.create(randomUUID(),{instagram:'sample_account',note:'Ручная заявка без телефона'});
const token=randomBytes(32).toString('hex');
const key={sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+86400000).toISOString()};
const app=landingServer(mock,()=>key);
app.on('error',()=>{console.error('Не удалось открыть локальный порт 4187.');process.exitCode=1;});
app.listen(4187,'127.0.0.1',()=>{
  writeFileSync(new URL('./.sandbox-key',import.meta.url),token,{mode:0o600});
  console.log('Демо на http://127.0.0.1:4187 • Упражнение в другом терминале: node example.mjs');
});
