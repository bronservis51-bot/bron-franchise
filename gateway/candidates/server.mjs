import {specification} from './spec.mjs';
import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {leadHandler} from '../../scripts/landing-api.mjs';
import {productionClient} from '../../docs/landing-api/client.mjs';
import {syntheticRepository} from '../../docs/landing-api/synthetic.mjs';
import {hooks} from './hooks.mjs';

const invalid=()=>{throw Object.assign(Error('validation'),{code:'P0001'});};
const limited=()=>{throw Object.assign(Error('rate-limited'),{code:'P0001'});};
const api='https://api.bronservis.ru';
const allowedOrigin='https://app.bronservis.ru';

export function remote(publicKey,master) {
  const rpc=async(name,headers,params)=>{
    const r=await fetch(api+'/rest/v1/rpc/'+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{apikey:publicKey,'Content-Type':'application/json',...headers},body:JSON.stringify(params)});
    const result=await r.json();
    if(!r.ok)throw Object.assign(Error(result?.message),{code:'P0001'});
    return result;
  };
  const worker=hooks(master,rpc);
  return {worker,resolve:key=>({
    ...productionClient(publicKey,key),
    webhook:(method,data)=>worker.manage(key,method,data)
  })};
}

function demo() {
  const repo=syntheticRepository();
  let subscription=null;
  const events=[];
  function capture(row,type) {
    if(subscription){
      events.unshift({id:randomUUID(),type,lead_id:row.id,occurred_at:new Date().toISOString()});
      events.length=Math.min(20,events.length);
    }
    return row;
  }
  return {...repo,
    create(id,patch){
      const existed=repo.get(id);
      const row=repo.create(id,patch);
      return existed?row:capture(row,'lead.created');
    },
    change(id,expected,action,patch){
      const row=repo.change(id,expected,action,patch);
      return capture(row,{edit:'lead.updated',trash:'lead.trashed',restore:'lead.restored'}[action]);
    },
    webhook(method,data){
      if(method==='PUT'){
        if(!data || typeof data.url!=='string'|| !/^https:\/\/[a-zA-Z0-9.-]+(\/[^?#\\\s]*)?$/.test(data.url)||data.url.length>1024) invalid();
        events.length=0;
        subscription={enabled:true,url:data.url,id:randomUUID(),created_at:new Date().toISOString(),pending:0,failed:0};
        return {...subscription,signing_secret:randomBytes(32).toString('hex')};
      }
      if(method==='DELETE'){subscription=null;events.length=0;}
      return subscription?{...subscription,events}:{enabled:false};
    }
  };
}

function assets() {
  const load=(path)=>readFileSync(new URL(path,import.meta.url));
  return new Map([
    ['/docs/',['text/html; charset=utf-8',load('index.html')]],
    ['/docs/docs.js',['application/javascript',load('docs.js')]],
    ['/docs/swagger-ui.css',['text/css',load('../../node_modules/swagger-ui-dist/swagger-ui.css')]],
    ['/docs/swagger-ui-bundle.js',['application/javascript',load('../../node_modules/swagger-ui-dist/swagger-ui-bundle.js')]],
    ['/openapi.json',['application/json',JSON.stringify(specification())]],
  ]);
}

export function candidatesServer(resolve,{now=Date.now}={}) {
  const docs=assets();
  const buckets=new Map(),sessions=new Map();
  function limit(ip,max){
    const time=now();
    if(!buckets.has(ip)||buckets.get(ip).until<=time){
      if(buckets.size>=2048){
        for(const [k,v] of buckets) if(v.until<=time)buckets.delete(k);
        if(buckets.size>=2048)return false;
      }
      buckets.set(ip,{count:0,until:time+60000});
    }
    return ++buckets.get(ip).count<=max;
  }
  let concurrent=0;
  const execute=leadHandler(req=>{
    const token=req.headers.authorization;
    if(req.sandbox){
      if(!/^Bearer test_[a-f0-9]{64}$/.test(token??''))return;
      const session=sessions.get(token);
      if(!session||session.until<=now())return;
      return session.repo;
    }
    if(!/^Bearer [a-f0-9]{64}$/.test(token??''))return;
    if(!limit('live',300))limited();
    return resolve(token.slice(7));
  });
  const server=createServer({requestTimeout:12000,headersTimeout:6000,maxHeaderSize:8192},async (req,res)=>{
    const end=(status,data)=>{
      res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
    if(req.url==='/docs'){res.writeHead(308,{Location:'/docs/'});return res.end();}
    const file=docs.get(req.url);
    if(file&&['HEAD','GET'].includes(req.method)){
      res.writeHead(200,{'Content-Type':file[0]});return res.end(file[1]);
    }
    if(req.url==='/v1/health'&&req.method==='GET')return end(200,{ok:true,version:1});
    if(req.headers.origin===allowedOrigin){
      res.setHeader('Access-Control-Allow-Origin',allowedOrigin);
      res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, If-Match, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE');
      if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
    }
    // Caddy replaces this header. This service is never published directly.
    const ip=req.headers['x-real-ip']||req.socket.remoteAddress;
    if(!limit('ip:'+ip,120))return end(429,{error:'rate-limited'});
    if(req.url==='/sandbox/session'&&req.method==='POST'){
      for(const [k,s] of sessions)if(s.until<=now())sessions.delete(k);
      if(sessions.size>=64||!limit('new:'+ip,10))return end(429,{error:'sandbox-full'});
      const token='test_'+randomBytes(32).toString('hex'),until=now()+1800000;
      sessions.set('Bearer '+token,{repo:demo(),until});
      return end(201,{token,expires_at:new Date(until).toISOString()});
    }
    req.sandbox=req.url.startsWith('/sandbox/');
    if(req.sandbox)req.url=req.url.slice(8);
    if(!req.url.startsWith('/v1/'))return end(404,{error:'not-found'});
    if(!req.sandbox && concurrent>=6)return end(503,{error:'busy'});
    if(!req.sandbox)concurrent++;
    try{await execute(req,res);}finally{if(!req.sandbox)concurrent--;}
  });
  server.maxConnections=64;
  return server;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const publicKey=readFileSync('/run/bron/gateway.txt','utf8').trim();
  if(!/^sb_publishable_[\w-]+$/.test(publicKey)&&JSON.parse(Buffer.from(publicKey.split('.')[1],'base64url')).role!=='anon')
    throw Error('Invalid public configuration');
  const {resolve,worker}=remote(publicKey,readFileSync('/run/bron/worker','utf8').trim());
  candidatesServer(resolve).listen(4188,'0.0.0.0');
  async function run(){
    let delay=5000;
    try{if(await worker.tick())delay=250;}catch{delay=30000;}
    setTimeout(run,delay).unref();
  }
  void run();
}
