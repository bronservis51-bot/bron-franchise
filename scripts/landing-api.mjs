import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/;
const ERRORS = new Map([
  ['body-too-large',413],
  ['unauthenticated',401], ['rate-limited',429], ['idempotency-conflict',409], ['validation', 400], ['not-found', 404], ['version-conflict', 409], ['transition-not-allowed', 409],
]);
const ROOT = '/v1/leads';
const MAX_BYTES = 16384;

function validKey(header, key) {
  if (!/^Bearer [a-f0-9]{64}$/.test(header ?? '') || !/^[a-f0-9]{64}$/.test(key?.sha256 ?? '')
      || !TIME.test(key.expires_at) || !(Date.parse(key.expires_at) > Date.now())) return false;
  return timingSafeEqual(createHash('sha256').update(header.slice(7)).digest(), Buffer.from(key.sha256,'hex'));
}

export async function body(req) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(Error('body-too-large'),{code:'P0001'});
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* No request content in responses or logs. */ }
}

export function landingServer(repo, readKey, {perMinute=120}={}) {
  let start = Date.now(), used = 0;
  const server = createServer({requestTimeout:10000,headersTimeout:5000,maxHeaderSize:8192}, leadHandler(req=>{
    if (!validKey(req.headers.authorization, readKey())) return null;
    if (Date.now()-start >= 60000) { start=Date.now(); used=0; }
    if (++used > perMinute) throw Object.assign(Error('rate-limited'),{code:'P0001'});
    return repo;
  }));
  server.maxConnections = 32;
  return server;
}

export function leadHandler(resolve) {
  return async (req, res) => {
    const send = (status, data) => {
      if (status===429) res.setHeader('Retry-After','60');
      if (status===401) res.setHeader('WWW-Authenticate','Bearer');
      if (status===200 && data?.updated_at) res.setHeader('ETag','"'+data.updated_at+'"');
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(data));
    };
    const error = (code, message) => send(code,{error:message});
    try {
      const repo=resolve(req);
      if (!repo) return error(401,'unauthorized');
      if (Number(req.headers['content-length']) > MAX_BYTES) return error(413,'body-too-large');
      const [path, ...query] = req.url.split('?');
      if (path==='/v1/webhook' && repo.webhook && !query.length) {
        if (!['GET','DELETE','PUT'].includes(req.method)) return error(405,'method-not-allowed');
        return send(200,await repo.webhook(req.method,req.method==='PUT'?await body(req):undefined));
      }
      if (req.method==='POST' && path===ROOT && !query.length) {
        const id=req.headers['idempotency-key'];
        const patch=await body(req);
        if (!UUID.test(id) || !patch) return error(400,'validation');
        return send(200,await repo.create(id,patch));
      }
      if (path === ROOT && req.method === 'GET') {
        const params = new URLSearchParams(query.join('?'));
        const view = params.get('view') ?? 'active', limit = params.get('limit') ?? '50';
        const cursor = params.get('cursor');
        if ([...params.keys()].some(k=>!['view','limit','cursor'].includes(k) || params.getAll(k).length!==1)
            || !['active','all','trash'].includes(view) || !/^(?:[1-9][0-9]?|100)$/.test(limit)
            || (cursor !== null && !/^[a-zA-Z0-9_-]{1,140}$/.test(cursor))) return error(400,'validation');
        let time=null, id=null;
        if (cursor !== null) {
          const values = Buffer.from(cursor,'base64url').toString('utf8').split('|');
          if (values.length!==2 || !TIME.test(values[0]) || !UUID.test(values[1])) return error(400,'validation');
          [time, id]=values;
        }
        const items=await repo.list(view,Number(limit),time,id);
        const last=items.at(-1);
        const next=last ? Buffer.from(last.updated_at+'|'+last.id).toString('base64url') : cursor;
        return send(200,{items,cursor:next});
      }
      const [,v,leads,id,suffix,...extra] = path.split('/');
      if (!path.startsWith('/') || v!=='v1' || leads!=='leads' || !UUID.test(id) || extra.length
          || query.length || (suffix!==undefined && suffix!=='restore')) return error(404,'not-found');
      if (!suffix && req.method==='GET') {
        const card=await repo.get(id);
        return card ? send(200,card) : error(404,'not-found');
      }
      const action = suffix ? (req.method==='POST' && 'restore')
        : req.method==='PATCH' ? 'edit' : req.method==='DELETE' && 'trash';
      if (!action) return error(405,'method-not-allowed');
      const version=req.headers['if-match'];
      if (!version) return error(428,'version-required');
      if (version.at(0)!=='"' || version.at(-1)!=='"' || !TIME.test(version.slice(1,-1))) return error(400,'validation');
      const patch=action==='edit' ? await body(req) : {};
      if (!patch) return error(400,'validation');
      return send(200,await repo.change(id,version.slice(1,-1),action,patch));
    } catch (e) {
      if (e.code==='P0001' && ERRORS.has(e.message)) return error(ERRORS.get(e.message),e.message);
      if (['22007','22008','22021','22P05','22P02'].includes(e.code)) return error(400,'validation');
      return error(503,'unavailable');
    }
  };
}
