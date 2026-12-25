-- Правила 6.6 и 6.6.1. Уточнения для исходных карточек. Сохраняем их id,
-- порядок, отметки по проектам и изменения, уже сделанные менеджером.
alter table app_private.opening_product
  add column supply_mode text not null default 'purchase' check (supply_mode in ('purchase','network','contractor')),
  add column contractor_contacts text not null default '' check (length(contractor_contacts)<=500),
  add constraint opening_product_guidance check (
    (supply_mode='purchase' or (fixed and unit is null and quantity=''))
    and (supply_mode='contractor' or contractor_contacts='')
    and (supply_mode<>'network' or cardinality(links)=0)
  );

with guidance(name,mode,amount,previous,notes) as (values
  ('Плёнки','network','',
   'Принты, текстура, глянцевый и матовый полиуретан. Согласуйте ассортимент и объём первой закупки.',
   'Команда франшизы подберёт плёнки для открытия вашей точки. Получите подборку у менеджера и сверьте с ней поставку.'),
  ('Дистиллированная вода','purchase','От 5 л',
   'Уточните объём первой закупки и объём одной ёмкости.',
   'Подготовьте запас дистиллированной воды. Если берёте несколько бутылок, сложите их объёмы.'),
  ('Средство для мытья посуды или шампунь','purchase','Fairy или детский шампунь Johnson’s Baby',
   'В списке указаны два варианта — Fairy или шампунь. Уточните выбор и объём у менеджера.',
   'Выберите одно из двух средств. Покупать оба не нужно.'),
  ('Видеонаблюдение','purchase','От 1 камеры Яндекс',
   'Согласуйте состав системы и расположение камер с учётом планировки точки.',
   'Направьте камеру прежде всего на кассу. После установки проверьте, что касса хорошо видна в кадре.'),
  ('Мебель','contractor','',
   'Сверьте состав мебели с проектом островка и размерами площадки.',
   'Передайте мебельному производству размеры площадки и стандарты сети. Производство разработает проект мебели для вашей точки. Сверьте проект с менеджером до изготовления. Кресла для смены указаны отдельно.'),
  ('Реклама','contractor','',
   'Согласуйте с менеджером, какие рекламные материалы понадобятся к открытию.',
   'Закажите у подрядчика буквы, логотипы и вывески для островка или помещения. Передайте ему размеры места и материалы сети. Согласуйте макет с менеджером до изготовления.'),
  ('Мусорные пакеты','purchase','2 рулона',
   'Подберите объём пакетов под корзину и уточните необходимый запас.',
   'Подберите пакеты по объёму корзины для мусора.')
)
update app_private.opening_product i
set supply_mode=g.mode,quantity=g.amount,description=g.notes,revision=i.revision+1,
    links=case when g.name='Видеонаблюдение' then
      array['https://www.ozon.ru/product/yandeks-ip-kamera-videonablyudeniya-2k-qhd-wi-fi-povorotnaya-dlya-doma-s-alisoy-2155955542/']
      else i.links end
from guidance g
where i.name=g.name and i.description=g.previous and i.quantity='' and i.unit is null
  and i.revision=1 and not i.archived and cardinality(i.links)=0;

update app_private.opening_product set fixed=false, revision=revision+1,
  description='Предусмотрите по одному креслу для каждого сотрудника, который одновременно работает в смене.'
where name='Кресло для работы' and unit='piece' and fixed and quantity='1'
  and description='Проверьте, что кресло подходит по высоте и помещается за стойкой.'
  and revision=1 and not archived and cardinality(links)=0;

-- Материалы можно снять с публикации, даже если новая версия ещё не готова.
create or replace function public.opening_product_save(p_id uuid,p_revision integer,p_name text,p_quantity text,p_links text[],p_archived boolean)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  p_name := trim(coalesce(p_name,''));
  p_quantity := trim(coalesce(p_quantity,''));
  if p_id is null or p_archived is null or length(p_name) not between 1 and 150 or length(p_quantity)>60
     or p_links is null or cardinality(p_links)>10 or array_ndims(p_links)<>1
     or (cardinality(p_links)=0 and not exists (
       select 1 from app_private.opening_product where id=p_id and revision=p_revision
         and (cardinality(links)=0 or supply_mode='contractor')
     )) or exists (
       select 1 from unnest(p_links) url where url is null or length(url)>2048
         or url !~* '^https://([a-z0-9-]+[.])+[a-z]{2,63}/[^[:space:][:cntrl:]\\]+$'
         or exists (select 1 from public.partner where order_url=url)
         or url ~* '^https://([a-z0-9-]+[.])*moysklad[.]ru/'
     ) then
    perform app_private.fail('validation','Проверьте название, количество и публичные ссылки на товары');
  end if;
  if p_revision=0 then
    insert into app_private.opening_product(id,name,quantity,links,archived)
      values(p_id,p_name,p_quantity,p_links,p_archived) on conflict do nothing;
  else
    update app_private.opening_product set name=p_name,quantity=p_quantity,links=p_links,
      archived=p_archived,revision=revision+1 where id=p_id and revision=p_revision;
  end if;
  if not found then perform app_private.fail('version-conflict','Список изменился. Откройте товар заново.'); end if;
  perform app_private.audit('opening.product','opening_product',p_id,null,
    jsonb_build_object('revision',p_revision+1,'archived',p_archived));
end $$;

revoke all on function public.opening_product_save(uuid,integer,text,text,text[],boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.opening_product_save(uuid,integer,text,text,text[],boolean) to authenticated;

-- Та же проверка версии, категории, ссылок и описания, что у обычных позиций.
create function public.opening_contractor_save(p_id uuid,p_revision integer,p_name text,
  p_links text[],p_archived boolean,p_description text,p_category uuid,p_contacts text)
returns void language plpgsql security definer set search_path = pg_catalog, public, app_private, pg_temp as $$
begin
  perform app_private.require_user();
  perform app_private.require_perm('org.manage');
  p_contacts := btrim(coalesce(p_contacts,''), E' \t\r\n');
  if length(p_contacts)>500 or not exists (
    select 1 from app_private.opening_product where id=p_id and supply_mode='contractor'
  ) then
    perform app_private.fail('validation','Проверьте карточку и контакты подрядчика');
  end if;
  perform public.opening_catalog_save(p_id,p_revision,p_name,'',null,true,p_links,p_archived,p_description,p_category);
  update app_private.opening_product set contractor_contacts=p_contacts where id=p_id;
end $$;

revoke all on function public.opening_contractor_save(uuid,integer,text,text[],boolean,text,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.opening_contractor_save(uuid,integer,text,text[],boolean,text,uuid,text) to authenticated;
insert into app_private.client_command(fn) values
  ('public.opening_contractor_save(uuid,integer,text,text[],boolean,text,uuid,text)');
