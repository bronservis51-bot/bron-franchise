-- 6.6. Добавляем варианты из Ozon без привязки к адресу, цене или сроку доставки.
-- Сохраняем изменения менеджера и все отметки точек.
with goods(name,previous,notes,url) as (values
  ('Ноутбук',
   'В списке указан ноутбук с оперативной памятью от 4 ГБ. Проверьте совместимость с плоттером.',
   'Для программы печати нужен ноутбук с Windows и оперативной памятью от 4 ГБ. Перед покупкой проверьте совместимость программы и драйвера плоттера с версией Windows.',
   'https://www.ozon.ru/product/noutbuk-15-6-intel-celeron-n5095-ram-4-gb-ssd-128-gb-intel-uhd-graphics-750-windows-home-serebristyy-1676314380/'),
  ('Органайзер для инвентаря',
   'Проверьте, поместятся ли инструменты в органайзер, а сам органайзер на стойку.',
   'Небольшой круглый стакан из металлической сетки для ножниц и других инструментов на рабочем столе.',
   'https://www.ozon.ru/product/stakan-dlya-kantselyarii-metallicheskiy-organayzer-dlya-kantselyarii-podstavka-dlya-ruchek-chernyy-1851994985/')
)
update app_private.opening_product p
set links=array[g.url],description=case when p.description=g.previous then g.notes else p.description end,
    revision=p.revision+1
from goods g
where p.name=g.name and p.supply_mode='purchase' and not p.archived and cardinality(p.links)=0
  and not exists (select 1 from app_private.opening_product other
    where other.id<>p.id and not other.archived and other.name=p.name);

update app_private.opening_product
set description='Плёнки доставляем с нашего склада. Согласуйте с менеджером ассортимент и количество для открытия.',
    revision=revision+1
where supply_mode='network' and not archived and name='Плёнки'
  and description='Команда франшизы подберёт плёнки для открытия вашей точки. Получите подборку у менеджера и сверьте с ней поставку.';

update app_private.opening_product
set description='Вы можете обратиться к нашему партнёру или выбрать другого подрядчика. Передайте проектировщику размеры площадки и стандарты сети. До изготовления мебели согласуйте проект с менеджером. Кресла для смены указаны отдельно.',
    revision=revision+1
where supply_mode='contractor' and not archived and name='Мебель'
  and description='Передайте мебельному производству размеры площадки и стандарты сети. Производство разработает проект мебели для вашей точки. Сверьте проект с менеджером до изготовления. Кресла для смены указаны отдельно.';
