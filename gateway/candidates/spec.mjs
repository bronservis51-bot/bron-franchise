import {readFileSync} from 'node:fs';

const json=schema=>({'application/json':{schema}});
const success=schema=>({description:'Успешно',content:json(schema)});
const ref=name=>({$ref:'#/components/schemas/'+name});
const uuid={type:'string',format:'uuid'};
const time={type:'string',format:'date-time'};
const url={type:'string',format:'uri',pattern:'^https://',maxLength:1024,example:'https://example.org/candidates'};
const event={type:'object',additionalProperties:false,required:['id','lead_id','type','occurred_at'],properties:{
  id:uuid,lead_id:uuid,occurred_at:time,type:{type:'string',enum:['lead.created','lead.updated','lead.trashed','lead.restored','lead.recontacted']}
}};
const subscription={type:'object',required:['enabled'],properties:{
  enabled:{type:'boolean'},id:uuid,url,created_at:time,pending:{type:'integer'},failed:{type:'integer'},
  events:{type:'array',items:ref('Event'),description:'Только в песочнице. До 20 последних событий вместо передачи по сети.'}
}};

export function specification(){
  const spec=JSON.parse(readFileSync(new URL('../../docs/landing-api/openapi.json',import.meta.url)));
  spec.info.version='1.0.0';
  spec.info.description='API заявок кандидатов. Передавайте ключ через Authorization: Bearer. На рабочем сервере изменяются оригиналы. В песочнице сначала создайте сессию через POST /sandbox/session. Полученный token действует 30 минут. До 120 запросов в минуту с одного IP. При 429 подождите минуту.';
  spec.servers=[{url:'https://api.bronservis.ru/sandbox',description:'Песочница'},{url:'https://api.bronservis.ru',description:'Рабочая среда'}];
  const schemas=spec.components.schemas;
  Object.assign(schemas,{Event:event,Subscription:subscription});
  for(const path of Object.values(spec.paths))for(const op of Object.values(path)){
    op.tags=['Заявки'];
    for(const p of op.parameters??[])if(p.name==='id')p.description='ID карточки кандидата';
  }
  spec.paths['/session']={post:{tags:['Песочница'],operationId:'sandboxSession',security:[],summary:'Создать изолированную сессию на 30 минут',
    servers:[spec.servers[0]],responses:{201:{description:'Новая сессия',content:json({type:'object',required:['token','expires_at'],
      properties:{token:{type:'string',pattern:'^test_[0-9a-f]{64}$'},expires_at:time}})},429:{description:'Достигнут лимит сессий'}}}};
  const hook=(operationId,summary,schema)=>({operationId,summary,tags:['Вебхук'],responses:{200:success(schema),
    ...Object.fromEntries([400,401,429,503].map(n=>[n,{description:'Ошибка запроса',content:json(ref('Error'))}]))}});
  spec.paths['/v1/webhook']={
    get:hook('webhookStatus','Проверить подписку и очередь',ref('Subscription')),
    put:{...hook('webhookSet','Создать или заменить подписку',{allOf:[ref('Subscription'),{type:'object',required:['signing_secret'],properties:{signing_secret:{type:'string',description:'Сохраните для проверки подписи. Выдаётся только при настройке.'}}}]}),
      description:'Один HTTPS-адрес на подключение. Замена удаляет старую очередь и меняет секрет подписи. В песочнице внешних запросов нет. Список учебных событий доступен через GET /v1/webhook.',
      requestBody:{required:true,content:json({type:'object',additionalProperties:false,required:['url'],properties:{url}})}},
    delete:hook('webhookDelete','Отключить и удалить очередь',ref('Subscription'))
  };
  spec.webhooks={candidateChanged:{post:{summary:'Уведомление об изменении заявки',
    description:'HMAC-SHA256 с ключом signing_secret как текст UTF-8 по строке timestamp + точка + исходное тело запроса. Принимайте отклонение времени до 5 минут и исключайте дубли по id события. Ответ за 5 секунд. До 10 попыток. Порядок доставки не гарантирован.',
    parameters:['X-Bron-Timestamp','X-Bron-Signature'].map((name,i)=>({name,in:'header',required:true,schema:{type:'string',pattern:i?'^sha256=[a-f0-9]{64}$':'^[0-9]+$'}})),
    security:[],requestBody:{required:true,content:json(ref('Event'))},responses:{'2XX':{description:'Принято'}}}}};
  return spec;
}
