import { useQuery } from '@tanstack/react-query';
import { command } from '../../platform/backend';
import type { Launch } from './LaunchChecklist';
import type { Opening } from './openings';

export type Task = {id:string; title:string; hidden?:boolean};
export type Content = {title:string; text:string; slug:string};
export type Step = Content & {
  id:string; tasks:Task[]; links:string[]; hidden?:boolean;
  additional?:Content; repeat?:Content;
};
export type Outline = {revision:string; steps:Step[] | null};
export type Scope = {partner:string|null; request:string|null; cycle:number|null};

export function outlineScope(partner:string|null, project?:Launch|Opening|null):Scope {
  return {partner,request:project && 'id' in project ? project.id : null,
    cycle:project && !('id' in project) ? project.cycle ?? 0 : null};
}
export function outlineKey(scope:Scope) {
  return ['opening-outline',scope.partner,scope.request,scope.cycle] as const;
}
export function useOutline(scope:Scope,enabled=true) {
  return useQuery({
    queryKey:outlineKey(scope),enabled,staleTime:0,refetchInterval:60_000,
    queryFn:()=>command<Outline>('opening_outline',scope),
  });
}

// Default plan for openings that predate a saved template.
export const initialSteps:Step[] = [
  {id:'start',title:'Договор',text:'Здесь можно сверить условия работы с менеджером.',slug:'dogovor-territoriya',
    additional:{title:'Заявка на точку',text:'Менеджер видит заявку и ваши отметки.',slug:'zapusk-podgotovka'},
    repeat:{title:'Повторный запуск',text:'Обсудите с менеджером, что потребуется для повторного запуска.',slug:'zapusk-podgotovka'},
    tasks:[],links:[]},
  {id:'location',title:'Выбор места',slug:'zapusk-podgotovka',links:[],
    text:'До аренды сверьте эскиз с планом места. Уточните у ТЦ допустимые размеры, подключение электричества и условия монтажа.',
    tasks:[
      {id:'location_requirements',title:'Проверьте, поместится ли островок и разрешён ли монтаж'},
      {id:'location_options',title:'Соберите варианты площадок'},
      {id:'location_review',title:'Обсудите варианты с менеджером'},
    ]},
  {id:'island',title:'Проект и монтаж',text:'',slug:'zapusk-podgotovka',links:[],tasks:[
    {id:'island_brief',title:'Передайте подрядчику данные площадки'},
    {id:'island_design',title:'Согласуйте проект островка'},
    {id:'island_installed',title:'Примите готовый островок после монтажа'},
  ]},
  {id:'purchase',title:'Закупка',text:'',slug:'zakupki',tasks:[],links:[]},
  {id:'team',title:'Команда и обучение',text:'',slug:'komanda',links:[],tasks:[
    {id:'team_ready',title:'Определите, кто выйдет в первую смену'},
  ]},
  {id:'finish',title:'Открытие точки',slug:'upravlenie-tochkoy',links:[],tasks:[],
    text:'Согласуйте дату с менеджером. После подтверждения открытия на главной появится выручка этой точки.'},
];

// Older saved plans keep their original task IDs, order and custom stage names.
export function planSteps(outline:Outline):Step[] {
  return outline.steps?.map(step=>step.id==='purchase' && step.title==='Закупка материалов и инструментов'
    ? {...step,title:'Закупка'} : step) ?? initialSteps;
}

const translations = new Map([
  ['Договор','Sözleşme'],['Заявка на точку','Şube talebi'],['Повторный запуск','Yeniden açılış'],
  [initialSteps[0].text,'Çalışma koşullarını yöneticiyle görüşebilirsiniz.'],
  [initialSteps[0].additional!.text,'Yönetici talebinizi ve ilerlemenizi görür.'],
  [initialSteps[0].repeat!.text,'Yeniden açılış için gerekenleri yöneticiyle görüşün.'],
  ['Выбор места','Yer seçimi'],['Проект и монтаж','Proje ve montaj'],
  ['Закупка','Satın alma'],['Команда и обучение','Ekip ve eğitim'],
  [initialSteps[1].text,'Kiralamadan önce taslağı yer planıyla karşılaştırın. AVM ile izin verilen ölçüleri, elektrik bağlantısını ve montaj koşullarını görüşün.'],
  ['Открытие точки','Şube açılışı'],[initialSteps[5].text,'Tarihi yöneticiyle netleştirin. Açılış onaylanınca ana sayfada bu şubenin cirosu görünecek.'],
  ['Проверьте, поместится ли островок и разрешён ли монтаж','Stand ölçülerini ve kurulum iznini kontrol edin'],
  ['Соберите варианты площадок','Yer seçeneklerini toplayın'],['Обсудите варианты с менеджером','Seçenekleri yöneticiyle görüşün'],
  ['Передайте подрядчику данные площадки','Yer bilgilerini yükleniciye iletin'],['Согласуйте проект островка','Stand projesini onaylayın'],
  ['Примите готовый островок после монтажа','Montajdan sonra standı teslim alın'],
  ['Определите, кто выйдет в первую смену','İlk vardiyada kimin çalışacağını belirleyin'],
]);

export function visibleSteps(outline:Outline,first:boolean,request:boolean,t:(ru:string,tr:string)=>string) {
  const local = (value:string)=>t(value,translations.get(value) ?? value);
  return planSteps(outline).filter(step=>!step.hidden).map(step=>{
    const content = step.id==='start' && !first ? (request ? step.additional : step.repeat) ?? step : step;
    return {...step,title:local(content.title),text:local(content.text),slug:content.slug,
      // Preserve manager edits and historical marks in saved plans.
      tasks:step.tasks.filter(task=>!task.hidden &&
        !(task.id==='launch_learning' && task.title.trim()==='Изучите материалы по открытию')).map(task=>({...task,title:local(task.title)}))};
  });
}
