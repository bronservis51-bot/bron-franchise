const currencyIds = new Map([['TRY', 'R01700J'], ['KZT', 'R01335']]);

const cbrDate = day => day.split('-').reverse().join('.');

async function ratesForDays(currency, days) {
  const id = currencyIds.get(currency);
  if (!id) throw new Error(`Unsupported purchase expense currency: ${currency}`);

  // The range includes the previous effective rate over weekends and holidays.
  const start = new Date(`${days[0]}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 31);
  const end = days.at(-1);
  const url = new URL('https://www.cbr.ru/scripts/XML_dynamic.asp');
  url.searchParams.set('date_req1', cbrDate(start.toISOString().slice(0, 10)));
  url.searchParams.set('date_req2', cbrDate(end));
  url.searchParams.set('VAL_NM_RQ', id);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Bank of Russia HTTP ${response.status}`);
  const body = await response.text();
  if (!new RegExp(`<ValCurs\\b[^>]*\\bID="${id}"`).test(body)) {
    throw new Error(`Invalid Bank of Russia rate response for ${currency}`);
  }

  const rates = new Map();
  for (const [, attributes, fields] of body.matchAll(/<Record\s+([^>]+)>([\s\S]*?)<\/Record>/g)) {
    const date = /\bDate="(\d{2}\.\d{2}\.\d{4})"/.exec(attributes)?.[1];
    const recordId = /\bId="([A-Z0-9]+)"/.exec(attributes)?.[1];
    const nominal = Number(/<Nominal>(\d+)<\/Nominal>/.exec(fields)?.[1]);
    const value = /<Value>(\d+(?:[,.]\d+)?)<\/Value>/.exec(fields)?.[1]?.replace(',', '.');
    const day = date?.split('.').reverse().join('-');
    if (!day || day > end || rates.has(day) || recordId !== id || !Number.isSafeInteger(nominal) || nominal < 1 || !(Number(value) > 0)) {
      throw new Error(`Invalid Bank of Russia rate record for ${currency}`);
    }
    rates.set(day, { cbr_rate_day: day, cbr_nominal: nominal, cbr_value: value });
  }

  const publications = [...rates.keys()].sort();
  const result = new Map();
  let index = 0;
  for (const day of days) {
    while (publications[index + 1] && publications[index + 1] <= day) index += 1;
    if (!publications[index] || publications[index] > day) {
      throw new Error(`Missing Bank of Russia rate for ${currency} on ${day}`);
    }
    result.set(day, rates.get(publications[index]));
  }
  return result;
}

export async function attachPurchaseRates(batch) {
  for (const currency of new Set(batch.map(row => row.currency))) {
    if (currency === 'RUB') continue;
    const documents = batch.filter(row => row.currency === currency).flatMap(row => row.documents);
    const days = [...new Set(documents.map(row => row.document_day))].sort();
    if (!days.length) continue;
    const rates = await ratesForDays(currency, days);
    for (const document of documents) Object.assign(document, rates.get(document.document_day));
  }
}
