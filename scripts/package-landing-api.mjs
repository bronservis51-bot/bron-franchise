// Copies an explicit allowlist into a new directory. No environment, sessions or working data.
import { mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
const target=process.argv[2];
if (!target) throw new Error('Specify a new output directory');
mkdirSync(target,{mode:0o700});
for(const f of ['README.md','openapi.json','sandbox.mjs','example.mjs','client.mjs','connect.mjs']) {
  copyFileSync(new URL('../docs/landing-api/'+f,import.meta.url),join(target,f));
}
copyFileSync(new URL('./landing-api.mjs',import.meta.url),join(target,'landing-api.mjs'));
