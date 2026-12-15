import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, ClipboardList, ReceiptText } from 'lucide-react';
import { Link } from 'react-router';
import { monthLabel, plural } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { formatMoney } from '../../platform/money';
import { Card } from '../../ui';
import type { RoyaltyHomeTask } from './api';

function paymentLink(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        /^(?:[a-z0-9-]+\.)*(?:yookassa|yoomoney)\.ru$/.test(url.hostname)) return url.href;
  } catch { /* An incomplete link cannot be used for payment. */ }
  return null;
}

export function RoyaltyHomeAction({ task, missingTo }: { task: RoyaltyHomeTask; missingTo?: string }) {
  const { t, locale } = useLocale();
  const [now, setNow] = useState(Date.now);
  const expiry = task.state === 'pay' ? Date.parse(task.expires_at) : null;
  useEffect(() => {
    if (expiry === null) return;
    const remaining = expiry - Date.now();
    if (!(remaining > 0)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [expiry, now]);

  const period = monthLabel(task.month, true, locale);
  if (task.state === 'missing') {
    const count = task.missing_days;
    return <Card className="royalty-home-action royalty-home-missing" title={t('Срочно заполните выручку', 'Ciroyu şimdi girin')}
      icon={<ClipboardList size={17} />} iconTone="danger">
      <div className="royalty-home-details">
        <span className="royalty-home-period">{period}</span>
        <strong>{t(`${count} ${plural(count, 'день', 'дня', 'дней')} без отчёта`, `${count} eksik gün`)}</strong>
      </div>
      {missingTo && <Link className="btn royalty-home-button" to={missingTo}>
        <span>{t('Заполнить выручку', 'Ciroyu gir')}</span> <ArrowRight size={18} aria-hidden />
      </Link>}
    </Card>;
  }

  const href = task.state === 'pay' && expiry !== null && expiry > Math.max(now, Date.now()) ? paymentLink(task.payment_url) : null;
  const title = href ? t('Оплатите роялти', 'Royalty ödemesi') : task.state === 'preparing'
    ? t('Счёт по роялти готовится', 'Royalty faturası hazırlanıyor') : t('Роялти на сверке', 'Royalty inceleniyor');
  const amount = formatMoney(task.amount_minor, 'RUB', locale).replace(/[\u00a0\u202f]/g, ' ');
  return <Card className={href ? 'royalty-home-action royalty-home-payment' : 'royalty-home-action'} title={title}
    icon={<ReceiptText size={17} />}>
    <div className="royalty-home-details">
      <span className="royalty-home-period">{period}</span>
      <strong className="num royalty-home-amount">{amount}</strong>
    </div>
    {href && <a className="btn royalty-home-button" href={href} target="_blank" rel="noopener noreferrer">
      <span>{t('Оплатить в ЮKassa', 'ЮKassa ile öde')}</span> <ArrowUpRight size={18} aria-hidden />
    </a>}
  </Card>;
}
