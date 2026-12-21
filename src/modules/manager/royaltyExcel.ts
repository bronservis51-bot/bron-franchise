// Выгрузка сводной таблицы роялти в Excel (.xlsx) прямо в браузере: лист «Сводка» и лист «Долги по месяцам».
import { rublesFirst, minorToDecimal, toBigInt, type MinorInput } from '../../platform/money';
import { formatDate, monthLabel } from '../../platform/dates';
import type { RoyaltySummary } from './api';

const money = (minor: MinorInput, currency: string) => ({ value: Number(minorToDecimal(minor, currency)), type: Number, format: '#,##0.00' });
const head = (value: string) => ({ value, fontWeight: 'bold' as const, backgroundColor: '#E9E9EC', wrap: true });

export function royaltyRubleTotal(summary: RoyaltySummary) {
  return summary.rows.some(row => Number(row.debt_minor) !== 0 && row.fx_rub == null) ? null : summary.debt_rub_minor;
}

export async function downloadRoyaltyExcel(s: RoyaltySummary) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const balanceLabel = s.month && s.month >= s.current_month ? 'Предварительный остаток' : 'Долг';
  const rubleTotal = royaltyRubleTotal(s);
  const separate = s.rows.some(row => row.past_debt_minor !== undefined || row.correction_minor !== undefined);
  const correction = (row: RoyaltySummary['rows'][number]) =>
    row.correction_minor === undefined ? toBigInt(row.manual_minor) - toBigInt(row.past_debt_minor) : toBigInt(row.correction_minor);
  const period = s.month ? `за ${monthLabel(s.month)}` : `закрытые месяцы на ${formatDate(new Date().toISOString())}`;
  const header = ['Франчайзи', 'Страна', 'Валюта', 'Ставка, %', 'Выручка', 'Начислено', 'Корректировки',
    ...(separate ? ['Прошлый долг'] : []), 'Оплачено', balanceLabel,
    ...(s.month ? [] : ['Текущий месяц: начисляется', 'Месяцев с долгом']), 'Последняя оплата'].map(head);
  const rows = s.rows.map((r) => [
    r.partner_name, r.country, r.currency, { value: r.rate_bp / 100, type: Number, format: '0.0#' },
    money(r.revenue_minor, r.currency), money(r.accrued_minor, r.currency), money(correction(r), r.currency),
    ...(separate ? [money(r.past_debt_minor, r.currency)] : []),
    money(r.paid_minor, r.currency), { ...money(r.debt_minor, r.currency), fontWeight: r.debt_minor > 0 ? ('bold' as const) : undefined },
    ...(s.month ? [] : [money(r.current_accrual_minor, r.currency), { value: r.debt_months.length, type: Number }]),
    r.last_payment_on ? formatDate(r.last_payment_on) : '—',
  ]);
  const blank = (n: number) => Array.from({ length: n }, () => null);
  const totals = rublesFirst(s.totals, row => row.currency).map((t) => {
    const byCurrency = s.rows.filter(row => row.currency === t.currency);
    const sum = (amount: (row: RoyaltySummary['rows'][number]) => MinorInput) =>
      money(byCurrency.reduce((total, row) => total + toBigInt(amount(row)), 0n), t.currency);
    return [
      { value: `Итого, ${t.currency}`, fontWeight: 'bold' as const }, null, t.currency, null, null,
      ...(separate ? [sum(row => row.accrued_minor), sum(correction), sum(row => row.past_debt_minor)] : [money(t.accrued_minor, t.currency), null]),
      money(t.paid_minor, t.currency), { ...money(t.debt_minor, t.currency), fontWeight: 'bold' as const },
      ...blank(s.month ? 1 : 3),
    ];
  });
  const summary = [
    [{ value: `Роялти франчайзи — ${period}`, fontWeight: 'bold' as const, fontSize: 14 }],
    [],
    header,
    ...rows,
    [],
    ...totals,
    ...(rubleTotal !== null ? [[{ value: `${balanceLabel} в рублях по курсу`, fontWeight: 'bold' as const }, ...blank(separate ? 8 : 7), money(rubleTotal, 'RUB')]] : []),
  ];
  const byMonth = [
    ['Франчайзи', 'Валюта', 'Месяц', 'Долг'].map(head),
    ...s.rows.flatMap((r) => [
      ...r.debt_months.filter(d => !s.month || d.month === s.month)
        .map(d => [r.partner_name, r.currency, monthLabel(d.month), money(d.debt_minor, r.currency)]),
      ...(!s.month && Number(r.undated_debt_minor) > 0
        ? [[r.partner_name, r.currency, 'Без периода', money(r.undated_debt_minor, r.currency)]] : []),
    ]),
  ];
  const width = [28, 9, 8, 9, 14, 14, 14, ...(separate ? [14] : []), 14, 14, 16, 12, 14].map((w) => ({ width: w }));
  await writeXlsxFile([
    { data: summary, sheet: 'Сводка', columns: width, stickyRowsCount: 3 },
    { data: byMonth, sheet: 'Долги по месяцам', columns: [{ width: 28 }, { width: 9 }, { width: 16 }, { width: 14 }], stickyRowsCount: 1 },
  ]).toFile(`royalty-${s.month ? s.month.slice(0, 7) : 'dolg'}-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
