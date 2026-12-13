import { useLocale } from '../../platform/locale';
import staffCorrection from './assets/staff-revenue-correction.webp';
import shiftNotification from './assets/shift-notification.webp';
import allLocations from './assets/all-locations.webp';
import profit from './assets/net-profit.webp';
import managerFinance from './assets/manager-partner-finance.webp';
import appearanceLight from './assets/appearance-light.webp';
import appearanceDark from './assets/appearance-dark.webp';

type Text = readonly [russian: string, turkish: string];

interface ReleaseUpdate {
  id: string;
  title: Text;
  changes: Text[];
  images: { url: string; caption: Text }[];
}

const updates: ReleaseUpdate[] = [
  {
    id: 'appearance-theme',
    title: ['Светлая и тёмная темы', 'Açık ve koyu temalar'],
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
    id: 'manager-partner-finance',
    title: ['ОПиУ франчайзи в кабинете менеджера сети', 'Ağ yöneticisi için franchise gelir tablosu'],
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
    title: ['Исправление выручки и уведомления', 'Ciro düzeltmeleri ve bildirimler'],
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
    title: ['Сводка по точкам, ОПиУ и ввод дат', 'Mağaza özeti, gelir tablosu ve tarih girişi'],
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

export function ReleaseUpdates() {
  const { t } = useLocale();
  return <section className="notification-section" aria-labelledby="notification-updates-title">
    <div className="notification-section-heading">
      <h2 id="notification-updates-title">{t('Что нового', 'Yenilikler')}</h2>
    </div>
    <div className="notification-list">
      {updates.map(update => <article key={update.id} className="card notification-update">
        <h3>{t(...update.title)}</h3>
        <ul>{update.changes.map(change => <li key={change[0]}>{t(...change)}</li>)}</ul>
        <div className="notification-update-images">
          {update.images.map(({ url, caption }) => <a key={url} href={url} target="_blank" rel="noopener" className="notification-update-image"
            aria-label={t(`Открыть иллюстрацию «${caption[0]}»`, `Görseli aç: ${caption[1]}`)}>
            <img src={url} alt={t(...caption)} loading="lazy" />
          </a>)}
        </div>
      </article>)}
    </div>
  </section>;
}
