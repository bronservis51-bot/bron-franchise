-- 6.6. Кабель входит в комплект плоттера. Архив сохраняет отметки точек.
with removed as (
  update app_private.opening_product
  set archived=true,revision=revision+1
  where name='Кабель для плоттера' and supply_mode='purchase' and not archived
    and description='Уточните типы разъёмов и проверьте, какие кабели уже есть в комплекте плоттера.'
  returning id,category_id
), ranked as (
  select id,row_number() over(partition by category_id order by sort_order,lower(name),id) as pos
  from app_private.opening_product
  where not archived and category_id in (select category_id from removed)
    and id not in (select id from removed)
)
update app_private.opening_product p set sort_order=r.pos
from ranked r where p.id=r.id and p.sort_order<>r.pos;

-- Номера WhatsApp заполняются через закрытый редактор общего плана.
-- Не заменяем ссылки и описания, которые уже изменил менеджер.
with choices(name,previous,notes,url) as (values
  ('Ножницы маленькие прямые',
    'Маленькие ножницы с прямыми лезвиями. Изогнутые ножницы идут отдельной позицией.',
    'Маникюрные ножницы FLORANS с прямыми лезвиями. Изогнутые ножницы идут отдельной позицией.',
    'https://www.ozon.ru/product/nozhnitsy-dlya-manikyura-dlya-pedikyura-dlya-nogtey-florans-918597472/'),
  ('Коврик для поклейки',
    'Сверьте размер коврика со свободным местом на рабочей поверхности.',
    'Серый силиконовый коврик 450 × 300 мм для рабочего стола. Подложки для плоттера указаны отдельно.',
    'https://www.ozon.ru/product/termostoykiy-silikonovyy-kovrik-dlya-payki-450x300-seryy-1888170303/'),
  ('Подставка для муляжа',
    'Для размещения муляжей телефонов. Сверьте количество с числом муляжей.',
    'Чёрная складная подставка для телефона. Для каждого муляжа нужна отдельная подставка.',
    'https://www.ozon.ru/product/podstavka-dlya-telefona-nastolnaya-skladnoy-derzhatel-dlya-smartfona-chernyy-5180327569/'),
  ('Строительный фен',
    'Модель из списка — Felisatti ФЭ2000ЭМ. Сверьте обозначение модели перед покупкой.',
    'Строительный фен Ресанта ФЭ-2000ЭКД. Перед заказом сверьте модель и комплектацию.',
    'https://www.dns-shop.ru/product/f680214a57663330/stroitelnyj-fen-resanta-fe-2000ekd/'),
  ('Лампа',
    'Для освещения рабочего места. Проверьте, где разместить лампу и подключить питание.',
    'Настольная лампа ЭРА N-214 с цоколем E27. Проверьте, где закрепить лампу и подключить её к сети.',
    'https://www.ozon.ru/product/lampa-nastolnaya-dlya-shkolnika-era-n-214-e27-skladnaya-povorotnaya-ot-seti-loft-1607686633/'),
  ('Мусорные пакеты',
    'Подберите пакеты по объёму корзины для мусора.',
    'Для корзины Buro на 12 л подойдут пакеты на 20 л размером 50 × 60 см с запасом на загиб. По ссылке один рулон, закажите два.',
    'https://www.ozon.ru/product/meshki-dlya-musora-20-l-15-sht-6580581452/'),
  ('Дистиллированная вода',
    'Подготовьте запас дистиллированной воды. Если берёте несколько бутылок, сложите их объёмы.',
    'На открытие хватит одной пятилитровой бутылки дистиллированной воды «Аляска».',
    'https://www.ozon.ru/product/distillirovannaya-voda-alyaska-5l-pet-5337331933/'),
  ('Праймер','Активатор клея для плёнки. Сверьте назначение перед покупкой.',
    'Закажите праймер на складе «Бронь Сервис». Уточните наличие и способ получения в WhatsApp.',null),
  ('Режущий плоттер','Модель из списка — Expert II-24. Перед заказом проверьте комплектацию и наличие кабелей.',
    'По поводу плоттера Expert II-24 напишите в РА «Интек». Проверьте наличие кабеля в комплекте.',null),
  ('Дощечка для плёнок','Для демонстрации образцов плёнок. Проверьте количество дощечек в наборе.',
    'Закажите плашки для образцов плёнок у рекламного агентства PR. Укажите материал ПВХ5 и размер 19,8 × 9,8.',null)
)
update app_private.opening_product p
set name=case when p.name='Дощечка для плёнок' then 'Плашка/Табличка — ПВХ5 19,8 × 9,8' else p.name end,
    description=c.notes,
    links=case when c.url is null then p.links else array[c.url] end,
    revision=p.revision+1
from choices c
where p.name=c.name and p.description=c.previous and p.supply_mode='purchase' and not p.archived
  and (c.url is null or cardinality(p.links)=0)
  and not exists (
    select 1 from app_private.opening_product other
    where other.id<>p.id and not other.archived and (other.name=p.name
      or (p.name='Дощечка для плёнок' and other.name='Плашка/Табличка — ПВХ5 19,8 × 9,8'))
  );
