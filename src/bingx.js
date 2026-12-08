// BingX USDT 永續合約公開行情 API（不需要 API Key，不會下單）
const cfg = require('./config');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const INTERVAL_MS = { '15m': 15 * 60e3, '1h': 60 * 60e3, '4h': 4 * 60 * 60e3 };

async function get(path, params = {}, tries = 3) {
  const qs = new URLSearchParams({ ...params, timestamp: Date.now() }).toString();
  const url = `${cfg.BINGX_BASE}${path}?${qs}`;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'smc-scanner/1.0' } });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.code !== 0 && body.code !== undefined) throw new Error(`BingX ${body.code}: ${body.msg}`);
      return body.data;
    } catch (e) {
      lastErr = e;
      await sleep(600 * (i + 1));
    }
  }
  throw new Error(`${path} ${params.symbol || ''} 失敗：${lastErr.message}`);
}

// 所有 USDT 永續合約（快取 1 小時）
let contractsCache = { at: 0, list: [] };
async function getContracts() {
  if (Date.now() - contractsCache.at < 3600e3 && contractsCache.list.length) return contractsCache.list;
  const data = await get('/openApi/swap/v2/quote/contracts');
  const live = (data || []).filter(c => /-USDT$/.test(c.symbol) && (c.status === undefined || +c.status === 1));
  const list = live.map(c => c.symbol), names = {};
  for (const c of live) if (c.displayName) names[c.symbol] = String(c.displayName).replace(/-USDT$/, '');   // App 上看到的名字（NCSKNVDA2USD-USDT → NVDA、OPENEDEN-USDT → EDEN）
  contractsCache = { at: Date.now(), list, names };
  return list;
}
// 合約在 BingX App 上顯示的名字：{ 'NCSKNVDA2USD-USDT': 'NVDA', ... }
async function getContractNames() { await getContracts(); return contractsCache.names || {}; }

// 24h 行情：用成交額挑出流動性夠的幣
async function getTickers() {
  const data = await get('/openApi/swap/v2/quote/ticker');
  return (Array.isArray(data) ? data : [data]).map(t => ({
    symbol: t.symbol,
    last: +t.lastPrice,
    quoteVolume: +(t.quoteVolume ?? 0),
    change: +(t.priceChangePercent ?? 0),
  }));
}

// 全市場資金費率：{ BTC: 0.0001, ... }（小數，0.0001 = 0.01%）
async function getFunding() {
  const data = await get('/openApi/swap/v2/quote/premiumIndex');
  const out = {};
  for (const x of Array.isArray(data) ? data : [data]) {
    if (!x || !/-USDT$/.test(x.symbol || '')) continue;
    const f = +(x.lastFundingRate ?? x.fundingRate);
    if (isFinite(f)) out[x.symbol.replace(/-USDT$/, '')] = f;
  }
  return out;
}

// K 線 → [{t,o,h,l,c,v}]，時間由舊到新，並去掉還沒收盤的那根
async function getKlines(symbol, interval, limit) {
  const data = await get('/openApi/swap/v3/quote/klines', { symbol, interval, limit });
  const bars = (data || []).map(k => Array.isArray(k)
    ? { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }
    : { t: +k.time, o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume })
    .filter(b => isFinite(b.t) && isFinite(b.c))
    .sort((a, b) => a.t - b.t);
  const span = INTERVAL_MS[interval];
  while (bars.length && span && bars[bars.length - 1].t + span > Date.now()) bars.pop();
  return bars;
}

// 歷史 K 線：一段一段往前抓（BingX 一次最多 1440 根），回傳由舊到新、已收盤
async function getKlinesRange(symbol, interval, startTime, endTime = Date.now()) {
  const span = INTERVAL_MS[interval], page = cfg.HISTORY_PAGE;
  const out = new Map();
  for (let from = startTime; from < endTime; from += span * page) {
    const to = Math.min(endTime, from + span * page - 1);
    const data = await get('/openApi/swap/v3/quote/klines', { symbol, interval, startTime: from, endTime: to, limit: page });
    for (const k of data || []) {
      const b = Array.isArray(k)
        ? { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }
        : { t: +k.time, o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume };
      if (isFinite(b.t) && isFinite(b.c) && b.t >= startTime && b.t + span <= Date.now()) out.set(b.t, b);
    }
    await sleep(cfg.REQUEST_GAP_MS);
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

// 限制同時請求數，避免撞到頻率限制
async function pool(items, worker, n = cfg.CONCURRENCY) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await worker(items[i]); } catch (e) { out[i] = { error: e.message }; }
      await sleep(cfg.REQUEST_GAP_MS);
    }
  }));
  return out;
}

module.exports = { getContracts, getContractNames, getTickers, getKlines, getKlinesRange, getFunding, pool, INTERVAL_MS };
