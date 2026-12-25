-- Первый лист предоставленного списка открытия, строки 2–36. Только общая
-- номенклатура. Без бюджета, оплат, личных примечаний и отметок конкретной точки.
-- Пустая единица означает, что количественная норма пока не задана.
insert into app_private.opening_category(name,sort_order)
select c.name,(select coalesce(max(sort_order),0) from app_private.opening_category) + c.pos
from (values ('Рабочее место',1),('Витрина и реклама',2),('Хозяйственные товары',3)) as c(name,pos)
on conflict do nothing;

with source(category,pos,name,quantity,unit,description) as (values
  ('Инструменты',1,'Ножницы большие прямые','1','piece','Большие ножницы с прямыми лезвиями. Проверьте форму и размер.'),
  ('Инструменты',2,'Ножницы маленькие прямые','1','piece','Маленькие ножницы с прямыми лезвиями. Изогнутые ножницы идут отдельной позицией.'),
  ('Инструменты',3,'Ножницы маленькие изогнутые','1','piece','Для работы с мелкими деталями. Проверьте, что лезвия изогнутые.'),
  ('Инструменты',4,'Ракель','2','piece','Для разглаживания плёнки. Уточните, сколько ракелей в упаковке.'),
  ('Инструменты',5,'Пинцет','2','piece','Для работы с мелкими деталями плёнки. Проверьте комплектацию набора.'),
  ('Инструменты',6,'Распылитель','1','piece','Для рабочего места сотрудника. Проверьте, что в комплекте есть ёмкость и насадка.'),
  ('Инструменты',7,'Коврик для поклейки','1','piece','Сверьте размер коврика со свободным местом на рабочей поверхности.'),

  ('Расходники',1,'Тряпка маленькая','1','piece','Маленькая тряпка для работы. Большая указана отдельно.'),
  ('Расходники',2,'Тряпка большая','1','piece','Большая тряпка для работы. Маленькая указана отдельно.'),
  ('Расходники',3,'Клей для подложки','1','piece','Проверьте совместимость клея с выбранной подложкой.'),
  ('Расходники',4,'Праймер','1','piece','Активатор клея для плёнки. Сверьте назначение перед покупкой.'),
  ('Расходники',5,'Плёнки','',null,'Принты, текстура, глянцевый и матовый полиуретан. Согласуйте ассортимент и объём первой закупки.'),
  ('Расходники',6,'Лезвия','1','pack','Сверьте тип лезвий с инструментом и проверьте количество в упаковке.'),
  ('Расходники',7,'Дистиллированная вода','',null,'Уточните объём первой закупки и объём одной ёмкости.'),
  ('Расходники',8,'Средство для мытья посуды или шампунь','',null,'В списке указаны два варианта — Fairy или шампунь. Уточните выбор и объём у менеджера.'),

  ('Оборудование',1,'Режущий плоттер','1','piece','Модель из списка — Expert II-24. Перед заказом проверьте комплектацию и наличие кабелей.'),
  ('Оборудование',2,'Ноутбук','1','piece','В списке указан ноутбук с оперативной памятью от 4 ГБ. Проверьте совместимость с плоттером.'),
  ('Оборудование',3,'Строительный фен','1','piece','Модель из списка — Felisatti ФЭ2000ЭМ. Сверьте обозначение модели перед покупкой.'),
  ('Оборудование',4,'Кабель для плоттера','2','piece','Уточните типы разъёмов и проверьте, какие кабели уже есть в комплекте плоттера.'),
  ('Оборудование',5,'Видеонаблюдение','',null,'Согласуйте состав системы и расположение камер с учётом планировки точки.'),
  ('Оборудование',6,'Касса','1','piece','Согласуйте с менеджером, что потребуется для оснащения кассы.'),

  ('Рабочее место',1,'Мебель','',null,'Сверьте состав мебели с проектом островка и размерами площадки.'),
  ('Рабочее место',2,'Кресло для работы','1','piece','Проверьте, что кресло подходит по высоте и помещается за стойкой.'),
  ('Рабочее место',3,'Подложка 34,5 × 32,5','1','piece','Сверьте размер и единицы измерения с проектом. Второй размер указан отдельно.'),
  ('Рабочее место',4,'Подложка 65 × 32,5','1','piece','Сверьте размер и единицы измерения с проектом. Второй размер указан отдельно.'),
  ('Рабочее место',5,'Органайзер для инвентаря','1','piece','Проверьте, поместятся ли инструменты в органайзер, а сам органайзер на стойку.'),
  ('Рабочее место',6,'Лампа','1','piece','Для освещения рабочего места. Проверьте, где разместить лампу и подключить питание.'),

  ('Витрина и реклама',1,'Муляж телефона','4','piece','Для демонстрации на витрине. Проверьте совместимость с подставками.'),
  ('Витрина и реклама',2,'Подставка для муляжа','4','piece','Для размещения муляжей телефонов. Сверьте количество с числом муляжей.'),
  ('Витрина и реклама',3,'Дощечка для плёнок','100','piece','Для демонстрации образцов плёнок. Проверьте количество дощечек в наборе.'),
  ('Витрина и реклама',4,'Менюхолдер','1','piece','Для размещения информации на стойке. Сверьте размер с форматом печати.'),
  ('Витрина и реклама',5,'Реклама','',null,'Согласуйте с менеджером, какие рекламные материалы понадобятся к открытию.'),

  ('Хозяйственные товары',1,'Корзина для мусора','1','piece','Сверьте габариты корзины с местом под стойкой.'),
  ('Хозяйственные товары',2,'Мусорные пакеты','',null,'Подберите объём пакетов под корзину и уточните необходимый запас.')
)
insert into app_private.opening_product(id,category_id,sort_order,name,quantity,unit,fixed,description,links)
select gen_random_uuid(),c.id,
  coalesce((select max(sort_order) from app_private.opening_product where category_id=c.id),0)+s.pos,
  s.name,s.quantity,s.unit,true,s.description,'{}'::text[]
from source s join app_private.opening_category c on lower(c.name)=lower(s.category)
where not exists (select 1 from app_private.opening_product i where lower(trim(i.name))=lower(s.name));

-- Менеджер может редактировать и архивировать импортированный товар до
-- добавления первой ссылки. Для новых позиций и уже заданных ссылок правила прежние.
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
       select 1 from app_private.opening_product where id=p_id and revision=p_revision and cardinality(links)=0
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
