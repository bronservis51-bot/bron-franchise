import {it, expect} from 'vitest';
import {createHash} from 'node:crypto';
import {unzipSync,strFromU8} from 'fflate';
import {createLeadKey} from '../../src/modules/leads/leadKey';
import {landingKit} from '../../scripts/landing-kit';

it('1.7: cabinet keys match the existing server fingerprint and can be issued independently',async()=>{
  const a=await createLeadKey(), b=await createLeadKey();
  expect(/^[a-f0-9]{64}$/.test(a.secret)).toBe(true);
  expect(a.secret!==b.secret && a.code!==b.code).toBe(true);
  expect(a.code==='bron1-'+createHash('sha256').update(a.secret).digest('hex')).toBe(true);
});

it('1.7: fixed public kit excludes private files and refuses privileged gateway values',()=>{
  const env={VITE_APP_ENV:'production',VITE_SUPABASE_URL:'https://api.bronservis.ru',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'};
  const kit=unzipSync(landingKit(env));
  expect(Object.keys(kit).sort()).toEqual(['README.md','client.mjs','connect.mjs','example.mjs','gateway.txt','landing-api.mjs','openapi.json','sandbox.mjs','synthetic.mjs']);
  expect(strFromU8(kit['gateway.txt']).trim()).toBe(env.VITE_SUPABASE_PUBLISHABLE_KEY);
  expect(unzipSync(landingKit({...env,VITE_APP_ENV:'staging'}))).not.toHaveProperty('gateway.txt');
  for(const key of ['sb_secret_fixture','x.'+Buffer.from('{"role":"service_role"}').toString('base64url')+'.y']) {
    expect(()=>landingKit({...env,VITE_SUPABASE_PUBLISHABLE_KEY:key})).toThrow();
  }
});
