import {createHash,createHmac} from 'node:crypto';
import {resolve4} from 'node:dns/promises';
import {isIP,BlockList} from 'node:net';
import {request} from 'node:https';

const blocked=new BlockList();
for (const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16',
  '198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [addr,len]=subnet.split('/');
  blocked.addSubnet(addr,Number(len));
}
const fail=()=>{throw Object.assign(Error('validation'),{code:'P0001'});};
const sign=(key,value)=>createHmac('sha256',key).update(value).digest('hex');
const hash=value=>createHash('sha256').update(value).digest('hex');

export const signature=(secret,timestamp,body)=>'sha256='+sign(secret,timestamp+'.'+body);

export async function receiver(value,resolve=resolve4) {
  if(typeof value!=='string'||value.length>1024||!/^https:\/\/[a-zA-Z0-9.-]+(\/[^?#\\\s]*)?$/.test(value))fail();
  const url=new URL(value);
  if(!url.hostname.includes('.')||isIP(url.hostname)||url.hostname.endsWith('.')||
     url.hostname.endsWith('.local')||url.hostname.endsWith('.internal')||/(^|\.)bronservis\.ru$/.test(url.hostname))fail();
  const records=await resolve(url.hostname);
  if(!records.length||records.some(ip=>isIP(ip)!==4||blocked.check(ip)))fail();
  return {url,address:records[0]};
}

export async function deliver(destination,event,secret) {
  // Resolve and validate on every retry. Pin the TLS connection to the checked address.
  const {url,address}=await receiver(destination);
  const body=JSON.stringify(event), timestamp=String(Math.floor(Date.now()/1000));
  return new Promise(resolve=>{
    const req=request(url,{method:'POST',agent:false,family:4,lookup:(_host,_opts,cb)=>cb(null,address,4),
      signal:AbortSignal.timeout(5000),maxHeaderSize:8192,headers:{
        'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
        'X-Bron-Timestamp':timestamp,'X-Bron-Signature':signature(secret,timestamp,body)
      }},res=>{resolve(res.statusCode>=200&&res.statusCode<300);res.destroy();});
    req.on('error',()=>resolve(false));
    req.end(body);
  });
}

export function hooks(master,rpc,{send=deliver,check=receiver}={}) {
  if (!/^[a-f0-9]{64}$/.test(master)) throw Error('Delivery credentials unavailable');
  const worker=sign(master,'delivery-v1');
  const signingKey=id=>sign(master,'webhook-v1:'+id);
  const poll=(p_lease=null,p_success=null)=>rpc('lead_delivery_v1',{'X-Bron-Delivery':worker},{p_lease,p_success});
  return {
    async manage(key,method,body) {
      let p_url=null;
      if(method==='PUT') {
        if(!body||Object.keys(body).length!==1) fail();
        await rpc('lead_hook_v1',{'X-Bron-Leads-Key':key},{p_action:'status',p_url:null,p_hash:null});
        try {p_url=(await check(body.url)).url.href;} catch {fail();}
      }
      const result=await rpc('lead_hook_v1',{'X-Bron-Leads-Key':key},{
        p_action:{GET:'status',PUT:'set',DELETE:'delete'}[method],p_url,p_hash:method==='PUT'?hash(worker):null});
      return method==='PUT'?{...result,signing_secret:signingKey(result.id)}:result;
    },
    async tick(){
      const task=await poll();
      if(!task)return false;
      let sent=false;
      try{sent=await send(task.url,task.event,signingKey(task.hook_id));}catch{/* retry on network or validation failure */}
      await poll(task.lease,sent);
      return true;
    }
  };
}
