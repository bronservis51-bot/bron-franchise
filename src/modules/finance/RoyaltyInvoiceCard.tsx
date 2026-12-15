import { ArrowUpRight, ReceiptText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatDate, formatDateTime, monthLabel } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import type { MinorInput } from '../../platform/money';
import { Badge, Card, Money, type Tone } from '../../ui';

export interface RoyaltyInvoice {
  month: string;
  amount_minor: MinorInput;
  status: 'pending' | 'paid' | 'canceled' | 'expired' | 'review';
  payment_url: string | null;
  expires_at: string;
  paid_at: string | null;
}

const statuses = {
  pending: { ru: 'К оплате', tr: 'Ödenecek', tone: 'info' },
  paid: { ru: 'Оплачен', tr: 'Ödendi', tone: 'success' },
  canceled: { ru: 'Отменён', tr: 'İptal edildi', tone: 'neutral' },
  expired: { ru: 'Срок истёк', tr: 'Süresi doldu', tone: 'warning' },
  review: { ru: 'На сверке', tr: 'İnceleniyor', tone: 'warning' },
} as const satisfies Record<RoyaltyInvoice['status'], { ru: string; tr: string; tone: Tone }>;

function safePaymentLink(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        /^(?:[a-z0-9-]+\.)*(?:yookassa|yoomoney)\.ru$/.test(url.hostname)) return url.href;
  } catch { /* Older or invalid links cannot be opened. */ }
  return null;
}

export function RoyaltyInvoiceCard({ invoice, allowPayment }: { invoice: RoyaltyInvoice; allowPayment: boolean }) {
  const { t, locale } = useLocale();
  const [now, setNow] = useState(Date.now);
  const expiry = Date.parse(invoice.expires_at);
  useEffect(() => {
    if (invoice.status !== 'pending') return;
    const remaining = expiry - Date.now();
    if (!(remaining > 0)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [expiry, invoice.status, now]);

  const state = invoice.status === 'pending' && !(expiry > Math.max(now, Date.now())) ? 'expired' : invoice.status;
  const label = statuses[state];
  const link = state === 'pending' && allowPayment ? safePaymentLink(invoice.payment_url) : null;
  return <Card className="royalty-invoice" title={t('Счёт по роялти', 'Royalty faturası')} icon={<ReceiptText size={17} />}
    actions={<Badge tone={label.tone}>{t(label.ru, label.tr)}</Badge>}>
    <div className="royalty-invoice-details">
      <div className="royalty-invoice-period">
        <span>{monthLabel(invoice.month, true, locale)}</span>
        {state === 'pending' && <small>{t('Оплатить до', 'Son ödeme')} {formatDateTime(invoice.expires_at, locale, 'Europe/Moscow')} {t('МСК', 'MSK')}</small>}
        {state === 'paid' && invoice.paid_at && <small>{formatDate(invoice.paid_at, locale, 'Europe/Moscow')}</small>}
      </div>
      <strong className="royalty-invoice-amount"><Money minor={invoice.amount_minor} currency="RUB" /></strong>
    </div>
    {link && <a className="btn btn-primary royalty-invoice-pay" href={link} target="_blank" rel="noopener noreferrer">
      {t('Оплатить в ЮKassa', 'ЮKassa ile öde')} <ArrowUpRight size={17} aria-hidden />
    </a>}
  </Card>;
}
