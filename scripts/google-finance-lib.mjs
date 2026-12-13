const ID = /^[A-Za-z0-9_-]{20,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_ID = /^[A-Za-z0-9_-]{1,160}$/;
const OWNER = 'bron-finance-export';
const LAYOUT = 'bron-finance-layout-v1';
const REPORT_FILTER = 'bron-finance-report-filter';
const TYPES = {
  plan: 'План', revenue: 'Выручка', day_off: 'Выходной', payroll: 'Зарплата',
  expense: 'Расход', royalty: 'Роялти по ставке', royalty_adjustment: 'Корректировка роялти',
  royalty_payment: 'Оплата роялти', royalty_past_debt: 'Прошлый долг по роялти', return: 'Возврат покупателю',
};
const SUMMARY_LAYOUT = {
  widths: [158, 238, 92, 152, 120, 120, 135, 125, 152, 178, 168, 138, 155, 194],
  amounts: [3, 13],
  wrapped: [[1, 2], [13, 14]],
  balanceColumn: 10,
};
const ENTRY_LAYOUT = {
  widths: [144, 130, 238, 236, 92, 176, 230, 126, 118, 118, 280],
  amounts: [7, 10],
  wrapped: [[2, 4], [5, 7]],
};

export function validateReportBooks(books) {
  if (!Array.isArray(books) || books.length === 0 || books.length > 100) throw new Error('Invalid report destinations');
  const ids = new Set();
  const scopes = new Set();
  for (const book of books) {
    if (!book || typeof book.spreadsheetId !== 'string' || !ID.test(book.spreadsheetId)
      || (book.partnerId !== undefined && (typeof book.partnerId !== 'string' || !UUID.test(book.partnerId)))) {
      throw new Error('Invalid report destination');
    }
    if (!Array.isArray(book.permissions) || !book.permissions.length || book.permissions.length > 100
      || book.permissions.some(p => !p || typeof p.id !== 'string' || !PERMISSION_ID.test(p.id)
        || !['owner', 'writer', 'reader', 'commenter'].includes(p.role))
      || new Set(book.permissions.map(p => p.id)).size !== book.permissions.length
      || !book.permissions.some(p => p.role === 'owner')) throw new Error('Invalid report recipients');
    const scope = book.partnerId?.toLowerCase() ?? 'internal';
    if (ids.has(book.spreadsheetId) || scopes.has(scope)) throw new Error('Duplicate report destination');
    ids.add(book.spreadsheetId);
    scopes.add(scope);
  }
}

export function checkReportPermissions(allowed, actual) {
  const expected = new Map(allowed.map(permission => [permission.id, permission.role]));
  if (!Array.isArray(actual) || actual.length !== expected.size || actual.some(permission => {
    if (permission?.type !== 'user' || expected.get(permission.id) !== permission.role) return true;
    expected.delete(permission.id);
    return false;
  }) || expected.size) throw new Error('Report workbook recipients do not match the approved list');
}

function amountCell(amount, units) {
  if (amount == null) return null;
  if (amount < -999999999999999n || amount > 999999999999999n) {
    throw new Error('Amount exceeds Google Sheets precision');
  }
  return Number(amount) / 10 ** units;
}

function reportMonth(month) {
  return month === null ? 'Без периода' : month.slice(0, 7);
}

function monthRows(records) {
  const groups = new Map();
  for (const row of records) {
    const period = reportMonth(row.month);
    const key = [period, row.partner_id, row.currency].join('|');
    if (!groups.has(key)) groups.set(key, { period, row, totals: new Map(), pendingPayroll: false });
    const group = groups.get(key);
    const { totals } = group;
    if (row.kind === 'payroll' && row.category) group.pendingPayroll = true;
    if (row.amount != null) totals.set(row.kind, (totals.get(row.kind) ?? 0n) + BigInt(row.amount));
  }
  return [...groups.values()].map(({ period, row, totals, pendingPayroll }) => {
    const amount = (key) => amountCell(totals.get(key), row.minor_unit);
    const sum = (key) => totals.get(key) ?? 0n;
    const net = totals.has('revenue') ? sum('revenue') - sum('return') - sum('payroll') - sum('expense') - sum('royalty') : null;
    return [period, row.partner, row.currency, amount('plan'), amount('revenue'), amount('payroll'),
      amount('expense'), amount('royalty'), amount('royalty_adjustment'), amount('royalty_payment'), amountCell(net, row.minor_unit),
      amount('return'), amount('royalty_past_debt'), pendingPayroll ? 'Зарплата рассчитана частично' : null];
  });
}

export function buildGoogleReports(books, records, observedAt) {
  validateReportBooks(books);
  const keys = new Set();
  for (const row of records) {
    if (!Object.hasOwn(TYPES, row.kind) || keys.has(row.key) || !/^[A-Z]{3}$/.test(row.currency)
      || !Number.isInteger(row.minor_unit) || row.minor_unit < 0 || row.minor_unit > 4) {
      throw new Error('Invalid financial snapshot');
    }
    keys.add(row.key);
  }
  return books.map((book) => {
    const partnerId = book.partnerId?.toLowerCase();
    const recordsForBook = partnerId ? records.filter(row => row.partner_id === partnerId) : records;
    const scope = partnerId ? `partner:${partnerId}` : 'internal';
    return {
      spreadsheetId: book.spreadsheetId,
      permissions: book.permissions,
      sheets: [{
        title: 'Кабинет — сводка', owner: `summary:${scope}`, headers: 3, layout: SUMMARY_LAYOUT,
        rows: [
          ['Обновлено из кабинета', observedAt],
          ['Периоды календарные. Остаток рассчитан по внесённым данным. Оплаты показаны отдельно.'],
          ['Месяц', 'Партнёр', 'Валюта', 'Планы по внесённым точкам', 'Выручка', 'Зарплата', 'Прочие расходы', 'Роялти по ставке',
            'Корректировки роялти', 'Оплаты роялти по месяцу начисления', 'Остаток по внесённым данным', 'Возвраты покупателям', 'Прошлый долг по роялти', 'Статус расчёта'],
          ...monthRows(recordsForBook),
        ],
      }, {
        title: 'Кабинет — операции', owner: `entries:${scope}`, headers: 1, layout: ENTRY_LAYOUT,
        rows: [
          ['Месяц начисления', 'Дата операции', 'Партнёр', 'Точка', 'Валюта', 'Тип', 'Статья', 'Сумма', 'Наличные', 'Карта', 'ID записи'],
          ...recordsForBook.map(row => [
            reportMonth(row.month), row.day, row.partner, row.point, row.currency, TYPES[row.kind], row.category,
            amountCell(row.amount == null ? null : BigInt(row.amount), row.minor_unit),
            amountCell(row.cash == null ? null : BigInt(row.cash), row.minor_unit),
            amountCell(row.card == null ? null : BigInt(row.card), row.minor_unit), row.key,
          ]),
        ],
      }],
    };
  });
}

function enteredValue(value) {
  if (value == null) return {};
  return { userEnteredValue: typeof value === 'number' ? { numberValue: value } : { stringValue: value } };
}

function sheetMetadata(sheetId, metadataKey, metadataValue) {
  return { createDeveloperMetadata: { developerMetadata: {
    metadataKey, metadataValue, visibility: 'DOCUMENT', location: { sheetId },
  } } };
}

function dimensionSize(sheetId, dimension, startIndex, pixelSize) {
  return { updateDimensionProperties: {
    range: { sheetId, dimension, startIndex, endIndex: startIndex + 1 },
    properties: { pixelSize }, fields: 'pixelSize',
  } };
}

function headerRequests(sheetId, sheet, width) {
  const range = { sheetId, startRowIndex: sheet.headers - 1, endRowIndex: sheet.headers, startColumnIndex: 0, endColumnIndex: width };
  const fields = ['backgroundColorStyle', 'textFormat.bold', 'textFormat.foregroundColorStyle', 'verticalAlignment', 'wrapStrategy']
    .map(field => `userEnteredFormat.${field}`).join(',');
  const requests = [{ repeatCell: {
    range,
    cell: { userEnteredFormat: {
      backgroundColorStyle: { rgbColor: { red: 0.92, green: 0.93, blue: 0.95 } },
      textFormat: { bold: true, foregroundColorStyle: { rgbColor: { red: 0.06, green: 0.06, blue: 0.07 } } },
      verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP',
    } },
    fields,
  } }, dimensionSize(sheetId, 'ROWS', range.startRowIndex, 44),
  ...sheet.layout.widths.map((pixels, column) => dimensionSize(sheetId, 'COLUMNS', column, pixels))];
  const balance = sheet.layout.balanceColumn;
  if (balance !== undefined) requests.push({ repeatCell: {
    range: { ...range, startColumnIndex: balance, endColumnIndex: balance + 1 },
    cell: { note: 'Результат по внесённой выручке и расходам. При частичном расчёте зарплаты остаток предварительный.' },
    fields: 'note',
  } });
  return requests;
}

function bodyRequests(sheetId, layout, startRowIndex, endRowIndex) {
  const range = (startColumnIndex, endColumnIndex) => ({ sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex });
  return [{ repeatCell: {
    range: range(...layout.amounts),
    cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00##' } } },
    fields: 'userEnteredFormat.numberFormat',
  } }, ...layout.wrapped.map(columns => ({ repeatCell: {
    range: range(...columns), cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } }, fields: 'userEnteredFormat.wrapStrategy',
  } }))];
}

export function reportSheetRequests(report, existing) {
  const requests = [];
  let nextId = Math.max(0, ...existing.map(sheet => sheet.properties.sheetId)) + 1;
  const filterViewIds = new Set(existing.flatMap(sheet => (sheet.filterViews ?? []).map(view => view.filterViewId)));
  let nextFilterViewId = 1;
  const owned = existing.filter(item => item.developerMetadata?.some(entry => entry.metadataKey === OWNER));
  const allowed = new Set(report.sheets.map(sheet => sheet.owner));
  if (owned.some(item => item.developerMetadata.some(entry => entry.metadataKey === OWNER && !allowed.has(entry.metadataValue)))) {
    throw new Error('Report workbook belongs to a different scope');
  }
  for (const sheet of report.sheets) {
    const width = sheet.rows.reduce((largest, row) => Math.max(largest, row.length), 0);
    const matches = owned.filter(item => item.developerMetadata.some(entry => entry.metadataKey === OWNER && entry.metadataValue === sheet.owner));
    const named = existing.find(item => item.properties.title === sheet.title);
    if (matches.length > 1 || (named && named !== matches[0]) || (matches[0] && named !== matches[0])) {
      throw new Error('Report sheet ownership or title does not match configuration');
    }
    const managedTab = matches[0];
    const current = managedTab?.properties;
    const currentGrid = current?.gridProperties;
    const initializeLayout = !managedTab?.developerMetadata.some(entry => entry.metadataKey === LAYOUT);
    const sheetId = current?.sheetId ?? nextId++;
    const rowCount = Math.max(currentGrid?.rowCount ?? 100, sheet.rows.length, sheet.headers + 1);
    const columnCount = Math.max(currentGrid?.columnCount ?? 0, width);
    const reportRange = { sheetId, startRowIndex: sheet.headers - 1, startColumnIndex: 0, endColumnIndex: width };
    const filterMarkers = managedTab?.developerMetadata.filter(entry => entry.metadataKey === REPORT_FILTER) ?? [];
    if (!current) {
      requests.push({ addSheet: { properties: { sheetId, title: sheet.title,
        gridProperties: { rowCount, columnCount, frozenRowCount: sheet.headers } } } });
      requests.push(sheetMetadata(sheetId, OWNER, sheet.owner));
    } else {
      const gridProperties = {};
      if (rowCount > currentGrid.rowCount) gridProperties.rowCount = rowCount;
      if (columnCount > currentGrid.columnCount) gridProperties.columnCount = columnCount;
      if (initializeLayout && (currentGrid.frozenRowCount ?? 0) < sheet.headers) gridProperties.frozenRowCount = sheet.headers;
      const fields = Object.keys(gridProperties).map(key => `gridProperties.${key}`).join(',');
      if (fields) requests.push({ updateSheetProperties: { properties: { sheetId, gridProperties }, fields } });
    }
    requests.push({ updateCells: {
      range: { sheetId, startRowIndex: 0, endRowIndex: rowCount, startColumnIndex: 0, endColumnIndex: width },
      rows: sheet.rows.map(row => ({ values: row.map(enteredValue) })), fields: 'userEnteredValue',
    } });
    const startRow = initializeLayout ? sheet.headers : Math.max(sheet.headers, currentGrid.rowCount);
    if (startRow < rowCount) requests.push(...bodyRequests(sheetId, sheet.layout, startRow, rowCount));
    if (initializeLayout) {
      requests.push(...headerRequests(sheetId, sheet, width));
      // A separate view leaves a collaborator's basic filter alone, even if set after the metadata read.
      if (!filterMarkers.length && !managedTab?.basicFilter && !managedTab?.filterViews?.length && !managedTab?.tables?.length) {
        while (filterViewIds.has(nextFilterViewId)) nextFilterViewId++;
        const filterViewId = nextFilterViewId++;
        requests.push({ addFilterView: { filter: { filterViewId, title: 'Фильтр отчёта', range: { ...reportRange, endRowIndex: rowCount } } } });
        requests.push(sheetMetadata(sheetId, REPORT_FILTER, String(filterViewId)));
      }
      requests.push(sheetMetadata(sheetId, LAYOUT, '1'));
    }
    if (filterMarkers.length !== 1) continue;
    const view = managedTab.filterViews?.find(item => Number.isInteger(item.filterViewId)
      && String(item.filterViewId) === filterMarkers[0].metadataValue);
    const range = view?.range;
    if (!range || view.namedRangeId || view.tableId || (range.sheetId ?? 0) !== sheetId
      || (range.startRowIndex ?? 0) !== reportRange.startRowIndex || (range.startColumnIndex ?? 0) !== reportRange.startColumnIndex
      || range.endColumnIndex !== width || !Number.isInteger(range.endRowIndex)
      || range.endRowIndex < sheet.headers || range.endRowIndex >= rowCount) continue;
    requests.push({ updateFilterView: {
      filter: { filterViewId: view.filterViewId, range: { ...reportRange, endRowIndex: rowCount } }, fields: 'range',
    } });
  }
  return requests;
}
