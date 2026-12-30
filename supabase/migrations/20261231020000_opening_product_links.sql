-- Отдельная позиция на витрине. Количество на точку пока не задано.
insert into app_private.opening_product(id,category_id,sort_order,name,quantity,description,links)
select 'd8da5301-9008-437a-9ed7-3d2d5a51833c',c.id,
  coalesce((select max(sort_order) from app_private.opening_product where category_id=c.id),0)+1,
  'Подставка для гарантийных карточек','',
  'Поставьте на витрину подставку СТАММ для визиток. Используйте её для гарантийных карточек.','{}'::text[]
from app_private.opening_category c
where lower(c.name)='витрина' and not exists (
  select 1 from app_private.opening_product
  where lower(trim(name))='подставка для гарантийных карточек'
)
on conflict (id) do nothing;

-- 6.6. Публичные карточки товаров из списка владельца. Сохраняем выбранные
-- менеджером ссылки и пропускаем неоднозначные совпадения по названию.
with products(name,urls) as (values
  ('Ракель',array['https://www.ozon.ru/product/avtoshpatel-rakel-dlya-plenki-i-tonirovki-s-fetrom-zapasnaya-nakladka-5646327213/']),
  ('Пинцет',array['https://www.wildberries.ru/catalog/259848927/detail.aspx?size=404006787']),
  ('Распылитель',array['https://www.ozon.ru/product/pulverizator-parikmaherskiy-dlya-volos-melkodispersnyy-raspylitel-dlya-strizhki-i-ukladki-250-ml-4542973404/']),
  ('Тряпка маленькая',array['https://www.wildberries.ru/catalog/605958893/detail.aspx?size=824373141']),
  ('Клей для подложки',array['https://www.wildberries.ru/catalog/14211619/detail.aspx?size=42372510']),
  ('Лезвия',array['https://www.ozon.ru/product/lezviya-klassicheskie-rapira-super-stainless-100-shtuk-1331134373/']),
  ('Видеонаблюдение',array['https://www.ozon.ru/product/yandeks-ip-kamera-videonablyudeniya-2k-qhd-wi-fi-povorotnaya-dlya-doma-s-alisoy-2155955542/']),
  ('Кресло для работы',array['https://www.ozon.ru/product/kreslo-kompyuternoe-ofisnoe-rossiya-2588082215/']),
  ('Муляж телефона',array['https://www.ozon.ru/product/mulyazh-maket-smartfona-ayfon-17-pro-pro-siniy-obrazets-dlya-vitrin-2816426025/']),
  ('Менюхолдер',array['https://www.ozon.ru/product/teybl-tent-menyuholder-a4-vertikalnyy-na-derevyannoy-podstavke-4908544290/']),
  ('Корзина для мусора',array['https://www.ozon.ru/product/korzina-dlya-bumag-buro-kruglaya-12-l-plastik-chernyy-1859907951/']),
  ('Ножницы маленькие изогнутые',array['https://www.ozon.ru/product/konucci-nozhnitsy-manikyurnye-dlya-nogtey-i-kutikuly-971658163/']),
  ('Касса',array['https://www.ozon.ru/product/kassovyy-yashchik-dlya-deneg-push-funktsiya-kassa-dlya-deneg-s-zamkom-1635715205/']),
  ('Подставка для гарантийных карточек',array['https://www.ozon.ru/product/podstavka-dlya-vizitok-stamm-285620429/']),
  ('Подложка 34,5 × 32,5',array['https://www.wildberries.ru/catalog/240995413/detail.aspx?size=378643100']),
  ('Подложка 65 × 32,5',array['https://www.ozon.ru/product/lipkiy-kovrik-dlya-plottera-1615829857/']),
  ('Тряпка большая',array['https://www.wildberries.ru/catalog/243775245/detail.aspx']),
  ('Ножницы большие прямые',array['https://www.wildberries.ru/catalog/478356551/detail.aspx'])
)
update app_private.opening_product p
set links=s.urls, revision=p.revision+1
from products s
where p.name=s.name and p.supply_mode='purchase' and not p.archived
  and cardinality(p.links)=0
  and not exists (
    select 1 from app_private.opening_product other
    where other.id<>p.id and not other.archived and other.name=p.name
  );
