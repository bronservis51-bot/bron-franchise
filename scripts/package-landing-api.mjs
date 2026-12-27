// Copies an explicit allowlist into a new directory. No environment, sessions or working data.
import { mkdirSync, copyFileSync } from 'node:fs';
import files from './landing-files.json' with {type:'json'};
import { join } from 'node:path';
const target=process.argv[2];
if (!target) throw new Error('Specify a new output directory');
mkdirSync(target,{mode:0o700});
for(const f of files) {
  copyFileSync(new URL('../docs/landing-api/'+f,import.meta.url),join(target,f));
}
copyFileSync(new URL('./landing-api.mjs',import.meta.url),join(target,'landing-api.mjs'));
