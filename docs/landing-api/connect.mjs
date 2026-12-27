import {createHash, randomBytes} from 'node:crypto';
import {writeFileSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {landingServer} from './landing-api.mjs';
import {productionClient} from './client.mjs';

const file=name=>new URL('./'+name,import.meta.url);
const digest=value=>createHash('sha256').update(value).digest('hex');
try {
  if(process.argv[2]==='install'){
    if (!process.stdin.isTTY || process.argv.length!==3) throw Error('terminal required');
    const hidden=new Writable({write(_chunk,_encoding,done){done();}});
    const term=createInterface({input:process.stdin,output:hidden,terminal:true,historySize:0});
    try {
      console.log('Вставьте ключ из кабинета и нажмите Enter. Ввод скрыт.');
      const secret=(await term.question('')).trim();
      if (!/^[0-9a-f]{64}$/.test(secret)) throw Error('invalid format');
      writeFileSync(file('.bron-sales-key'),secret,{mode:0o600,flag:'wx'});
      console.log('Ключ сохранён. Проверьте подключение командой node connect.mjs check');
    } finally { term.close(); }
  } else if(process.argv[2]==='init'){
    const secret=randomBytes(32).toString('hex');
    writeFileSync(file('.bron-sales-key'),secret,{mode:0o600,flag:'wx'});
    writeFileSync(file('pairing.txt'),'bron1-'+digest(secret),{mode:0o600});
    console.log('Передайте владельцу только pairing.txt. Не передавайте папку или скрытый файл .bron-sales-key.');
  } else if (['start','check'].includes(process.argv[2])) {
    const secret=readFileSync(file('.bron-sales-key'),'utf8').trim();
    const publicKey=readFileSync(file('gateway.txt'),'utf8').trim();
    const repo=productionClient(publicKey,secret);
    if(process.argv[2]==='check'){
      // Определяем доступ без чтения существующих карточек.
      try { await repo.get('00000000-0000-0000-0000-000000000000'); }
      catch(e){if(e.message!=='not-found')throw e;}
      console.log('Доступ подтверждён.');
    } else {
      const server=landingServer(repo,()=>({sha256:digest(secret),expires_at:new Date(Date.now()+60000).toISOString()}));
      server.on('error',()=>{console.error('Не удалось открыть порт 4188.');process.exitCode=1;});
      server.listen(4188,'127.0.0.1',()=>console.log('РАБОЧИЕ ЗАЯВКИ • http://127.0.0.1:4188/v1/leads'));
    }
  } else console.log('node connect.mjs install | check | start | init');
} catch(e) {
  console.error(e.code==='EEXIST'?'Ключ уже существует. Перезапись запрещена.':e.message==='unauthenticated'?'Ключ не активирован или отозван.':'Проверьте файлы, доступ и соединение.');
  process.exitCode=1;
}
