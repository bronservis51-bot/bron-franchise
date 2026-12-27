import {readFileSync} from 'node:fs';
import {zipSync, strToU8} from 'fflate';
import type {Plugin} from 'vite';
import files from './landing-files.json' with {type:'json'};

const filename='BronService-Candidates-API-1.2.zip';

export function landingKit(env:Record<string,string>) {
  const entries:Record<string,Uint8Array>={};
  for (const name of files) entries[name]=readFileSync('docs/landing-api/'+name);
  entries['landing-api.mjs']=readFileSync('scripts/landing-api.mjs');
  if (env.VITE_APP_ENV==='production' && env.VITE_SUPABASE_URL==='https://api.bronservis.ru') {
    const key=env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
    const jwt=/^[-\w]+\.[-\w]+\.[-\w]+$/.test(key);
    if (!/^sb_publishable_[\w-]+$/.test(key) && !(jwt &&
        JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role==='anon')) {
      throw new Error('Public API gateway configuration required');
    }
    entries['gateway.txt']=strToU8(key+'\n');
  }
  return zipSync(entries);
}

export function landingKitPlugin(env:Record<string,string>):Plugin {
  return {
    name:'bron-candidates-kit',
    generateBundle(){this.emitFile({type:'asset',fileName:filename,source:landingKit(env)});},
    configureServer(server){
      server.middlewares.use('/'+filename,(_req,res)=>{
        res.setHeader('Content-Type','application/zip');
        res.end(landingKit({}));
      });
    },
  };
}
