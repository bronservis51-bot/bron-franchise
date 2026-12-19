// Главная франчайзи: выручка за сегодня, план и пропущенные дни.
import { useEffect, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Check, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { formatDate, monthLabel, monthStart, shiftMonth } from '../../platform/dates';
import { useLocale } from '../../platform/locale';
import { formatMoneyShort } from '../../platform/money';
import { useSession } from '../../platform/session';
import { Alert, Button, DataState, EmptyState, ErrorState, PageHeader, Skeleton } from '../../ui';
import { MissingRevenue } from '../../ui/MissingRevenue';
import { MonthNav, PlanCard } from './components';
import { PointsSummary } from './PointsSummary';
import { LaunchChecklist, LaunchNotScheduled, usePartnerLaunch } from './LaunchChecklist';
import { canEditRevenueDay, revenueMonth, revenueOverview, royaltyHome, type DayRow, type LocationMonth, type MonthDetail } from './api';
import { FRANCHISEE_CARD_AMBIGUITY, franchiseePartnerCards, isPartnerReadOnly, usePartnerLifecycle } from './partnerLifecycle';
import { RevenueDialog } from './RevenueDialog';
import { RoyaltyHomeAction } from './RoyaltyHomeAction';
import './franchisee-home.css';

const LOC_KEY = 'bron.location';
const ALL = 'all';
const monthOf = (day: string) => `${day.slice(0, 7)}-01`;

function financeDays(month: string, location?: string, day?: string) {
  const params = new URLSearchParams({ section: 'days', month });
  if (location) params.set('location', location);
  if (day) params.set('day', day);
  return `/finance?${params}`;
}

function RevenueReminders({ points, month, showLocation, royaltyMonth }: {
  points: LocationMonth[];
  month: string;
  showLocation: boolean;
  royaltyMonth?: string;
}) {
  const { t, locale } = useLocale();
  const pointPeriods = points.map(point => {
    const currentMonth = monthOf(point.today);
    return { point, periods: [currentMonth, shiftMonth(currentMonth, -1)].filter(period => period !== royaltyMonth) };
  });
  const otherMonths = [...new Set(pointPeriods.flatMap(({ periods }) => periods))].filter(period => period !== month);
  const otherReports = useQueries({ queries: otherMonths.map(period => ({
    queryKey: ['revenue', 'overview', period], queryFn: () => revenueOverview(period),
  })) });
  const rowsByMonth = new Map(otherMonths.map((period, index) => {
    const report = otherReports[index];
    return [period, report.isError ? undefined : report.data?.rows];
  }));
  const failedReports = otherReports.filter(report => report.isError);

  const reminders = pointPeriods.map(({ point, periods }) => {
    let count = 0;
    const dates = periods.flatMap(period => {
      const report = period === month ? point : rowsByMonth.get(period)?.find(row => row.location_id === point.location_id);
      const missing = (report?.missing_days ?? []).filter(day => monthOf(day) === period);
      count += missing.length;
      const links = missing.slice(-5).reverse().map(day => ({
        label: formatDate(day, locale).slice(0, 5), to: financeDays(period, point.location_id, day),
      }));
      if (missing.length > 5) {
        const rest = missing.length - 5;
        const name = monthLabel(period, false, locale);
        links.push({ label: t(`Ещё ${rest} за ${name}`, `${name} için ${rest} gün daha`), to: financeDays(period, point.location_id) });
      }
      return links;
    });
    return { id: point.location_id, name: showLocation ? point.location_name : undefined, count, dates };
  });

  return <>
    <MissingRevenue points={reminders} />
    {failedReports.length > 0 && <Alert tone="warning" title={t('Не удалось обновить пропуски выручки', 'Eksik ciro günleri güncellenemedi')}
      action={<Button size="sm" onClick={() => failedReports.forEach(report => void report.refetch())}>{t('Повторить', 'Tekrar dene')}</Button>} />}
  </>;
}

export function FranchiseeHome() {
  const { me, can } = useSession();
  const { t, locale } = useLocale();
  const ownedPartners = franchiseePartnerCards(me);
  const partner = ownedPartners.length === 1 ? ownedPartners[0] : undefined;
  const launch = usePartnerLaunch(partner);
  const lifecycle = usePartnerLifecycle(partner);
  const status = lifecycle.data?.status;
  const partnerPaused = isPartnerReadOnly(status);
  const canReadRevenue = can('revenue.read');
  const readOnly = partnerPaused || !can('revenue.enter');
  const royalty = useQuery({
    queryKey: ['royalty', 'home', me?.user.id, partner],
    enabled: Boolean(partner && status === 'active' && canReadRevenue), queryFn: royaltyHome,
    refetchInterval: 60_000, refetchOnWindowFocus: 'always',
  });
  const royaltyTask = status === 'active' && partner && !royalty.isError && !royalty.isPaused ? royalty.data : null;
  const [historyCycle, setHistoryCycle] = useState<number | null>(null);
  const launchCycle = launch.data?.cycle ?? 0;
  const inLaunchHistory = launchCycle > 0 && historyCycle === launchCycle;
  const [{ month, followCurrent }, setPeriod] = useState(() => ({ month: monthStart(), followCurrent: true }));
  const [loc, setLoc] = useState<string | null>(() => { try { return localStorage.getItem(LOC_KEY); } catch { return null; } });
  const [edit, setEdit] = useState<{ day: string; row?: DayRow; dayOff?: boolean } | null>(null);
  const overview = useQuery({ queryKey: ['revenue', 'overview', month], enabled: canReadRevenue, queryFn: () => revenueOverview(month) });
  const points = (canReadRevenue ? overview.data?.rows : undefined) ?? [];
  const all = points.length > 1 && (loc === ALL || loc === null);
  const current = all ? undefined : points.find((p) => p.location_id === loc) ?? points[0];
  useEffect(() => { if (!all && current && current.location_id !== loc) setLoc(current.location_id); }, [all, current, loc]);
  const detail = useQuery({ queryKey: ['revenue', 'month', current?.location_id, month], enabled: Boolean(current), queryFn: () => revenueMonth(current!.location_id, month) });
  const [enter, setEnter] = useState<{ point: LocationMonth; detail: MonthDetail; day: string; row?: DayRow } | null>(null);
  const pick = (id: string) => { setLoc(id); try { localStorage.setItem(LOC_KEY, id); } catch { /* удобство */ } };
  const m = detail.data;
  const todayRow = m?.days.find((d) => d.day === m.today);
  const todayOff = m?.days_off?.includes(m.today);
  const latestDay = current?.today ?? points.reduce((latest, point) => point.today > latest ? point.today : latest, '');
  const currentMonth = latestDay ? monthOf(latestDay) : monthStart();
  const headerDay = current?.today ?? (points.every(point => point.today === latestDay) ? latestDay : '');
  const noActivePoints = overview.isSuccess && !points.some(point => point.status === 'active');
  useEffect(() => {
    if (!edit && !enter && currentMonth !== month && (followCurrent || month > currentMonth)) {
      setPeriod({ month: currentMonth, followCurrent: true });
    }
  }, [currentMonth, month, followCurrent, edit, enter]);

  // A launch refresh must not unmount a revenue form with unsaved input.
  if (!edit && !enter) {
    if (partner && !partnerPaused && launch.data && !launch.isError && !inLaunchHistory) {
      return <LaunchChecklist partner={partner} launch={launch.data}
        onHistory={launchCycle > 0 ? () => setHistoryCycle(launchCycle) : undefined} />;
    }
    if (partner && status === 'active' && launch.isSuccess && !launch.data && overview.isSuccess &&
      points.every(point => point.status === 'active' && point.opened_on && point.opened_on > point.today)) {
      return <LaunchNotScheduled />;
    }
    if (launch.isLoading) return <div className="home"><Skeleton lines={4} /></div>;
    if (launch.isError && overview.isSuccess && !points.length) return <div className="home">
      <PageHeader title={t('Главная', 'Ana sayfa')} /><ErrorState error={launch.error} onRetry={() => void launch.refetch()} />
    </div>;
  }

  if (!canReadRevenue) return <div className="home">
    <PageHeader title={t('Главная', 'Ana sayfa')} />
    <EmptyState title={t('Нет доступа к выручке', 'Gelir verilerine erişim yok')} />
    {inLaunchHistory && <Button onClick={() => { setHistoryCycle(null); setEdit(null); setEnter(null); }}>{t('К подготовке открытия', 'Açılış hazırlığına dön')}</Button>}
  </div>;

  return (
    <div className="home">
      <header className="home-head">
        {headerDay && <time className="home-date" dateTime={headerDay}>{new Date(`${headerDay}T12:00:00Z`).toLocaleDateString(locale,
          { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}</time>}
        <h1>{t('Выручка', 'Satış geliri')}</h1>
        {points.length === 1 && <p className="faint">{points[0].location_name}</p>}
      </header>

      {partnerPaused && <Alert tone="warning" title={status === 'terminated'
        ? t('Сотрудничество завершено', 'İş birliği sona erdi')
        : t('Работа франчайзи приостановлена', 'Bayinin faaliyetleri askıya alındı')} />}
      {ownedPartners.length > 1 && <Alert title={t('Уточните доступ к карточке франчайзи', 'Bayi erişimini kontrol edin')}>
        {t(FRANCHISEE_CARD_AMBIGUITY, 'Birden fazla bayi atanmış. Franchise yöneticinize başvurun.')}
      </Alert>}
      {!partnerPaused && readOnly && <Alert title={t('Только просмотр', 'Salt okunur')} />}
      {!partnerPaused && inLaunchHistory && <Button size="sm" onClick={() => setHistoryCycle(null)}>{t('К подготовке открытия', 'Açılış hazırlığına dön')}</Button>}
      {!partnerPaused && noActivePoints && !inLaunchHistory && <Alert title={t('Нет действующих точек', 'Aktif şube yok')} />}
      {royaltyTask && <RoyaltyHomeAction task={royaltyTask}
        missingTo={!readOnly && royaltyTask.state === 'missing'
          ? financeDays(royaltyTask.month, royaltyTask.location_id, royaltyTask.day) : undefined} />}
      <MonthNav month={month} onChange={(next) => setPeriod({ month: next, followCurrent: next === currentMonth })} max={currentMonth} />
      <DataState query={overview} skeleton={4} empty={(o) => (o.rows.length ? null : <EmptyState title={t('В этом месяце записей нет', 'Bu ay kayıt yok')} />)}>
        {() => (
          <div className="home-body">
            {points.length > 1 && (
              <div className="chips point-chips" role="group" aria-label={t('Точка', 'Şube')}>
                <button type="button" className="chip" aria-pressed={all} onClick={() => pick(ALL)}>{t('Все точки', 'Tüm şubeler')}</button>
                {points.map((p) => (
                  <button key={p.location_id} type="button" className="chip" aria-pressed={!all && p.location_id === current?.location_id} onClick={() => pick(p.location_id)}>
                    {p.location_name}
                  </button>
                ))}
              </div>
            )}
            {all ? <PointsSummary points={points} month={month} onPick={pick}
              onEnter={readOnly ? undefined : (point, detail, day, row) => setEnter({ point, detail, day, row })} /> : (
            <DataState query={detail} skeleton={3}>
              {(d) => (
                <>
                  <PlanCard m={d} />
                  {!readOnly && current?.status === 'active' && canEditRevenueDay(d, d.today) && monthOf(d.today) === month && (
                    todayRow
                      ? <button type="button" className="today-entered" onClick={() => setEdit({ day: d.today, row: todayRow })}>
                          <span className="ok-icon"><Check size={18} aria-hidden /></span>
                          <span>{t('Сегодня внесено', 'Bugün kaydedildi')} <strong>{formatMoneyShort(todayRow.total_minor, d.currency, locale)}</strong></span>
                          <span className="faint">{t('Изменить', 'Düzenle')}</span>
                        </button>
                      : todayOff ? <Button block className="btn-lg" onClick={() => setEdit({ day: d.today, dayOff: true })}>{t('Сегодня выходной', 'Bugün kapalı')}</Button>
                      : <Button variant="primary" block className="btn-lg" data-tour-target="revenue-entry" onClick={() => setEdit({ day: d.today })}><Plus size={20} aria-hidden />{t('Внести выручку за сегодня', 'Bugünün gelirini gir')}</Button>
                  )}
                </>
              )}
            </DataState>
            )}
            {!readOnly && <RevenueReminders points={current ? [current] : points} month={month} showLocation={all}
              royaltyMonth={royaltyTask?.state === 'missing' ? royaltyTask.month : undefined} />}
            <Link className="home-finance-link" to={financeDays(month, current?.location_id)}>
              {t('Выручка по дням', 'Günlük satış geliri')}<ArrowUpRight size={16} aria-hidden />
            </Link>
          </div>
        )}
      </DataState>
      {enter && <RevenueDialog location={enter.point.location_id} locationName={enter.point.location_name} currency={enter.point.currency}
        day={enter.day} existing={enter.row} calendar={enter.detail} dayOff={enter.detail.days_off?.includes(enter.day)}
        readOnly={readOnly || !canEditRevenueDay(enter.detail, enter.day)}
        canMarkOff={enter.point.status === 'active' && (!enter.detail.opened_on || enter.day >= enter.detail.opened_on)} onClose={() => setEnter(null)} />}
      {edit && current && <RevenueDialog location={current.location_id} locationName={current.location_name} currency={current.currency}
        day={edit.day} existing={edit.row} calendar={m} dayOff={edit.dayOff}
        readOnly={readOnly || !m || !canEditRevenueDay(m, edit.day)}
        canMarkOff={current.status === 'active' && (!m?.opened_on || edit.day >= m.opened_on)} onClose={() => setEdit(null)} />}
    </div>
  );
}
