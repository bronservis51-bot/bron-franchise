import { ChevronRight } from 'lucide-react';
import { useLocale } from '../../platform/locale';
import shiftTeam from './assets/team-shift.png';
import shiftNotification from './assets/shift-notification.webp';
import allLocations from './assets/all-locations.webp';
import profit from './assets/net-profit.webp';
import managerFinance from './assets/manager-partner-finance.webp';
import appearanceLight from './assets/appearance-light.webp';
import appearanceDark from './assets/appearance-dark.webp';
import staffGoal from './assets/daily-plan-staff.webp';
import revenueOutlook from './assets/daily-plan-franchisee.webp';
import staffShiftHome from './assets/staff-shift-home.webp';
import staffHistory from './assets/staff-shift-history.webp';
import savedShiftRevenue from './assets/staff-saved-shift-revenue.webp';

import outlineUpdate from './assets/apply-preview.png';
import singleInbox from './assets/single-inbox.png';
import singlePurchase from './assets/single-purchase.png';
import outlineShared from './assets/outline-shared.png';
import outlinePoint from './assets/outline-point.png';
import openingProducts from './assets/opening-products.png';
import openingFurniture from './assets/opening-furniture.png';
import openingTabs from './assets/opening-tabs.png';
import openingPlan from './assets/opening-plan.png';
import approvedManager from './assets/approved-manager.webp';
import approvedStaff from './assets/approved-staff.webp';
import approvedOwner from './assets/approved-franchisee.webp';

type Text = readonly [russian: string, turkish: string];

export interface ReleaseUpdate {
  id: string;
  emoji: string;
  title: Text;
  description: Text;
  changes?: Text[];
  images?: { url: string; caption: Text }[];
}

const updates: ReleaseUpdate[] = [
  {
    id: 'team-shift-close',
    emoji: '👥',
    title: ['Одна касса на всю смену', 'Tüm ekip için tek kasa'],
    description: ['При сдаче кассы отметьте коллег, и каждый увидит своё начисление.', 'Ciroyu kaydederken ekibinizi seçin, herkes kendi kazancını görsün.'],
    changes: [
      ['Выберите «Только я» или до двух коллег. Выручку за день вносит один человек.',
        '“Sadece ben” seçeneğini veya en fazla iki iş arkadaşınızı seçin. Ciroyu tek kişi girer.'],
      ['Если вас пропустили, нажмите «Я тоже работал». Ошибки в списке можно отправить руководителю.',
        'Adınız eksikse “Ben de çalıştım”a dokunun. Liste hatalarını yöneticiye iletebilirsiniz.'],
    ],
    images: [{ url: shiftTeam, caption: ['Пример смены на учебной точке', 'Eğitim mağazasında örnek vardiya'] }],
  },
  {
    id: 'opening-single-editor',
    emoji: '📋',
    title: ['Единый план открытия', 'Tek açılış planı'],
    description: ['В «Заявках» менеджер открывает «План открытия» и управляет закупкой и подрядчиками внутри этапов.',
      'Yönetici, “Başvurular” altında “Açılış planı”nı açarak satın alma ve yüklenicileri ilgili aşamalarda yönetir.'],
    changes: [
      ['В «Проекте и монтаже» выберите «Подрядчики», чтобы обновить инструкции по мебели и рекламе.',
        'Mobilya ve reklam talimatlarını güncellemek için “Proje ve montaj” altında “Yükleniciler”i seçin.'],
      ['В разделе «Закупка» откройте «Список закупки». Кнопка «К этапу» вернёт вас к черновику.',
        '“Satın alma” altında “Alışveriş listesi”ni açın. “Aşamaya dön” düğmesiyle taslağa dönün.'],
      ['В «Изменить план точки» нажмите «Обновить по общему плану». Сверьте изменения и подтвердите замену. Галочки и сроки сохранятся.',
        '“Şube planını düzenle” bölümünde “Genel plana göre güncelle”yi seçin. Değişiklikleri inceleyip onaylayın. İşaretler ve tarihler korunur.'],
    ],
    images: [
      { url: singleInbox, caption: ['План открытия над поиском заявок', 'Başvuru aramasının üstündeki açılış planı'] },
      { url: singlePurchase, caption: ['Список закупки внутри этапа', 'Aşamadaki alışveriş listesi'] },
      { url: outlineUpdate, caption: ['Сравнение перед обновлением одной точки', 'Tek şubeyi güncellemeden önce karşılaştırma'] },
    ],
  },
  {
    id: 'opening-outline',
    emoji: '🗂️',
    title: ['Редактор плана открытия', 'Açılış planı düzenleyicisi'],
    description: ['Менеджер по франшизе может менять этапы и задачи для будущих открытий или для одной точки.',
      'Franchise yöneticisi gelecek açılışların veya tek bir şubenin aşamalarını ve görevlerini düzenleyebilir.'],
    changes: [
      ['В «Заявках» → «Открытие точек» выберите «План открытия». Автоматически изменения получат только новые точки.',
        '“Başvurular” → “Şube açılışları” altında “Açılış planı”nı seçin. Değişiklikler yalnızca yeni şubelere otomatik uygulanır.'],
      ['В карточке открытия нажмите «Изменить план точки», чтобы изменить только её этапы, материалы и задачи.',
        'Sadece bir şubenin aşamalarını, kaynaklarını ve görevlerini değiştirmek için açılış kartında “Şube planını düzenle”ye dokunun.'],
    ],
    images: [
      { url: outlineShared, caption: ['Стрелки меняют порядок этапов', 'Oklarla aşamaların sırasını değiştirin'] },
      { url: outlinePoint, caption: ['Название точки видно над полями этапа', 'Şube adı aşama alanlarının üstünde görünür'] },
    ],
  },
  {
    id: 'opening-products',
    emoji: '📦',
    title: ['Закупка к открытию', 'Açılış için alışveriş'],
    description: ['В плане открытия видно, сколько товаров уже есть на точке. Отмечайте товары прямо в категории или в карточке.',
      'Açılış planında şubede kaç ürünün hazır olduğunu görebilirsiniz. Ürünleri kategoride veya ürün sayfasında işaretleyin.'],
    changes: [
      ['Укажите число сотрудников в смене. Для каждого предусмотрено одно кресло. Плёнки подберёт команда франшизы.',
        'Vardiyadaki çalışan sayısını girin. Her çalışan için bir sandalye hesaplanır. Filmleri franchise ekibi seçer.'],
      ['На этапе «Проект и монтаж» откройте «Мебель» или «Рекламу». Там вы найдёте инструкции для заказа у подрядчиков.',
        'Yüklenicilere nasıl sipariş vereceğinizi öğrenmek için “Proje ve montaj” aşamasında “Mobilya” veya “Reklam” sayfasını açın.'],
      ['На этапе закупки в «Плане открытия» менеджер открывает «Список закупки», выбирает «Категории и порядок» и перемещает категории и товары стрелками.',
        'Yönetici “Açılış planı”ndaki satın alma aşamasında “Alışveriş listesi” altında “Kategoriler ve sıralama” seçeneğini açarak kategorileri ve ürünleri oklarla sıralar.'],
    ],
    images: [
      { url: openingProducts, caption: ['Количество отмеченных товаров в каждой категории', 'Her kategoride işaretlenen ürün sayısı'] },
      { url: openingFurniture, caption: ['Мебель и реклама в разделе «Подрядчики»', '“Yükleniciler” bölümünde mobilya ve reklam'] },
    ],
  },
  {
    id: 'opening-requests',
    emoji: '🏪',
    title: ['Открытие новой точки', 'Yeni şube açılışı'],
    description: ['Франчайзи может отправить заявку через «+» на главной и следить за подготовкой рядом с работающими точками.',
      'Franchise işletmecisi ana sayfadaki “+” ile talep gönderebilir ve hazırlığı açık şubelerin yanında takip edebilir.'],
    changes: [
      ['Укажите город, затем предложите дату открытия. Её согласует менеджер.', 'Şehri girip açılış tarihi önerin. Yönetici tarihi onaylayacak.'],
      ['Сразу можно готовить несколько этапов. При выборе места проверьте требования к островку и монтажу.',
        'Birden fazla aşamada hemen çalışabilirsiniz. Yer seçerken stand ve montaj koşullarını kontrol edin.'],
      ['Менеджер получит уведомление. На цветной вкладке виден весь путь. Выберите этап, чтобы открыть его страницу. Кнопка «К этапам» вернёт к плану.',
        'Yönetici bildirim alacak. Renkli sekmede tüm aşamaları görebilirsiniz. Sayfasını açmak için bir aşamaya dokunun. “Aşamalara dön” ile plana dönün.'],
    ],
    images: [
      { url: openingTabs, caption: ['Кнопка «+» рядом с точками', 'Şubelerin yanındaki “+” düğmesi'] },
      { url: openingPlan, caption: ['Путь от заявки до открытия', 'Talepten açılışa tüm aşamalar'] },
    ],
  },
  {
    id: 'approved-daily-goals',
    emoji: '🎯',
    title: ['Цель дня для всей команды', 'Tüm ekip için günlük hedef'],
    description: ['После утверждения плана сотрудники точки сразу видят цель дня и выручку за сегодня.',
      'Hedef onaylandığında şube çalışanları günlük hedefi ve bugünkü ciroyu görebilir.'],
    changes: [
      ['В новогодней шапке осталась только дата. На телефоне видно больше данных о выручке.',
        'Yılbaşı başlığında yalnızca tarih kaldı. Telefonda daha fazla ciro bilgisi görebilirsiniz.'],
      ['На экране «Смена» появится прогноз месяца, когда будет достаточно сданных дней.',
        'Yeterli sayıda gün bildirildiğinde Vardiya ekranında ay tahmini görünür.'],
      ['Франчайзи видит, на сколько прогноз выше или ниже плана. Менеджеру больше не нужно включать показ вручную.',
        'Franchise işletmecisi tahmin ile hedef arasındaki farkı görür. Yöneticinin artık erişimi elle açmasına gerek yok.'],
    ],
    images: [
      { url: approvedStaff, caption: ['Цель дня и выручка', 'Günlük hedef ve ciro'] },
      { url: approvedOwner, caption: ['Прогноз и план месяца', 'Ay tahmini ve hedefi'] },
      { url: approvedManager, caption: ['Настройка плана точки', 'Şube hedefi ayarları'] },
    ],
  },
  {
    id: 'staff-shift-history',
    emoji: '📅',
    title: ['Мои смены на главной', 'Vardiyalarım ana sayfada'],
    description: ['Смены за месяц собраны по датам. Нажмите на строку, чтобы открыть смену.', 'Aylık vardiyalar tarihe göre gruplandı. Açmak için ilgili satıra dokunun.'],
    changes: [
      ['В «Моих сменах» можно выбрать месяц или сразу перейти к нужному дню в списке.',
        'Vardiyalarım bölümünde ay seçebilir veya listede doğrudan istediğiniz güne gidebilirsiniz.'],
      ['Если выручка уже внесена, в полях видны сохранённые суммы. Поправьте нужное поле и нажмите «Сохранить».',
        'Ciro önceden girildiyse kayıtlı tutarlar alanlarda görünür. İlgili alanı düzeltip Kaydet’e dokunun.'],
      ['«Возврат» и «Комментарий» раскрывают поля. Введённые значения сохраняются при сворачивании.',
        'İade ve Not düğmeleri alanları açar. Alanları kapattığınızda girilen değerler kalır.'],
    ],
    images: [
      { url: staffHistory, caption: ['Смены за месяц по датам', 'Tarihe göre gruplandırılmış aylık vardiyalar'] },
      { url: savedShiftRevenue, caption: ['Сохранённая выручка и дополнительные поля', 'Kayıtlı ciro ve ek alanlar'] },
    ],
  },
  {
    id: 'staff-shift-home',
    emoji: '📋',
    title: ['Новый экран «Смена»', 'Yeni Vardiya ekranı'],
    description: ['Кнопка «Внести выручку» остаётся над меню при прокрутке.', 'Sayfayı kaydırırken Ciroyu gir düğmesi menünün üzerinde kalır.'],
    changes: [
      ['Если показ плана включён для вашей точки, на экране видны выручка за сегодня, выполнение цели и сумма до неё.',
        'Şubenizde hedef görünümü açıksa ekranda bugünkü ciroyu, hedefin ne kadarına ulaşıldığını ve kalan tutarı görebilirsiniz.'],
    ],
    images: [
      { url: staffShiftHome, caption: ['Дневная цель и кнопка «Внести выручку»', 'Günlük hedef ve Ciroyu gir düğmesi'] },
    ],
  },
  {
    id: 'daily-goals-monthly-forecast',
    emoji: '🎯',
    title: ['Дневные цели и прогноз месяца', 'Günlük hedefler ve aylık tahmin'],
    description: ['Месячный план выручки теперь разбит по рабочим дням.', 'Aylık ciro hedefi artık çalışma günlerine göre bölünüyor.'],
    changes: [
      ['На главной франчайзи откройте «План по дням», чтобы сверить цели и выручку. Прогноз месяца виден над таблицей.',
        'Franchise işletmecisinin ana sayfasında hedefleri ve ciroyu karşılaştırmak için Günlük hedefler bölümünü açın. Ay tahmini tablonun üstünde yer alır.'],
      ['Менеджер сети задаёт рабочие дни и сохраняет план точки. После этого цель, сегодняшняя выручка и прогноз видны на экране «Смена».',
        'Ağ yöneticisi şube hedefinde çalışma günlerini belirler ve hedefi kaydeder. Ardından hedef, bugünkü ciro ve ay tahmini Vardiya ekranında görünür.'],
    ],
    images: [
      { url: staffGoal, caption: ['Дневная цель и прогноз на экране «Смена»', 'Vardiya ekranında günlük hedef ve ay tahmini'] },
      { url: revenueOutlook, caption: ['Прогноз и план по дням в кабинете франчайзи', 'Franchise panelinde ay tahmini ve günlük hedefler'] },
    ],
  },
  {
    id: 'sheet-and-motion',
    emoji: '🔔',
    title: ['Новый вид уведомлений', 'Bildirimlerin yeni görünümü'],
    description: ['Новые сообщения отмечены синей точкой, подробности открываются снизу.',
      'Yeni bildirimler mavi noktayla işaretlenir, ayrıntılar alttan açılır.'],
    changes: [
      ['Потяните за полоску вверх, чтобы развернуть панель, или вниз, чтобы свернуть или закрыть её.',
        'Paneli genişletmek için tutamacı yukarı, küçültmek veya kapatmak için aşağı sürükleyin.'],
    ],
    images: [
      { url: shiftNotification, caption: ['Полоска и суммы в уведомлении', 'Bildirimdeki tutamaç ve tutarlar'] },
    ],
  },
  {
    id: 'appearance-theme',
    emoji: '🎨',
    title: ['Светлая и тёмная темы', 'Açık ve koyu temalar'],
    description: ['Оформление кабинета можно выбрать в профиле.', 'Panelin görünümünü profilden seçebilirsiniz.'],
    changes: [
      ['Кабинет теперь открывается в светлой теме. Чтобы поменять оформление, откройте «Профиль» и выберите нужный вариант в поле «Тема».',
        'Panel varsayılan olarak açık temayla açılır. Görünümü değiştirmek için Profil bölümündeki Tema alanından istediğiniz seçeneği belirleyin.'],
      ['Тему можно выбрать и на экране входа. Приложение запомнит выбор в этом браузере.',
        'Temayı giriş ekranında da seçebilirsiniz. Uygulama bu tarayıcıdaki seçiminizi hatırlar.'],
    ],
    images: [
      { url: appearanceLight, caption: ['Выбор светлой темы в профиле', 'Profilde açık tema seçimi'] },
      { url: appearanceDark, caption: ['Выбор тёмной темы в профиле', 'Profilde koyu tema seçimi'] },
    ],
  },
  {
    id: 'google-finance-readability',
    emoji: '📊',
    title: ['Финансовая выгрузка в Google Таблицах', 'Google E-Tablolar’da finans raporu'],
    description: ['В сводке и операциях закреплены заголовки и доступен фильтр отчёта.',
      'Özet ve işlem sayfalarında başlıklar sabitlendi ve rapor filtresi eklendi.'],
  },
  {
    id: 'manager-partner-finance',
    emoji: '💼',
    title: ['ОПиУ франчайзи в кабинете менеджера сети', 'Ağ yöneticisi için franchise gelir tablosu'],
    description: ['Менеджер сети может открыть отчёт по месяцу и точке.', 'Ağ yöneticisi aylık ve mağaza bazında rapor açabilir.'],
    changes: [
      ['В карточке франчайзи откройте «Финансы». Выберите месяц, отдельную точку или «Все точки».',
        'Franchise işletmecisinin kartında Finans bölümünü açın. Ayı, bir mağazayı veya Tüm mağazalar seçeneğini belirleyin.'],
      ['В отчёте видны чистая прибыль, расходы и выручка по дням. Начисления и оплаты роялти отображаются по вашим правам доступа.',
        'Raporda net kârı, giderleri ve günlük ciroyu görebilirsiniz. Kazançlar ve royalty ödemeleri erişim izinlerinize göre gösterilir.'],
    ],
    images: [
      { url: managerFinance, caption: ['Вкладка «Финансы» в карточке франчайзи', 'Franchise işletmecisi kartındaki Finans sekmesi'] },
    ],
  },
  {
    id: 'staff-revenue-correction',
    emoji: '✏️',
    title: ['Исправление выручки и уведомления', 'Ciro düzeltmeleri ve bildirimler'],
    description: ['Выручку своей смены можно исправить за любой день.', 'Kendi vardiyanızın cirosunu tarih sınırı olmadan düzeltebilirsiniz.'],
    changes: [
      ['Откройте «Мои смены». Выберите дату и нажмите на строку нужной точки.',
        'Vardiyalarım bölümünü açın. Tarihi seçip ilgili mağazanın satırına dokunun.'],
      ['Франчайзи и управляющий этой точки видят изменения в уведомлениях. Нажмите на колокольчик в шапке и откройте событие, чтобы увидеть исходные и исправленные суммы.',
        'Franchise işletmecisi ve ilgili mağazanın yöneticisi değişiklikleri bildirimlerde görür. Önceki ve düzeltilen tutarları görmek için üstteki zile basıp bildirimi açın.'],
    ],
    images: [
      { url: staffHistory, caption: ['Записи в «Моих сменах»', 'Vardiyalarım bölümündeki kayıtlar'] },
      { url: shiftNotification, caption: ['Уведомление с суммами до и после', 'Önceki ve düzeltilen tutarları gösteren bildirim'] },
    ],
  },
  {
    id: 'finance-dates-all-locations',
    emoji: '📍',
    title: ['Сводка по точкам, ОПиУ и ввод дат', 'Mağaza özeti, gelir tablosu ve tarih girişi'],
    description: ['Общий итог по точкам и подсказка формата даты.', 'Tüm mağazalar için toplam ve tarih biçimi ipucu.'],
    changes: [
      ['Менеджер сети может открыть «Все точки» в карточке франчайзи и увидеть общий итог.',
        'Franchise yöneticisi, işletmeci kartındaki Tüm mağazalar seçeneğiyle toplamı görebilir.'],
      ['Итоговая строка в ОПиУ теперь называется «Чистая прибыль».',
        'Gelir tablosundaki sonuç satırının adı artık Net kâr.'],
      ['В русской версии поля даты подсказывают формат дд.мм.гггг.',
        'Rusça sürümde tarih alanlarında дд.мм.гггг biçimi gösterilir.'],
    ],
    images: [
      { url: allLocations, caption: ['Сводка «Все точки»', 'Tüm mağazalar özeti'] },
      { url: profit, caption: ['Строка «Чистая прибыль» в ОПиУ', 'Gelir tablosundaki Net kâr satırı'] },
    ],
  },
];

export function ReleaseUpdateDetails({ update }: { update: ReleaseUpdate }) {
  const { t } = useLocale();
  return <div className="notification-update-details">
    {update.changes?.length ? <ul>{update.changes.map(change => <li key={change[0]}>{t(...change)}</li>)}</ul> : null}
    {update.images?.length ? <div className="notification-update-images">
      {update.images.map(({ url, caption }) => <figure key={url} className="notification-update-image">
        <img src={url} alt={t(...caption)} />
        <figcaption>{t(...caption)}</figcaption>
      </figure>)}
    </div> : null}
  </div>;
}

export function ReleaseUpdates({ onOpen }: { onOpen: (update: ReleaseUpdate, opener: HTMLButtonElement) => void }) {
  const { t } = useLocale();
  return <section className="notification-section" aria-labelledby="notification-updates-title">
    <div className="notification-section-heading">
      <h2 id="notification-updates-title" tabIndex={-1}>{t('Что нового', 'Yenilikler')}</h2>
    </div>
    <div className="notification-list">
      {updates.map(update => update.changes?.length || update.images?.length ?
        <button key={update.id} type="button" className="notification-card notification-update" data-update-id={update.id}
          aria-haspopup="dialog" onClick={event => onOpen(update, event.currentTarget)}>
          <span className="notification-emoji" aria-hidden="true">{update.emoji}</span>
          <span className="notification-card-copy">
            <strong className="notification-card-title">{t(...update.title)}</strong>
            <span className="notification-card-description">{t(...update.description)}</span>
          </span>
          <ChevronRight className="notification-card-arrow" size={14} aria-hidden />
        </button> :
        <article key={update.id} className="notification-card notification-update" data-update-id={update.id}>
          <span className="notification-emoji" aria-hidden="true">{update.emoji}</span>
          <div className="notification-card-copy">
            <h3 className="notification-card-title">{t(...update.title)}</h3>
            <p className="notification-card-description">{t(...update.description)}</p>
          </div>
        </article>)}
    </div>
  </section>;
}
