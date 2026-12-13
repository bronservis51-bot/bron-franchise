import { ChevronRight } from 'lucide-react';
import { useLocale } from '../../platform/locale';
import staffCorrection from './assets/staff-revenue-correction.webp';
import shiftNotification from './assets/shift-notification.webp';
import allLocations from './assets/all-locations.webp';
import profit from './assets/net-profit.webp';
import managerFinance from './assets/manager-partner-finance.webp';
import appearanceLight from './assets/appearance-light.webp';
import appearanceDark from './assets/appearance-dark.webp';
import staffShiftConfirmation from './assets/staff-shift-confirmation.webp';

type Text = readonly [russian: string, turkish: string];
export type NotificationTone = 'blue' | 'mint' | 'violet' | 'amber';

export interface ReleaseUpdate {
  id: string;
  emoji: string;
  tone: NotificationTone;
  title: Text;
  description: Text;
  changes?: Text[];
  images?: { url: string; caption: Text }[];
}

const updates: ReleaseUpdate[] = [
  {
    id: 'sheet-and-motion',
    emoji: '✨',
    tone: 'violet',
    title: ['Жесты и короткие анимации', 'Hareketler ve kısa animasyonlar'],
    description: ['В уведомлениях появились жесты, а в сменах и ОПиУ — короткие переходы.',
      'Bildirim paneline sürükleme, vardiya kapanışına ve ay geçişine kısa animasyonlar eklendi.'],
    changes: [
      ['Потяните за полоску вверх, чтобы развернуть панель, или вниз, чтобы свернуть или закрыть её.',
        'Paneli genişletmek için tutamacı yukarı, küçültmek veya kapatmak için aşağı sürükleyin.'],
      ['Когда сервер подтвердит закрытие смены, появится галочка и выделится начисление.',
        'Sunucu vardiyanın kapanışını onayladığında bir onay işareti görünür ve kazanç vurgulanır.'],
      ['В ОПиУ суммы плавно появляются после загрузки отчёта за выбранный месяц.',
        'Gelir tablosundaki tutarlar seçilen ayın raporu yüklendikten sonra yumuşak bir geçişle görünür.'],
    ],
    images: [
      { url: shiftNotification, caption: ['Полоска и суммы в уведомлении', 'Bildirimdeki tutamaç ve tutarlar'] },
      { url: staffShiftConfirmation, caption: ['Подтверждённое закрытие смены', 'Onaylanan vardiya kapanışı'] },
    ],
  },
  {
    id: 'appearance-theme',
    emoji: '🎨',
    tone: 'violet',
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
    tone: 'mint',
    title: ['Финансовая выгрузка в Google Таблицах', 'Google E-Tablolar’da finans raporu'],
    description: ['В сводке и операциях закреплены заголовки и доступен фильтр отчёта.',
      'Özet ve işlem sayfalarında başlıklar sabitlendi ve rapor filtresi eklendi.'],
  },
  {
    id: 'manager-partner-finance',
    emoji: '💼',
    tone: 'blue',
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
    tone: 'amber',
    title: ['Исправление выручки и уведомления', 'Ciro düzeltmeleri ve bildirimler'],
    description: ['Выручку своей смены можно исправить в первые пять минут.', 'Kendi vardiyanızın cirosunu ilk beş dakika içinde düzeltebilirsiniz.'],
    changes: [
      ['Откройте «Смены и начисления», найдите свою смену и нажмите «Исправить выручку».',
        'Vardiya ve kazanç bölümünde vardiyanızı bulun ve Ciroyu düzelt seçeneğini kullanın.'],
      ['Доступно в первые пять минут после сдачи. Позже поможет франчайзи или менеджер по франшизе.',
        'İlk kayıttan sonraki beş dakika içinde kullanılabilir. Daha sonra franchise işletmeciniz veya yöneticiniz yardımcı olabilir.'],
      ['Франчайзи и управляющий этой точки видят изменения в уведомлениях. Нажмите на колокольчик в шапке и откройте событие, чтобы увидеть исходные и исправленные суммы.',
        'Franchise işletmecisi ve ilgili mağazanın yöneticisi değişiklikleri bildirimlerde görür. Önceki ve düzeltilen tutarları görmek için üstteki zile basıp bildirimi açın.'],
    ],
    images: [
      { url: staffCorrection, caption: ['Действие в истории смен сотрудника', 'Çalışanın vardiya geçmişindeki işlem'] },
      { url: shiftNotification, caption: ['Уведомление с суммами до и после', 'Önceki ve düzeltilen tutarları gösteren bildirim'] },
    ],
  },
  {
    id: 'finance-dates-all-locations',
    emoji: '📍',
    tone: 'blue',
    title: ['Сводка по точкам, ОПиУ и ввод дат', 'Mağaza özeti, gelir tablosu ve tarih girişi'],
    description: ['Общий итог по точкам и подсказка формата даты.', 'Tüm mağazalar için toplam ve tarih biçimi ipucu.'],
    changes: [
      ['Менеджер сети может открыть «Все точки» в карточке франчайзи и увидеть общий итог.',
        'Franchise yöneticisi, işletmeci kartındaki Tüm mağazalar seçeneğiyle toplamı görebilir.'],
      ['В ОПиУ строка «Чистая прибыль» показывает результат по внесённым данным.',
        'Gelir tablosundaki Net kâr satırı girilen verilere göre sonucu gösterir.'],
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
          <span className="notification-emoji" data-tone={update.tone} aria-hidden="true">{update.emoji}</span>
          <span className="notification-card-copy">
            <strong className="notification-card-title">{t(...update.title)}</strong>
            <span className="notification-card-description">{t(...update.description)}</span>
          </span>
          <ChevronRight className="notification-card-arrow" size={18} aria-hidden />
        </button> :
        <article key={update.id} className="notification-card notification-update" data-update-id={update.id}>
          <span className="notification-emoji" data-tone={update.tone} aria-hidden="true">{update.emoji}</span>
          <div className="notification-card-copy">
            <h3 className="notification-card-title">{t(...update.title)}</h3>
            <p className="notification-card-description">{t(...update.description)}</p>
          </div>
        </article>)}
    </div>
  </section>;
}
