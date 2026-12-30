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
  ('Корзина для мусора',array['https://www.ozon.ru/product/korzina-dlya-bumag-buro-kruglaya-12-l-plastik-chernyy-1859907951/'])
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
