// Локальный тренажёр HTTP-контракта для интегратора. Только память процесса и учебные записи.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { landingServer } from './landing-api.mjs';

import {syntheticRepository} from './synthetic.mjs';
const mock=syntheticRepository();
const token=randomBytes(32).toString('hex');
const key={sha256:createHash('sha256').update(token).digest('hex'),expires_at:new Date(Date.now()+86400000).toISOString()};
const app=landingServer(mock,()=>key);
app.on('error',()=>{console.error('Не удалось открыть локальный порт 4187.');process.exitCode=1;});
app.listen(4187,'127.0.0.1',()=>{
  writeFileSync(new URL('./.sandbox-key',import.meta.url),token,{mode:0o600});
  console.log('Демо на http://127.0.0.1:4187 • Упражнение в другом терминале: node example.mjs');
});
