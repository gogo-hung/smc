// HTTP 伺服器：提供看板網頁 + API，並啟動定時掃描
const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const scanner = require('./scanner');
const bingx = require('./bingx');
const calendar = require('./calendar');
const tracker = require('./tracker');
const journal = require('./journal');
const earnings = require('./earnings');
const store = require('./store');
const notify = require('./notify');
const members = require('./members');

const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
// 會員門禁：預設開啟；MEMBER_GATE=off 關掉（測試用）
const GATE = process.env.MEMBER_GATE !== 'off';
const OPEN_API = new Set(['/api/health', '/api/ping', '/api/cron', '/api/ledger']);   // 叫醒用＋公開帳本（只有已結束的單），不用登入
const PUBLIC_DIR = path.join(cfg.ROOT, 'public');
const STATIC = {
  '/': [path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8'],
  '/index.html': [path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8'],
  '/app.js': [path.join(PUBLIC_DIR, 'app.js'), 'text/javascript; charset=utf-8'],
  '/smc.js': [path.join(__dirname, 'smc.js'), 'text/javascript; charset=utf-8'],
  '/trend.js': [path.join(__dirname, 'trend.js'), 'text/javascript; charset=utf-8'],
  '/login': [path.join(PUBLIC_DIR, 'login.html'), 'text/html; charset=utf-8'],
  '/admin': [path.join(PUBLIC_DIR, 'admin.html'), 'text/html; charset=utf-8'],
};
const cookieOf = req => { const m = /(?:^|;\s*)jbp=([a-f0-9]{48})/.exec(req.headers.cookie || ''); return m ? m[1] : null; };
const ipOf = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function setCookie(res, token, req) {
  const secure = (req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', token ? `jbp=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}` : `jbp=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

const pack = bars => bars.map(b => [b.t, b.o, b.h, b.l, b.c, b.v]);
const brief = r => ({
  sym: r.sym, dir: r.dir, status: r.status, last: r.last, met: r.met, need: r.need, st: r.st,
  entry: r.entry ?? null, stop: r.stop ?? null, target: r.target ?? null, rr: r.rr ?? null, be: r.be ?? null, score: r.score, scoreMax: r.scoreMax, quality: r.quality || null, zone: r.zone || null, fvgState: r.fvgState || null, bonus: r.bonus, dist: r.dist ?? null, flags: r.flags || [],
});
// 回測用的歷史資料（暫存 2 小時，避免重複抓）
const histCache = new Map();
async function history(sym, days, withM15 = false) {
  const key = `${sym}|${days}|${withM15 ? 'm15' : ''}`, hit = histCache.get(key);
  if (hit && Date.now() - hit.at < 2 * 3600e3) return hit.data;
  const symbol = `${sym}-USDT`;
  if (!(await bingx.getContracts()).includes(symbol)) throw Object.assign(new Error(`BingX 沒有 ${sym}/USDT 永續合約`), { code: 404 });
  const now = Date.now(), warm = 300 * 3600e3;            // 前面多抓 300 根 1H 當暖機
  const ltf = await bingx.getKlinesRange(symbol, '1h', now - days * 86400e3 - warm, now);
  const htf = await bingx.getKlinesRange(symbol, '4h', now - days * 86400e3 - 500 * 4 * 3600e3, now); // 多抓 500 根 4H（也用來合成日線）
  const data = { sym, days, ltf: pack(ltf), htf: pack(htf) };
  if (withM15) data.m15 = pack(await bingx.getKlinesRange(symbol, '15m', now - Math.min(days, 90) * 86400e3 - 300 * 900e3, now)); // 15M 最多 90 天
  histCache.set(key, { at: Date.now(), data });
  if (histCache.size > 80) histCache.delete(histCache.keys().next().value);
  return data;
}
const fail = (res, e) => send(res, e.code || 500, { error: e.message });

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}
const authorized = req => !ADMIN_TOKEN || req.headers['x-admin-token'] === ADMIN_TOKEN;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const s = scanner.state;
  try {
    await members.init();
    const me = members.who(cookieOf(req)) || (ADMIN_TOKEN && req.headers['x-admin-token'] === ADMIN_TOKEN ? { uid: 'admin', admin: true } : null);
    // ---- 會員 API ----
    if (url.pathname === '/api/member/login' && req.method === 'POST') {
      try {
        const b = await readBody(req);
        const token = await members.login(b, ipOf(req), ADMIN_TOKEN);
        setCookie(res, token, req); return send(res, 200, { ok: true });
      } catch (e) { return send(res, e.code || 500, { error: e.message, ...(e.extra || {}) }); }
    }
    if (url.pathname === '/api/member/logout' && req.method === 'POST') { await members.logout(cookieOf(req)); setCookie(res, null, req); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/member/me') return me ? send(res, 200, { ...me, gate: GATE }) : send(res, 401, { error: '沒有登入', gate: GATE });
    if (url.pathname === '/api/admin/members') {
      if (!authorized(req) && !(me && me.admin)) return send(res, 401, { error: '需要管理員密碼' });
      try { if (req.method === 'POST') { const b = await readBody(req); return send(res, 200, b.action === 'create' ? await members.create(b) : await members.act(b, me && me.uid)); } return send(res, 200, await members.list()); } catch (e) { return fail(res, e); }
    }
    // ---- 門禁：沒登入只能看登入頁 ----
    if (GATE && !me) {
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { res.writeHead(302, { Location: '/login', 'Cache-Control': 'no-store' }); return res.end(); }
      if (url.pathname.startsWith('/api/') && !OPEN_API.has(url.pathname)) return send(res, 401, { error: '請先登入會員' });
    }
    if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, fs.readFileSync(file), type);
    }
    if (url.pathname === '/api/symbols' && req.method === 'GET') { try { return send(res, 200, { list: await require('./coin').symbols(s) }); } catch (e) { return send(res, 502, { error: e.message }); } }
    if (url.pathname === '/api/coin' && req.method === 'GET') { try { return send(res, 200, await require('./coin').analyze(url.searchParams.get('sym'), s, tracker.state)); } catch (e) { return send(res, e.code || 500, { error: e.message }); } }
    if (url.pathname === '/api/news' && req.method === 'GET') { const news = require('./news'); news.refresh().catch(() => {}); return send(res, 200, { at: news.state.at, items: news.state.items.slice(0, 20), errors: news.state.errors }); }
    if (url.pathname === '/api/ledger' && req.method === 'GET') return send(res, 200, { updatedAt: Date.now(), cost: '來回手續費 0.05%×2＋資金費率每 8 小時 0.01%（netR）', trades: tracker.ledger() });
    if (url.pathname === '/api/health') {
      return send(res, 200, { ok: true, lastScan: s.lastScan, scanning: s.scanning, lastError: s.lastError, symbols: Object.keys(s.market).length, errors: s.errors.slice(0, 10), upSince: keepAlive.started, lastPing: keepAlive.lastPing, pings: keepAlive.pings });
    }
    if (url.pathname === '/api/market' && req.method === 'GET') {
      return send(res, 200, {
        updatedAt: s.lastScan, rules: s.rules, ctx: s.ctx, trend: s.trend.filter(a => !a.watchOnly || (a.sig && Date.now() - a.sigT < 8 * 3600e3)), signal: s.signal.filter(a => !a.watchOnly || a.rank <= cfg.PUSH_N).map(a => a.watchOnly ? { sym: a.sym, state: a.state, trend: a.trend, dist: a.dist, sig: a.sig, lastFlip: a.lastFlip, watchOnly: true, rank: a.rank } : a), othersN: s.signal.filter(a => a.watchOnly).length,   // 觀察幣只送剛觸發的
        positions: tracker.state.signals.filter(x => (x.model === 'trend' || x.model === 'signal') && x.status === 'filled').map(x => ({ model: x.model, tp: x.tp, beTrig: x.beTrig, sym: x.sym, dir: x.dir, cold: !!x.cold, entry: x.entry, stop: x.stop, stop0: x.stop0, tp1: x.tp1, tp1Hit: !!x.tp1Hit, be: !!x.be, ext: x.ext, atr: x.atr, filledAt: x.filledAt })),
        closed: tracker.state.signals.filter(x => (x.model === 'trend' || x.model === 'signal') && ['win', 'loss', 'be'].includes(x.status) && x.closedAt && Date.now() - x.closedAt < 24 * 3600e3).map(x => ({ model: x.model, sym: x.sym, dir: x.dir, entry: x.entry, exit: x.exit, R: x.R, status: x.status, filledAt: x.filledAt, closedAt: x.closedAt })).sort((a, b) => b.closedAt - a.closedAt),   // 結單區：結束 24 小時內
        symbols: Object.values(s.market).filter(m => !m.watchOnly || ((tracker.state.signals || []).some(x => x.sym === m.sym && x.status === 'filled'))).map(m => ({ sym: m.sym, quoteVolume: m.quoteVolume, price: isFinite(m.price) ? m.price : undefined, ltf: pack(m.ltf), htf: pack(m.htf), ...(m.m15 ? { m15: pack(m.m15) } : {}) })),
      });
    }
    if (url.pathname === '/api/signals' && req.method === 'GET') {
      const only = url.searchParams.get('status');
      return send(res, 200, { updatedAt: s.lastScan, rules: s.rules, results: s.results.filter(r => !only || r.status === only).map(brief) });
    }
    // 叫醒用（GitHub Actions、cron-job.org、自己叫自己）：馬上回應，不等掃描；太久沒掃就在背景補掃
    if (url.pathname === '/api/sentiment' && req.method === 'GET') { const z = require('./sentiment').state; return send(res, 200, { rsi: z.rsi, fng: z.fng, breadth: z.breadth, ls: z.ls, oi: z.oi, funding: z.funding, stable: z.stable, analyst: z.analyst, updatedAt: z.updatedAt }); }
    if (url.pathname === '/api/ping') return send(res, 200, { ok: true, ...keepAlive.kick('ping') });
    // 舊網址保留：GET /api/cron?token=ADMIN_TOKEN（一樣馬上回應，避免 cron-job.org 30 秒逾時後把排程停掉）
    if (url.pathname === '/api/cron') {
      if (ADMIN_TOKEN && url.searchParams.get('token') !== ADMIN_TOKEN && req.headers['x-admin-token'] !== ADMIN_TOKEN) return send(res, 401, { error: 'token 錯誤' });
      return send(res, 200, { ok: true, ...keepAlive.kick('cron', 5 * 60e3) });
    }
    // 立即掃描：只抓公開行情、不改設定，所以不需要密碼；1 分鐘內重複按只回傳上次結果
    if (url.pathname === '/api/scan' && req.method === 'POST') {
      if (s.lastScan && Date.now() - s.lastScan < 60e3) return send(res, 200, { skipped: '1 分鐘內已掃描過', lastScan: s.lastScan });
      return send(res, 200, await scanner.scanOnce());
    }
    if (url.pathname === '/api/calendar' && req.method === 'GET') {
      const c = calendar.state;
      return send(res, 200, { updatedAt: c.updatedAt, error: c.error, alert: { countries: cfg.CAL_COUNTRIES, minImpact: cfg.CAL_MIN_IMPACT, leads: cfg.CAL_ALERT_LEADS }, events: calendar.upcoming() });
    }
    // 搜尋加入幣種：不需要密碼，3 秒內只受理一次
    if (url.pathname === '/api/add' && req.method === 'POST') {
      if (Date.now() - (server.lastAdd || 0) < 3000) return send(res, 429, { error: '太快了，請稍等幾秒' });
      server.lastAdd = Date.now();
      try { return send(res, 200, await scanner.addSymbol((await readBody(req)).sym)); }
      catch (e) { return send(res, e.code || 500, { error: e.message }); }
    }
    // 提醒中心（鈴鐺）
    if (url.pathname === '/api/alerts' && req.method === 'GET') {
      return send(res, 200, { feed: tracker.state.feed.slice(0, 100), settings: tracker.state.settings, locked: journal.locked(), lossStreak: journal.lossStreak(), storage: store.kind, persistent: store.persistent, telegram: notify.channels().telegram, discord: notify.channels().discord });
    }
    if (url.pathname === '/api/alert-settings' && req.method === 'POST') {
      if (!authorized(req)) return send(res, 401, { error: '需要管理員密碼' });
      return send(res, 200, await tracker.setSettings(await readBody(req)));
    }
    if (url.pathname === '/api/test-alert' && req.method === 'POST') {
      if (!authorized(req)) return send(res, 401, { error: '需要管理員密碼' });
      const ch = notify.channels();
      if (!ch.discord && !ch.telegram) return send(res, 400, { error: 'Render 還沒設定 DISCORD_WEBHOOK_URL（或 Telegram）' });
      return send(res, 200, { ok: await notify.send('🔔 <b>聚寶盆：推播測試</b>\n設定成功！之後新訊號、接近進場、移保本、止盈止損、數據公布前都會推到這裡。') });
    }
    // 訊號成績單
    if (url.pathname === '/api/stats' && req.method === 'GET') {
      if (GATE && !(me && me.admin)) return send(res, 403, { error: '成績單只有管理者可以看' });
      return send(res, 200, tracker.stats(url.searchParams.get('all') === '1'));
    }
    // 交易紀錄（私人資料，看和改都要密碼）
    if (url.pathname === '/api/journal') {
      if (!authorized(req)) return send(res, 401, { error: '需要管理員密碼' });
      try {
        if (req.method === 'GET') return send(res, 200, journal.summary(url.searchParams.get('all') === '1'));
        if (req.method === 'POST') { await journal.add(await readBody(req)); return send(res, 200, journal.summary()); }
        if (req.method === 'DELETE') { await journal.remove(url.searchParams.get('id')); return send(res, 200, journal.summary()); }
      } catch (e) { return fail(res, e); }
    }
    if (url.pathname === '/api/history' && req.method === 'GET') {
      if (GATE && !(me && me.admin)) return send(res, 403, { error: '回測只有管理員可以用' });
      if (url.searchParams.get('fresh') === '1') histCache.clear();
      const sym = String(url.searchParams.get('sym') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const days = Math.min(180, Math.max(7, +url.searchParams.get('days') || 90));
      if (!sym) return send(res, 400, { error: '缺少 sym' });
      try {
        const data = await history(sym, days, url.searchParams.get('m15') === '1');
        if (url.searchParams.get('meta') === '1') { // 檢查用：只回根數、起訖、缺口
          const info = arr => { const step = arr.length > 1 ? Math.min(...arr.slice(1, 50).map((b, i) => b[0] - arr[i][0])) : 0;
            const gaps = []; for (let i = 1; i < arr.length; i++) if (arr[i][0] - arr[i - 1][0] !== step) gaps.push({ after: new Date(arr[i - 1][0]).toISOString(), missing: (arr[i][0] - arr[i - 1][0]) / step - 1 });
            return { count: arr.length, first: arr[0] && new Date(arr[0][0]).toISOString(), last: arr.length && new Date(arr[arr.length - 1][0]).toISOString(), stepMin: step / 60000, gaps: gaps.slice(0, 20) }; };
          return send(res, 200, { sym, days, ltf: info(data.ltf), htf: info(data.htf) });
        }
        return send(res, 200, data);
      } catch (e) { return fail(res, e); }
    }
    if (url.pathname === '/api/earnings' && req.method === 'GET') {
      const e = earnings.state;
      return send(res, 200, { updatedAt: e.updatedAt, error: e.error, tickers: e.tickers, events: e.events });
    }
    if (url.pathname === '/api/rules') {
      if (req.method === 'GET') return send(res, 200, s.rules);
      if (req.method === 'POST') {
        if (!authorized(req)) return send(res, 401, { error: '需要 x-admin-token' });
        return send(res, 200, await scanner.setRules(await readBody(req)));
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

// ---- 不休眠：Render 免費方案 15 分鐘沒有外部流量就睡，睡著時排程也停，DC 就收不到訊號 ----
const keepAlive = {
  started: Date.now(), lastPing: null, pings: 0,
  // 距離上次掃描超過 staleMs 就在背景補掃（不卡住回應）
  kick(from, staleMs = 20 * 60e3) {
    const s = scanner.state; this.lastPing = Date.now(); this.pings++;
    const age = s.lastScan ? Date.now() - s.lastScan : Infinity, stale = age > staleMs && !s.scanning;
    if (stale) scanner.scanOnce().catch(e => console.error('補掃失敗：', e.message));
    return { lastScan: s.lastScan, scanAgeMin: isFinite(age) ? +(age / 60e3).toFixed(1) : null, rescan: stale, scanning: s.scanning, from };
  },
  // 醒著時每 10 分鐘打一次自己的公開網址（走 Render 的入口，算外部流量）
  start() {
    const base = (process.env.RENDER_EXTERNAL_URL || cfg.PUBLIC_URL || '').replace(/\/$/, '');
    setInterval(() => {
      this.kick('watchdog');   // 本機排程卡住時也會補掃
      if (base) fetch(`${base}/api/ping?from=self`).catch(e => console.error('自我喚醒失敗：', e.message));
    }, 10 * 60e3).unref();
    console.log(`不休眠：${base ? `每 10 分鐘自我喚醒 ${base}` : '沒有公開網址，只做本機補掃'}`);
  },
};

if (require.main === module) {
  server.listen(cfg.PORT, async () => {
    console.log(`聚寶盆：http://localhost:${cfg.PORT}`);
    const ch = notify.channels();
    console.log(`推播：Discord ${ch.discord ? '已啟用' : '未設定'}｜Telegram ${ch.telegram ? '已啟用' : '未設定'}`);
    console.log(`儲存：${store.kind}`);
    await scanner.init();
    calendar.start(tracker.emit);
    earnings.start(tracker.emit);
    scanner.scanOnce().then(() => scanner.startSchedule());
    keepAlive.start();
  });
}

module.exports = server;
