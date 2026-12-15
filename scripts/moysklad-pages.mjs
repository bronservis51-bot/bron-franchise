const PAGE_SIZE = 200;
const MAX_ROWS = 10_000;

async function readPage(token, path, query, offset) {
  const url = new URL(`https://api.moysklad.ru/api/remap/1.2/${path}`);
  url.search = new URLSearchParams({ ...query, limit: String(PAGE_SIZE), offset: String(offset) }).toString();
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip' },
        redirect: 'error', signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error('MoySklad could not be read');
    }
    if (response.status !== 429 || attempt === 2) break;
    await response.body?.cancel();
    const retryAfter = Number(response.headers.get('Retry-After') ?? 2);
    const wait = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : 2;
    await new Promise(resolve => setTimeout(resolve, Math.min(10_000, wait * 1000)));
  }
  if (!response?.ok) throw new Error(`MoySklad HTTP ${response?.status}; last successful snapshot retained`);
  try {
    return await response.json();
  } catch {
    throw new Error('Invalid MoySklad JSON');
  }
}

export async function readMoySkladRows(token, path, query) {
  const rows = [];
  let total;
  for (let offset = 0; total === undefined || offset < total; offset += PAGE_SIZE) {
    const page = await readPage(token, path, query, offset);
    const size = page?.meta?.size;
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_ROWS || !Array.isArray(page.rows)) {
      throw new Error('Incomplete MoySklad response');
    }
    if (total === undefined) total = size;
    if (size !== total || (page.meta.offset !== undefined && page.meta.offset !== offset)) {
      throw new Error('MoySklad results changed during pagination');
    }
    if (page.rows.length !== Math.min(PAGE_SIZE, total - offset)) throw new Error('Incomplete MoySklad page');
    rows.push(...page.rows);
  }
  return rows;
}

export function moscowMoment(at) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(at);
}
