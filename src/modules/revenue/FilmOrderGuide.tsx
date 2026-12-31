import { Bell, ChevronDown, ExternalLink, MousePointer2, ShoppingCart, UserRound } from 'lucide-react';
import { Link } from 'react-router';
import { workspaceAccess, workspaceRole } from '../../app/nav';
import { useLocale } from '../../platform/locale';
import { useSession } from '../../platform/session';
import { useOwnPartnerLifecycle } from './partnerLifecycle';

function OrderPicture({header=false}: {header?:boolean}) {
  const { t } = useLocale();
  return <svg viewBox="0 0 168 74" aria-hidden="true" focusable="false">
    <rect x="1" y="1" width="166" height="72" rx="10" fill="var(--surface-2)" stroke="var(--border)" />
    {header ? <>
      <rect x="10" y="14" width="36" height="5" rx="2.5" fill="var(--border-strong)" />
      <rect x="10" y="24" width="23" height="4" rx="2" fill="var(--border)" />
      <rect x="56" y="6" width="32" height="32" rx="9" stroke="var(--primary)" strokeWidth="2" fill="var(--primary-weak)" />
      <ShoppingCart x="63" y="13" size={18} color="var(--link)" />
      <Bell x="102" y="13" size={18} color="var(--text-2)" />
      <UserRound x="136" y="13" size={18} color="var(--text-2)" />
      <path d="M1 44h166" stroke="var(--border)" />
      <rect x="10" y="54" width="43" height="7" rx="3" fill="var(--border)" />
    </> : <>
      <text x="12" y="19" fontSize="12" fontWeight="700" fill="var(--text)">{t('Заказ','Sipariş')}</text>
      <rect x="12" y="26" width="107" height="4" rx="2" fill="var(--border)" />
      <rect x="12" y="37" width="137" height="26" rx="7" fill="var(--primary)" />
      <text x="21" y="54" fontSize="11" fontWeight="600" fill="var(--primary-text)">{t('Открыть заказ','Sipariş ekranını aç')}</text>
      <ExternalLink x="129" y="44" size={11} color="var(--primary-text)" />
    </>}
    <MousePointer2 x={header ? 71 : 119} y={header ? 21 : 47} size={26} fill="var(--text)" color="var(--surface)" />
  </svg>;
}

export function FilmOrderGuide({description}:{description:string}) {
  const session = useSession();
  const { readOnly } = useOwnPartnerLifecycle();
  const { t } = useLocale();
  if (readOnly || !workspaceAccess(workspaceRole(session),session.can).order) {
    return <>{description && <p>{description}</p>}<p>{t('Если заказ недоступен, обратитесь к менеджеру по франшизе.','Sipariş veremiyorsanız franchise yöneticinize başvurun.')}</p></>;
  }
  return <section className="film-guide">
    <Link className="btn btn-primary btn-block" to="/order"><ShoppingCart size={18} aria-hidden />
      {t('Перейти к заказу','Siparişe git')}
    </Link>
    {description && <p>{description}</p>}
    <details className="kit-help">
      <summary>{t('Как заказать','Nasıl sipariş verilir')}<ChevronDown size={18} aria-hidden /></summary>
      <ol>
        <li><OrderPicture header /><span>{t('1. Нажмите на корзину рядом с колокольчиком.','1. Zilin yanındaki sepete dokunun.')}</span></li>
        <li><OrderPicture /><span>{t('2. Нажмите «Открыть заказ».','2. «Sipariş ekranını aç» seçeneğine dokunun.')}</span></li>
      </ol>
      <p>{t('При первом входе подтвердите переход. В МойСклад выберите плёнки и оформите заказ.','İlk girişte geçişi onaylayın. MoySklad’da filmleri seçip siparişinizi tamamlayın.')}</p>
      <p>{t('Если кнопки нет, попросите менеджера подключить ваш магазин.','Düğme yoksa yöneticinizden mağazanızı bağlamasını isteyin.')}</p>
    </details>
  </section>;
}
