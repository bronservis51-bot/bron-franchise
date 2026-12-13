import { describe, expect, it } from 'vitest';
// @ts-expect-error operational JavaScript module
import { buildGoogleReports, checkReportPermissions, reportSheetRequests } from '../../scripts/google-finance-lib.mjs';

const internalId = 'internal_test_workbook_00000000';
const partnerId = 'partner_test_workbook_00000000';
const alpha = '5635029a-b443-4c5a-8b43-80127fed6e41';
const other = 'c91d188c-a62b-4034-96c4-7bf4eb7f88f2';
const permissions = [{ id: 'owner-1', role: 'owner' }, { id: 'service-1', role: 'writer' }];
const books = [{ spreadsheetId: internalId, permissions }, { spreadsheetId: partnerId, partnerId: alpha, permissions }];
const asOf = '2026-11-20T12:00:00.000Z';
const record = {
  partner_id: alpha, partner: 'Точка — партнёр', point_id: null, point: null, month: '2026-11-01', day: null,
  currency: 'RUB', minor_unit: 2, kind: 'revenue', key: 'one', category: null, amount: '15000', cash: '5000', card: '10000',
};

describe('automatic Google financial reports', () => {
  it('keeps partner routing and currencies separate, and excludes payments from operating income', () => {
    const reports = buildGoogleReports(books, [
      record,
      { ...record, key: 'two', kind: 'royalty', amount: '1050', cash: null, card: null },
      { ...record, key: 'three', kind: 'royalty_payment', amount: '1000', cash: null, card: null },
      { ...record, key: 'four', partner_id: other, partner: 'Другой партнёр', currency: 'KZT', amount: '16000' },
    ], asOf);
    expect(reports[0].sheets[0].rows[3]).toEqual(['2026-11', 'Точка — партнёр', 'RUB', null, 150, null, null, 10.5, null, 10, 139.5, null, null, null]);
    expect(reports[0].sheets[0].rows[4][2]).toBe('KZT');
    expect(reports[1].sheets[1].rows).toHaveLength(4);
    expect(JSON.stringify(reports[1])).not.toContain('Другой партнёр');
  });

  it('exports retail returns as operations and subtracts them once from the balance', () => {
    const report = buildGoogleReports([books[0]], [record,
      { ...record, key: 'refund', kind: 'return', amount: '20000', cash: null, card: null },
      { ...record, key: 'royalty', kind: 'royalty', amount: '1050', cash: null, card: null },
      { ...record, key: 'debt', kind: 'royalty_past_debt', amount: '40000', cash: null, card: null },
    ], asOf)[0];
    expect(report.sheets[0].rows[3]).toEqual(['2026-11', 'Точка — партнёр', 'RUB', null, 150, null, null, 10.5, null, null, -60.5, 200, 400, null]);
    expect(report.sheets[1].rows[2].slice(5, 8)).toEqual(['Возврат покупателю', null, 200]);
  });

  it('labels the monthly balance when some automatic shifts still need confirmation', () => {
    const [report] = buildGoogleReports([books[0]], [record, {
      ...record, key: 'payroll', kind: 'payroll', category: 'Смены на подтверждение', amount: '1200', cash: null, card: null,
    }], asOf);
    expect(report.sheets[0].rows[3][10]).toBe(138);
    expect(report.sheets[0].rows[3].at(-1)).toBe('Зарплата рассчитана частично');
  });

  it('groups debt and payments without a period separately, preserving amounts and known bank dates', () => {
    const unperiodized = { ...record, month: null, cash: null, card: null };
    const payment = { ...unperiodized, key: 'settlement', kind: 'royalty_payment',
      category: 'Оплата подтверждена без даты', amount: '13000' };
    const report = buildGoogleReports([books[0]], [
      record, { ...payment, key: 'periodized', month: record.month, amount: '2500' },
      { ...unperiodized, key: 'older-debt', kind: 'royalty_past_debt', amount: '9500' },
      payment, { ...payment, key: 'bank-payment', category: null, day: '2026-11-14', amount: '400' },
      { ...payment, key: 'other', partner: 'Другой', partner_id: other, amount: '300' },
      { ...payment, key: 'currency', currency: 'KZT', amount: '500' },
    ], asOf)[0];
    expect(report.sheets[0].rows.slice(3)).toEqual([
      ['2026-11', record.partner, 'RUB', null, 150, null, null, null, null, 25, 150, null, null, null],
      ['Без периода', record.partner, 'RUB', null, null, null, null, null, null, 134, null, null, 95, null],
      ['Без периода', 'Другой', 'RUB', null, null, null, null, null, null, 3, null, null, null, null],
      ['Без периода', record.partner, 'KZT', null, null, null, null, null, null, 5, null, null, null, null],
    ]);
    const entries = report.sheets[1].rows;
    expect(entries[2].slice(0, 2)).toEqual(['2026-11', null]);
    expect(entries[4]).toEqual(['Без периода', null, record.partner, null, 'RUB', 'Оплата роялти',
      payment.category, 130, null, null, 'settlement']);
    expect(entries[5].slice(0, 2)).toEqual(['Без периода', '2026-11-14']);
  });

  it('rejects using the same workbook for network and partner data', () => {
    expect(() => buildGoogleReports([books[0], { ...books[1], spreadsheetId: internalId }], [], asOf)).toThrow();
    expect(() => buildGoogleReports([books[0], { ...books[1], spreadsheetId: [internalId] }], [], asOf)).toThrow();
  });

  it('stops before writing if an unrelated named account can see the workbook', () => {
    const actual = permissions.map(permission => ({ ...permission, type: 'user' }));
    expect(() => checkReportPermissions(permissions, actual)).not.toThrow();
    expect(() => checkReportPermissions(permissions, [...actual, { id: 'unknown', type: 'user', role: 'reader' }])).toThrow();
    expect(() => checkReportPermissions(permissions, [actual[0], { ...actual[1], type: 'anyone' }])).toThrow();
    expect(() => checkReportPermissions(permissions, [actual[0], { ...actual[1], role: 'reader' }])).toThrow();
  });

  it('leaves unrelated tabs alone and rejects overwriting one with the reserved title', () => {
    const report = buildGoogleReports([books[0]], [record], asOf)[0];
    const sheet = {
      properties: { sheetId: 31, title: 'Выручка', gridProperties: { rowCount: 100, columnCount: 20 } },
      filterViews: [{ filterViewId: 1 }, { filterViewId: 3 }],
    };
    const requests = reportSheetRequests(report, [sheet]);
    expect(requests.filter((x: {addSheet?: unknown}) => x.addSheet)).toHaveLength(2);
    expect(requests.flatMap((x: { addFilterView?: { filter: { filterViewId: number } } }) =>
      x.addFilterView ? [x.addFilterView.filter.filterViewId] : [])).toEqual([2, 4]);
    expect(requests.some((x: {updateCells?: {range: {sheetId: number}}}) => x.updateCells?.range.sheetId === 31)).toBe(false);
    expect(() => reportSheetRequests(report, [{ ...sheet, properties: { ...sheet.properties, title: report.sheets[0].title } }])).toThrow();
  });

  it('formats the managed headers and amounts without changing the values or filter coordinates', () => {
    const report = buildGoogleReports([books[0]], [record], asOf)[0];
    const requests = reportSheetRequests(report, []);
    expect(requests.filter((request: object) => 'addFilterView' in request || 'setBasicFilter' in request)).toEqual([
      { addFilterView: { filter: { filterViewId: 1, title: 'Фильтр отчёта', range: { sheetId: 1, startRowIndex: 2, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 14 } } } },
      { addFilterView: { filter: { filterViewId: 2, title: 'Фильтр отчёта', range: { sheetId: 2, startRowIndex: 0, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 11 } } } },
    ]);
    for (const sheetId of [1, 2]) expect(requests).toContainEqual({ createDeveloperMetadata: { developerMetadata: {
      metadataKey: 'bron-finance-report-filter', metadataValue: String(sheetId), visibility: 'DOCUMENT', location: { sheetId },
    } } });
    expect(requests).toContainEqual({ repeatCell: {
      range: { sheetId: 1, startRowIndex: 3, endRowIndex: 100, startColumnIndex: 3, endColumnIndex: 13 },
      cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00##' } } },
      fields: 'userEnteredFormat.numberFormat',
    } });
    expect(requests).toContainEqual({ updateDimensionProperties: {
      range: { sheetId: 2, dimension: 'COLUMNS', startIndex: 3, endIndex: 4 }, properties: { pixelSize: 236 }, fields: 'pixelSize',
    } });
    expect(requests).toContainEqual({ repeatCell: {
      range: { sheetId: 1, startRowIndex: 2, endRowIndex: 3, startColumnIndex: 10, endColumnIndex: 11 },
      cell: { note: expect.stringContaining('остаток предварительный') }, fields: 'note',
    } });
    const writes = requests.filter((request: object) => 'updateCells' in request).map((request: { updateCells: unknown }) => request.updateCells);
    expect(writes[0]).toMatchObject({ fields: 'userEnteredValue', range: { sheetId: 1, endRowIndex: 100, endColumnIndex: 14 } });
    expect(writes[0].rows[2].values[10]).toEqual({ userEnteredValue: { stringValue: 'Остаток по внесённым данным' } });
    expect(writes[1].rows[1].values[5]).toEqual({ userEnteredValue: { stringValue: 'Выручка' } });
    expect(writes[1].rows[1].values[7]).toEqual({ userEnteredValue: { numberValue: 150 } });
    expect(writes[1].rows[1].values[10]).toEqual({ userEnteredValue: { stringValue: 'one' } });
  });

  it('adds a filter view to existing managed tabs once and leaves existing filters, views and tables intact', () => {
    const report = buildGoogleReports([books[0]], [], asOf)[0];
    const managedTab = (title: string, owner: string, sheetId: number) => ({
      properties: { sheetId, title, gridProperties: { rowCount: 100, columnCount: 20, frozenRowCount: 4 } },
      developerMetadata: [{ metadataKey: 'bron-finance-export', metadataValue: owner }],
    });
    const summary = managedTab('Кабинет — сводка', 'summary:internal', 17);
    const entries = managedTab('Кабинет — операции', 'entries:internal', 18);
    const requests = reportSheetRequests(report, [summary, entries]);
    expect(requests.filter((request: object) => 'addFilterView' in request)).toEqual([
      { addFilterView: { filter: { filterViewId: 1, title: 'Фильтр отчёта', range: { sheetId: 17, startRowIndex: 2, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 14 } } } },
      { addFilterView: { filter: { filterViewId: 2, title: 'Фильтр отчёта', range: { sheetId: 18, startRowIndex: 0, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 11 } } } },
    ]);
    expect(requests.some((request: object) => 'setBasicFilter' in request || 'updateSheetProperties' in request)).toBe(false);

    const basicFilter = { range: { sheetId: 17, startRowIndex: 2, endRowIndex: 40, endColumnIndex: 14 },
      sortSpecs: [{ dimensionIndex: 1, sortOrder: 'DESCENDING' }], criteria: { 2: { hiddenValues: ['KZT'] } } };
    const existing = [{ ...summary, basicFilter }, { ...entries, filterViews: [{
      filterViewId: 14, title: 'Фильтр отчёта', range: { sheetId: 18, endRowIndex: 40, endColumnIndex: 11 },
    }] }];
    const copy = structuredClone(existing);
    const filterRequests = (requests: object[]) => requests.filter(request =>
      'setBasicFilter' in request || 'clearBasicFilter' in request || 'addFilterView' in request || 'updateFilterView' in request || 'sortRange' in request);
    expect(filterRequests(reportSheetRequests(report, existing))).toEqual([]);
    expect(existing).toEqual(copy);
    expect(filterRequests(reportSheetRequests(report, [existing[0], { ...entries, tables: [{ tableId: 'native-table' }] }]))).toEqual([]);
  });

  it('extends formatting to new rows while preserving existing dimensions and layout choices on rerun', () => {
    const report = buildGoogleReports([books[0]], Array.from({ length: 130 }, (_, index) => ({ ...record, key: String(index) })), asOf)[0];
    const existing = [
      { title: 'Кабинет — сводка', owner: 'summary:internal', id: 17 },
      { title: 'Кабинет — операции', owner: 'entries:internal', id: 18 },
    ].map(({ title, owner, id }) => ({
      properties: { sheetId: id, title, gridProperties: { rowCount: 100, columnCount: 20, frozenRowCount: 0, frozenColumnCount: 2, hideGridlines: true } },
      developerMetadata: [{ metadataKey: 'bron-finance-export', metadataValue: owner }, { metadataKey: 'bron-finance-layout-v1', metadataValue: '1' }],
    }));
    const requests = reportSheetRequests(report, existing);
    expect(requests.filter((request: object) => 'updateSheetProperties' in request)).toEqual([{ updateSheetProperties: {
      properties: { sheetId: 18, gridProperties: { rowCount: 131 } }, fields: 'gridProperties.rowCount',
    } }]);
    expect(requests.some((request: object) => 'addFilterView' in request || 'setBasicFilter' in request ||
      'updateDimensionProperties' in request || 'createDeveloperMetadata' in request)).toBe(false);
    expect(requests).toContainEqual({ repeatCell: {
      range: { sheetId: 18, startRowIndex: 100, endRowIndex: 131, startColumnIndex: 7, endColumnIndex: 10 },
      cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00##' } } },
      fields: 'userEnteredFormat.numberFormat',
    } });
  });

  it('extends only the marked report view in place when data outgrows its range', () => {
    const report = buildGoogleReports([books[0]], Array.from({ length: 130 }, (_, index) => ({ ...record, key: String(index) })), asOf)[0];
    const marker = { metadataKey: 'bron-finance-report-filter', metadataValue: '14' };
    const view = {
      filterViewId: 14, title: 'Моя сортировка', range: { sheetId: 18, endRowIndex: 100, endColumnIndex: 11 },
      sortSpecs: [{ dimensionIndex: 7, sortOrder: 'DESCENDING' }],
      filterSpecs: [{ columnIndex: 4, filterCriteria: { hiddenValues: ['KZT'] } }],
    };
    const entries = {
      properties: { sheetId: 18, title: 'Кабинет — операции', gridProperties: { rowCount: 100, columnCount: 20, frozenRowCount: 1 } },
      developerMetadata: [
        { metadataKey: 'bron-finance-export', metadataValue: 'entries:internal' },
        { metadataKey: 'bron-finance-layout-v1', metadataValue: '1' }, marker,
      ],
      filterViews: [view, { ...view, filterViewId: 15, title: 'Фильтр отчёта' }],
    };
    const update = { updateFilterView: {
      filter: { filterViewId: 14, range: { sheetId: 18, startRowIndex: 0, endRowIndex: 131, startColumnIndex: 0, endColumnIndex: 11 } },
      fields: 'range',
    } };
    const viewUpdates = (requests: object[]) => requests.filter(request => 'updateFilterView' in request);
    const before = structuredClone(entries);
    const requests = reportSheetRequests(report, [entries]);
    expect(viewUpdates(requests)).toEqual([update]);
    expect(requests.findIndex((request: object) => 'updateSheetProperties' in request))
      .toBeLessThan(requests.findIndex((request: object) => 'updateFilterView' in request));
    expect(entries).toEqual(before);

    const grown = { ...entries, properties: { ...entries.properties, gridProperties: { ...entries.properties.gridProperties, rowCount: 131 } } };
    expect(viewUpdates(reportSheetRequests(report, [grown]))).toEqual([update]);
    expect(viewUpdates(reportSheetRequests(report, [{ ...grown, filterViews: [update.updateFilterView.filter] }]))).toEqual([]);

    for (const changedViews of [
      [entries.filterViews[1]],
      [{ ...view, namedRangeId: 'collaborator-range' }],
      [{ ...view, tableId: 'collaborator-table' }],
      [{ ...view, range: { ...view.range, sheetId: 31 } }],
      [{ ...view, range: { ...view.range, startRowIndex: 4 } }],
      [{ ...view, range: { ...view.range, startColumnIndex: 1 } }],
      [{ ...view, range: { ...view.range, endColumnIndex: 8 } }],
      [{ ...view, range: { ...view.range, endRowIndex: undefined } }],
    ]) expect(viewUpdates(reportSheetRequests(report, [{ ...entries, filterViews: changedViews }]))).toEqual([]);
    expect(viewUpdates(reportSheetRequests(report, [{ ...entries, developerMetadata: [...entries.developerMetadata, marker] }]))).toEqual([]);
  });
});
