// Только локальное упражнение. Адрес намеренно фиксирован, чтобы не менять рабочие заявки.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const auth='Bearer '+readFileSync(new URL('./.sandbox-key',import.meta.url),'utf8').trim();
async function request(method,path,card,patch,expected=200) {
  const headers={Authorization:auth,'Content-Type':'application/json'};
  if (card) headers['If-Match']='"'+card.updated_at+'"';
  const r=await fetch('http://127.0.0.1:4187/v1/leads'+path,{method,headers,body:JSON.stringify(patch),redirect:'error'});
  assert.equal(r.status,expected);
  return r.json();
}
const page=await request('GET','?limit=1');
if (!page.items.length) throw new Error('В демо нет активных заявок. Перезапустите тренажёр.');
const path='/'+page.items[0].id;
const card=await request('GET',path);
const edited=await request('PATCH',path,card,{status:'call_back',note:'Демо • согласовать время'});
assert.equal(edited.status,'call_back');
await request('PATCH',path,card,{status:'lost'},409);
const deleted=await request('DELETE',path,edited);
assert.ok(deleted.deleted_at);
const restored=await request('POST',path+'/restore',deleted);
assert.equal(restored.deleted_at,null);
console.log('Готово. Проверены список, карточка, изменение, конфликт версий, корзина и восстановление.');
