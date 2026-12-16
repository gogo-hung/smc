// 提醒中心 + 訊號成績單
// - 新訊號可進場、價格接近進場區、數據公布前 → 進提醒紀錄（鈴鐺）並推 Discord / Telegram
// - 每個觸發過的訊號都追蹤後續：先碰進場 → 再看先打止損還是目標
const store = require('./store');
const notify = require('./notify');
const journal = require('./journal');
const cfg = require('./config');
const TREND = require('./trend');
const SIGNAL = require('./signal');

const Q = 60 * 60e3; // 1H
const DEFAULT_SETTINGS = { signal: true, near: true, nearPct: 0.3, calendar: true, result: true };
const state = { signals: [], feed: [], settings: { ...DEFAULT_SETTINGS } };

async function init() {
  state.signals = await store.load('signals', []);
  state.feed = await store.load('feed', []);
  state.settings = { ...DEFAULT_SETTINGS, ...(await store.load('alertSettings', {})) };
  await resetOnce();
}

// 一次性清理（2026-10-23）：成績單從策略① 重新開始，只留趨勢單；舊資料先備份到 signals_backup_v1 / feed_backup_v1
async function resetOnce() {
  if (await store.load('reset_trend_v1', false)) return;
  await store.save('signals_backup_v1', state.signals);
  await store.save('feed_backup_v1', state.feed);
  state.signals = state.signals.filter(s => s.model === 'trend');
  for (const s of state.signals) if (s.tp1 == null && s.stop0 != null) s.tp1 = s.entry + s.dir * Math.abs(s.entry - s.stop0);   // 舊格式建的單補上 TP1
  state.feed = [];
  await store.save('signals', state.signals);
  await store.save('feed', state.feed);
  await store.save('reset_trend_v1', Date.now());
  console.log(`[清理] 成績單只留趨勢單 ${state.signals.length} 筆，提醒紀錄清空（舊資料已備份）`);
}

async function setSettings(s) {
  const n = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (s[k] === undefined) continue;
    n[k] = typeof DEFAULT_SETTINGS[k] === 'boolean' ? !!s[k] : Math.min(5, Math.max(0.05, +s[k] || DEFAULT_SETTINGS[k]));
  }
  state.settings = { ...state.settings, ...n };
  await store.save('alertSettings', state.settings);
  return state.settings;
}

const fp = p => p == null || !isFinite(p) ? '—' : p >= 1000 ? p.toFixed(1) : p >= 10 ? p.toFixed(2) : p >= 1 ? p.toFixed(3) : p >= 0.01 ? p.toFixed(4) : p.toPrecision(4);
const side = d => (d > 0 ? '做多' : '做空');
const BONUS_ZH = { fib: '斐波便宜區', ema: 'EMA 順勢', fvg: 'OB 帶 FVG', sweep: '掃流動性', daily: '日線同向' };

// 寫進提醒紀錄；push=true 且該類型開啟時才推 Discord / Telegram。風控鎖住時，進場類提醒只記錄不推
async function emit(type, title, lines, extra = {}) {
  lines = lines.filter(x => x != null);
  const muted = (type === 'signal' || type === 'near') && journal.locked();
  const item = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, t: Date.now(), type, title, body: lines.join('\n'), muted, ...extra };
  state.feed.unshift(item);
  state.feed = state.feed.slice(0, 300);
  await store.save('feed', state.feed);
  const on = { signal: state.settings.signal, near: state.settings.near, calendar: state.settings.calendar, earnings: state.settings.calendar, result: state.settings.result }[type];
  if (on && !muted && !extra.quiet) await notify.send([`<b>${title}</b>`, ...lines, extra.noLink ? '' : cfg.PUBLIC_URL].filter(Boolean).join('\n'));
  return item;
}

async function emitNear(s, last, touched) {
  s.near = true;
  const dist = Math.abs(last - s.entry) / s.entry * 100;
  await emit('near', `🔔 ${s.sym}/USDT ${side(s.dir)}：${touched ? '已碰到進場位' : `距進場 ${dist.toFixed(2)}%`}`, [
    `進場 ${fp(s.entry)}　止損 ${fp(s.stop)}　目標 ${fp(s.target)}　RR ${s.rr.toFixed(2)}`,
    `現價 ${fp(last)}`, '確認 1H 結構還在，止損先掛好再進。',
  ], { sym: s.sym });
}

const keyOf = r => `${r.sym}:${r.dir}:${r.ltf[r.sigIdx].t}`; // 同一根吞沒 K 只算一次
const stepOf = bars => bars && bars.length > 1 ? bars[1].t - bars[0].t : Q;

async function onScan(results, market, opt = {}) {
  let changed = false;
  if (opt.trend !== false) changed = (await onTrend(market)) || changed;
  if (opt.signal !== false) changed = (await onSignal(market)) || changed;
  const lastClose = r => r.ltf[r.ltf.length - 1].t + Q;

  // 1. 新觸發 → 記錄 + 提醒
  for (const r of results) {
    if (r.status !== 'trigger' || !opt.smcPush) continue;   // SMC 改成輔助：預設只顯示、不建單不推送
    const k = keyOf(r);
    if (state.signals.some(s => s.k === k)) continue;
    if (state.signals.some(s => s.sym === r.sym && (s.status === 'pending' || s.status === 'filled'))) continue; // 同一個幣一次只做一單
    const bf = r.model === 'bf' || r.model === 'mtf';   // 掛限價單的模型
    const mtf = r.model === 'mtf';
    const sig = { k, sym: r.sym, dir: r.dir, entry: r.entry, stop: r.stop, target: r.target, rr: r.rr, be: r.be ?? null, p1: r.p1 ?? null, p1R: r.p1R ?? null, score: r.score, scoreMax: r.scoreMax, bonus: (r.bonus || []).filter(b => r.st[b]), q: r.quality ? r.quality.score : null, zone: r.zone || 'ob', grade: r.quality ? r.quality.grade : null, createdAt: bf ? r.ltf[r.sigIdx].t + stepOf(r.ltf) : lastClose(r), waitMs: r.waitMs || 24 * 3600e3, model: r.model || 'ob', status: 'pending', near: false, flags: (r.flags || []).map(f => f.t) };
    state.signals.push(sig); changed = true;
    const fresh = !cfg.ALERT_MAX_AGE_BARS || (r.ltf.length - 1 - r.sigIdx) < cfg.ALERT_MAX_AGE_BARS || (bf && r.filledIdx < 0); // BF 是掛單：還沒成交就還有效
    if (fresh) {
      const dist = (r.last - r.entry) / r.entry * 100;
      const qline = r.quality ? `品質 ${r.quality.score} 分（${r.quality.grade}）｜${r.quality.parts.filter(p => p.v >= 0.6).map(p => p.n).join('、') || '各項普通'}` : '';
      await emit('signal', `🎯 ${r.sym}/USDT ${side(r.dir)}：${bf ? '掛單訊號' : '訊號成立'}${r.quality ? `｜${r.quality.score} 分 ${r.quality.grade}` : ''}`, [
        bf ? `限價掛單 ${fp(r.entry)}　止損 ${fp(r.stop)}　目標 ${fp(r.target)}` : `進場 ${fp(r.entry)}　止損 ${fp(r.stop)}　目標 ${fp(r.target)}`,
        `RR ${r.rr.toFixed(2)}　現價 ${fp(r.last)}（距進場 ${dist > 0 ? '+' : ''}${dist.toFixed(2)}%）`,
        mtf ? `4H ${r.poi ? r.poi.kind : 'POI'}（${r.poi ? `${fp(r.poi.lo)}–${fp(r.poi.hi)}` : '—'}）回踩後 15M CHoCH 換方向；在 15M 推動的斐波 0.715 掛單，止損前低、止盈前高；${r.filledIdx >= 0 ? '⚠ 已經成交過，現價追進要小心' : `${Math.round((r.waitMs || 0) / 3600e3)} 小時內沒成交、或收盤跌破前低就取消`}`
        : bf ? `1H BOS 後回踩 FVG（${fp(r.fvgZone.lo)}–${fp(r.fvgZone.hi)}）掛中間，止損在 OB 外；${r.filledIdx >= 0 ? '⚠ 已經成交過，現價追進要小心' : '24 小時內沒成交就取消'}`
        : r.zone === 'fvg' ? `進場區：FVG 反應（${fp(r.fvgZone.lo)}–${fp(r.fvgZone.hi)}），止損仍在 OB 外側` : `進場區：1H OB（${fp(r.entryOB.lo)}–${fp(r.entryOB.hi)}）`,
        ...(qline ? [qline] : []),
        ...(r.scoreMax ? [`加分 ${r.score}/${r.scoreMax}${sig.bonus.length ? `：${sig.bonus.map(b => BONUS_ZH[b]).join('、')}` : ''}`] : []),
        ...(r.be != null ? [`獲利到 ${fp(r.be)} 時，止損移到開倉價 ${fp(r.entry)}`] : []),
        ...(r.p1 != null ? [`到 ${fp(r.p1)}（${r.p1R}R）先平一半，剩下一半止損移到開倉價`] : []),
        ...(sig.flags.length ? [`⚠ ${sig.flags.join('；')}`] : []),
        '下單前：這是訊號不是情緒？今天沒連虧兩筆？止損先掛。',
      ], { sym: r.sym });
    }
  }

  // 1b. MTF 掛單：成交前斐波跟著新高更新 → 改掛單價；收盤跌破前低 → 取消
  for (const s of state.signals) {
    if (s.status !== 'pending' || s.model !== 'mtf') continue;
    const r = results.find(x => x.model === 'mtf' && x.sigIdx != null && keyOf(x) === s.k);
    if (!r) continue;
    if (r.gone === 'invalid') {
      s.status = 'expired'; s.closedAt = Date.now(); changed = true;
      await emit('near', `✖ ${s.sym}/USDT ${side(s.dir)}：取消掛單`, ['價格收盤跌破前低（做空是突破前高），這筆不成立，掛單撤掉。'], { sym: s.sym });
    } else if (r.filledIdx < 0 && Math.abs(r.entry - s.entry) / s.entry > 0.0005) {
      Object.assign(s, { entry: r.entry, stop: r.stop, target: r.target, rr: r.rr, p1: r.p1 ?? null }); changed = true;
      await emit('signal', `🔁 ${s.sym}/USDT ${side(s.dir)}：掛單價更新`, [`推動又創新${s.dir > 0 ? '高' : '低'}，斐波 0.715 跟著移動`, `新掛單 ${fp(s.entry)}　止損 ${fp(s.stop)}　目標 ${fp(s.target)}　RR ${s.rr.toFixed(2)}`], { sym: s.sym });
    }
  }

  // 2. 追蹤每個未結束的訊號
  for (const s of state.signals) {
    if (s.status !== 'pending' && s.status !== 'filled') continue;
    if (s.model === 'trend' || s.model === 'signal') continue;   // 趨勢單在 onTrend、訊號單在 onSignal 處理
    const m = market[s.sym];
    const bars = s.model === 'mtf' ? m && m.m15 : m && m.ltf;
    if (!bars || !bars.length) continue;
    const L = s.dir > 0, step = stepOf(bars);
    const from = s.checkedT || s.createdAt;
    for (const b of bars) {
      if (b.t < from) continue;
      s.checkedT = b.t + step;
      if (s.status === 'pending') {
        const hitEntry = L ? b.l <= s.entry : b.h >= s.entry;
        const hitTarget = L ? b.h >= s.target : b.l <= s.target;
        if (hitEntry) { s.status = 'filled'; s.filledAt = b.t; if (!s.near) await emitNear(s, s.entry, true); }
        else if (hitTarget) { s.status = 'missed'; s.closedAt = b.t; break; }
        else if (b.t - s.createdAt > (s.waitMs || 24 * 3600e3)) { s.status = 'expired'; s.closedAt = b.t; break; }
      }
      if (s.status === 'filled') {
        const sl = s.beHit || s.p1Hit ? s.entry : s.stop;
        const hitStop = L ? b.l <= sl : b.h >= sl;
        const hitTarget = L ? b.h >= s.target : b.l <= s.target;
        const half = s.p1Hit ? 0.5 * s.p1R : 0, size = s.p1Hit ? 0.5 : 1;
        if (hitStop) { s.status = s.p1Hit ? 'tp1' : s.beHit ? 'be' : 'loss'; s.R = s.p1Hit ? +half.toFixed(2) : s.beHit ? 0 : -1; s.closedAt = b.t; }   // 同一根同時碰到止損和目標，保守算止損
        else if (hitTarget && b.t > s.filledAt) { s.status = 'win'; s.R = +(half + size * s.rr).toFixed(2); s.closedAt = b.t; }
        if (s.status === 'win' || s.status === 'loss' || s.status === 'be' || s.status === 'tp1') {
          const title = { win: `✅ ${s.sym} ${side(s.dir)} 打到目標 +${s.R}R`, loss: `❌ ${s.sym} ${side(s.dir)} 打到止損 -1R`, be: `🛡 ${s.sym} ${side(s.dir)} 保本出場 0R`, tp1: `🛡 ${s.sym} ${side(s.dir)} 剩下一半保本出場（前面已平一半）+${s.R}R` }[s.status];
          await emit('result', title, [`進場 ${fp(s.entry)}　止損 ${fp(s.stop)}　目標 ${fp(s.target)}`], { sym: s.sym });
          break;
        }
        if (s.p1 != null && !s.p1Hit && b.t > s.filledAt && (L ? b.h >= s.p1 : b.l <= s.p1)) {
          s.p1Hit = true; s.p1At = b.t;
          await emit('result', `💰 ${s.sym} ${side(s.dir)} 到 ${s.p1R}R：先平一半`, [`在 ${fp(s.p1)} 平掉一半倉位，剩下一半止損改到開倉價 ${fp(s.entry)}，目標 ${fp(s.target)} 不變`], { sym: s.sym });
        }
        if (s.be != null && !s.beHit && b.t > s.filledAt && (L ? b.h >= s.be : b.l <= s.be)) {
          s.beHit = true; s.beAt = b.t;
          await emit('result', `🛡 ${s.sym} ${side(s.dir)} 已到一半目標：止損移到開倉價`, [`把止損改到 ${fp(s.entry)}（開倉價），目標 ${fp(s.target)} 不變`], { sym: s.sym });
        }
      }
    }
    changed = true;

    // 3. 還沒碰到進場位，但已經很接近 → 提醒一次
    if (!s.near && s.status === 'pending') {
      const last = isFinite(m.price) ? m.price : m.ltf[m.ltf.length - 1].c; // 用即時價，不用等 1H 收盤
      if (Math.abs(last - s.entry) / s.entry * 100 <= state.settings.nearPct) await emitNear(s, last, false);
    }
  }

  if (changed) {
    const open = state.signals.filter(s => s.status === 'pending' || s.status === 'filled');
    const done = state.signals.filter(s => !(s.status === 'pending' || s.status === 'filled')).slice(-5000); // 已結束的訊號保留最近 5000 筆，贏輸都留
    state.signals = [...done, ...open].sort((a, b) => a.createdAt - b.createdAt);
    await store.save('signals', state.signals);
  }
  if (process.env.WATCHDOG !== 'off') try { await watchdog(); } catch (e) { console.log('[watchdog]', e.message); }
}

// ==== 自動監控：狀態燈變化推播＋每週一早上 8 點（台灣）成績報告 ====
const LAMP_ZH = { green: '🟢 正常', yellow: '🟡 低於預期', red: '🔴 停用警示', grey: '⚪ 樣本不足' };
async function watchdog(now = Date.now()) {
  const P = perf();
  // 1. 燈號變化：變黃／變紅、或從黃紅回到綠時推一則
  const prev = (await store.load('perfLamp', {})) || {}, next = {};
  for (const [m, x] of Object.entries(P.models)) {
    next[m] = x.lamp;
    const was = prev[m];
    if (!was || was === x.lamp) continue;
    if (x.lamp === 'red' || x.lamp === 'yellow' || ((was === 'red' || was === 'yellow') && x.lamp === 'green'))
      await emit('result', `${LAMP_ZH[x.lamp]}｜${x.bench.name}狀態改變`, [
        `${LAMP_ZH[was]} → ${LAMP_ZH[x.lamp]}`, x.lampTxt,
        `已結算 ${x.n} 筆・扣成本累計 ${x.net > 0 ? '+' : ''}${x.net}R・每筆 ${x.exp == null ? '—' : (x.exp > 0 ? '+' : '') + x.exp + 'R'}（回測 +${x.bench.exp}R）`,
        `最大回撤 ${x.maxDD}R（停用線 ${x.bench.stop}R）`,
      ], { noLink: false });
  }
  if (JSON.stringify(prev) !== JSON.stringify(next)) await store.save('perfLamp', next);
  // 2. 每週報告：台灣時間週一 08:00 之後的第一次掃描
  const tw = new Date(now + 8 * 3600e3), dow = tw.getUTCDay(), hr = tw.getUTCHours();
  const monday = new Date(Date.UTC(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate() - ((dow + 6) % 7))).toISOString().slice(0, 10);
  if (!(dow === 1 && hr >= 8) && dow !== 2) return P;   // 週一 8 點後（週二補發，避免週一整天睡著漏掉）
  if ((await store.load('weeklyReport', '')) === monday) return P;
  await store.save('weeklyReport', monday);
  const wk = now - 7 * 24 * 3600e3;
  const lines = [];
  for (const m of ['trend', 'signal']) {
    const x = P.models[m], list = state.signals.filter(s => s.model === m && !s.extra && ['win', 'loss', 'be'].includes(s.status) && s.closedAt >= wk);
    const net = list.reduce((a, s) => a + s.R - costR(s), 0), w = list.filter(s => s.R - costR(s) > 0).length;
    lines.push(`${m === 'signal' ? '⚡' : '📈'} ${x.bench.name}：上週 ${list.length} 筆、${net >= 0 ? '+' : ''}${net.toFixed(2)}R${list.length ? `、勝率 ${Math.round(w / list.length * 100)}%` : ''}｜累計 ${x.net > 0 ? '+' : ''}${x.net}R（${x.n} 筆）、目前回撤 ${x.curDD}R、持倉 ${x.open} 筆｜${LAMP_ZH[x.lamp]}`);
  }
  const all = state.signals.filter(s => (s.model === 'trend' || s.model === 'signal') && !s.extra && ['win', 'loss', 'be'].includes(s.status) && s.closedAt >= wk);
  const best = all.slice().sort((a, b) => b.R - a.R)[0];
  if (best && best.R > 0) lines.push(`本週最佳：${best.sym} ${side(best.dir)} +${best.R}R`);
  lines.push('數字已扣來回手續費和資金費率；至少 30 筆才看得出策略跟回測差多少。', DISCLAIMER);
  await emit('result', `📊 每週成績報告｜過去 7 天`, lines, { noLink: false });
  return P;
}


// ==== 策略①（趨勢單）：4H 收盤出訊號 → 市價進場 → 1H 逐根追蹤保本／移動止損／出場 ====
const H4 = 4 * 3600e3;
const isOpen = s => s.status === 'pending' || s.status === 'filled';
const pct = (a, b) => `${(Math.abs(a - b) / b * 100).toFixed(2)}%`;
const head = (sym, dir) => `📈趨勢策略｜${sym}USDT　${dir > 0 ? '多' : '空'}`;
const sHead = (sym, dir) => `⚡訊號策略｜${sym}USDT　${dir > 0 ? '多' : '空'}`;
const COLD_LINE = '🧊 冷門幣（成交額 61～100 名）：滑價較大，建議小倉（不列入成績單）';
const SHORT_NOTE = '⚠️ 僅供記錄參考，非投資建議';
const DISCLAIMER = '⚠️以上內容僅供個人投資記錄使用，並不構成任何形式的投資建議或財務建議';
// 倉位範例：本金 1000U、每筆風險 1%（虧 10U）；保證金放定損的 2 倍，才不會比止損先爆倉
// 新訊號推播用的精簡倉位行：本金 1000U、風險 1%
const sizeShort = (entry, stop) => { const dist = Math.abs(entry - stop) / entry; if (!(dist > 0)) return null; const notional = 10 / dist, lev = notional / 20;
  return lev > 50 ? `💰 止損太近（${(dist * 100).toFixed(2)}%），建議跳過` : `💰 ${Math.round(notional)}U・約 ${Math.max(1, Math.ceil(lev))} 倍（打到止損虧 10U）`; };
const BAR = '━━━━━━━━━━━━', BRAND = '🏮 聚寶盆｜新機會出爐';
// 後續通知（聚寶盆主題）：標題保留「止盈出場／止損移到開倉價…」等字，notify 靠它決定顏色
const uTxt = R => `${R >= 0 ? '+' : ''}${(R * 10).toFixed(0)}U`;   // 每筆風險 10U（本金 1000U、1%）
const EXIT_TXT = { win: ['恭喜收成 🎉', '照計畫出場，獲利入袋'], be: ['保本離場，本金安全', '這筆打平，沒有虧到本金'], loss: ['止損出場，風險在計畫內', '連虧是策略的一部分，照紀律做下一筆就好'] };
const exitLines = (s, px) => [`🏮 聚寶盆｜${EXIT_TXT[s.status][0]}`, BAR, `💎 進場　${fp(s.entry)}`, `🏁 出場　${fp(px)}`, `📊 結果　${s.R >= 0 ? '+' : ''}${s.R}R（約 ${uTxt(s.R)}）`, BAR, `💡 ${EXIT_TXT[s.status][1]}`, SHORT_NOTE];
const sizeLine = (entry, stop) => { const dist = Math.abs(entry - stop) / entry; if (!(dist > 0)) return null; const notional = 10 / dist, lev = notional / 20;
  return lev > 50 ? `💰 止損只有 ${(dist * 100).toFixed(2)}%，槓桿要開到 ${Math.ceil(lev)} 倍以上，建議跳過` : `💰 倉位範例（本金 1000U、風險 1%）：倉位 ${Math.round(notional)}U、保證金至少 20U（約 ${Math.max(1, Math.ceil(lev))} 倍，放越多槓桿越低），打到止損虧 10U`; };
async function onTrend(market) {
  let changed = false;
  const now = Date.now();
  // 1. 新訊號：最後一根已收盤的 4H 出訊號，而且收盤不到 1 小時（服務睡著醒來的舊訊號不追）
  for (const [sym, m] of Object.entries(market)) {
    if (!m.htf || m.htf.length < 210) continue;   // 前 100 名建單推播；61～100 名標 cold＋extra（不算成績）
    if (m.watchOnly && !(m.rank <= cfg.PUSH_N)) continue;   // 100 名以外只觀察
    const a = TREND.analyze(sym, m.htf);
    if (!a.sig || now - a.sigT > 3600e3) continue;
    const k = `${sym}:trend:${a.sigT}`;
    if (state.signals.some(s => s.k === k)) continue;
    if (state.signals.some(s => s.sym === sym && s.model === 'trend' && isOpen(s))) continue;   // 同一幣一次一筆
    const entry = isFinite(m.price) ? m.price : a.close, dir = a.sig, stop0 = entry - dir * TREND.P.slAtr * a.atr, risk = Math.abs(entry - stop0);
    const open = state.signals.filter(s => s.model === 'trend' && isOpen(s)).length;
    const sig = { k, sym, dir, model: 'trend', entry, stop: stop0, stop0, atr: a.atr, ext: entry, be: false, target: null, rr: null, createdAt: a.sigT, filledAt: a.sigT, checkedT: a.sigT, status: 'filled', vol: a.volRatio, lastTrailR: -1 };
    if (m.watchOnly) Object.assign(sig, { cold: true, extra: true });
    if (open >= TREND.P.maxOpen) { Object.assign(sig, { status: 'skipped', closedAt: now }); state.signals.push(sig); changed = true;
      await emit('result', `⏸ ${sym}/USDT ${side(dir)}：訊號成立但已有 ${open} 筆持倉，這筆不做`, [`同時最多 ${TREND.P.maxOpen} 筆，避免同方向一起虧`], { sym, quiet: true }); continue; }
    state.signals.push(sig); changed = true;
    sig.tp1 = entry + dir * risk;   // TP1＝1R：到了推通知，自己決定出場或移保本；成績單照原策略（移動止損）算
    await emit('signal', head(sym, dir), [
      BRAND, BAR,
      `💎 進場　${fp(entry)}`,
      `🧱 止損　${fp(stop0)}（${pct(stop0, entry)}）`,
      `🏆 TP1　${fp(sig.tp1)}（1R，可先出場或鎖住本金）`,
      `🚀 之後　移動止損，${dir > 0 ? '從最高價回落' : '從最低價反彈'} ${fp(3 * a.atr)} 出場`,
      BAR,
      sizeShort(entry, stop0),
      ...(sig.cold ? [COLD_LINE] : []),
      SHORT_NOTE,
    ], { sym, noLink: true });
  }
  // 2. 追蹤持倉：用已收盤的 1H
  for (const s of state.signals) {
    if (s.model !== 'trend' || s.status !== 'filled') continue;
    const m = market[s.sym]; if (!m || !m.ltf || !m.ltf.length) continue;
    const bos = TREND.bosMap(m.ltf), risk = Math.abs(s.entry - s.stop0);
    for (const b of m.ltf) {
      if (b.t < s.checkedT) continue;
      s.checkedT = b.t + Q; changed = true;
      const ev = TREND.step(s, b, bos.get(b.t));
      const ex = ev.find(e => e.k === 'exit');
      if (ex) {
        s.status = ex.R > 0.05 ? 'win' : ex.R > -0.05 ? 'be' : 'loss'; s.R = +ex.R.toFixed(2); s.exit = ex.px; s.closedAt = b.t + Q;
        await emit('result', `${head(s.sym, s.dir)}｜${{ win: `🏆 TP2 出場 +${s.R}R`, be: '🔐 保本出場 0R', loss: `🧱 止損出場 ${s.R}R` }[s.status]}`,
          exitLines(s, ex.px), { sym: s.sym, noLink: true });
        break;
      }
      if (s.tp1 != null && !s.tp1Hit && b.t >= s.filledAt && (s.dir > 0 ? b.h >= s.tp1 : b.l <= s.tp1)) { s.tp1Hit = true;
        await emit('result', `${head(s.sym, s.dir)}｜🏆 到達 TP1`, ['🏮 聚寶盆｜第一個目標到了', BAR, `🏆 TP1　${fp(s.tp1)}（+1R，約 ${uTxt(1)}）`, `🧱 止損　${fp(s.stop)}`, BAR, s.be ? `👉 止損已在開倉價，可以先出一部分，剩下繼續抱` : `👉 可以先出一部分，或把止損改到開倉價 ${fp(s.entry)} 鎖住本金`, SHORT_NOTE], { sym: s.sym, noLink: true }); }
      if (ev.some(e => e.k === 'be')) await emit('result', `${head(s.sym, s.dir)}｜🔐 止損移到開倉價`, ['🏮 聚寶盆｜本金鎖住了', BAR, `🧱 新止損　${fp(s.entry)}（開倉價）`, '📌 原因　1H 結構延續，已賺 0.5R 以上', BAR, `👉 到交易所把止損改到 ${fp(s.entry)}，之後最差打平`, SHORT_NOTE], { sym: s.sym, noLink: true });
      const tr = ev.find(e => e.k === 'trail');
      if (tr) { const lockR = (s.stop - s.entry) * s.dir / risk;   // 移動止損：第一次過開倉價推一次，之後每多鎖 1R 推一次
        if (lockR >= 0 && lockR - s.lastTrailR >= 1) { s.lastTrailR = lockR; await emit('result', `${head(s.sym, s.dir)}｜🚀 移動止損`, ['🏮 聚寶盆｜利潤再往上鎖', BAR, `🧱 新止損　${fp(s.stop)}`, `💰 已鎖住　+${lockR.toFixed(2)}R（約 ${uTxt(lockR)}）`, BAR, `👉 到交易所把止損改到 ${fp(s.stop)}，讓利潤繼續跑`, SHORT_NOTE], { sym: s.sym, noLink: true }); } }
    }
  }
  return changed;
}

// ==== 策略②（訊號策略，短線）：1H 收盤 Supertrend 翻到 4H 趨勢方向 → 市價進場 → 1H 逐根追蹤 保本／止盈／止損 ====
async function onSignal(market) {
  let changed = false;
  const now = Date.now();
  for (const [sym, m] of Object.entries(market)) {
    if (m.watchOnly && !(m.rank <= cfg.PUSH_N)) continue;   // 100 名以外只觀察，不建單不推播
    if (!m.ltf || m.ltf.length < 220 || !m.htf || m.htf.length < 210) continue;
    const a = SIGNAL.analyze(sym, m.ltf, m.htf);
    if (!a.sig || now - a.sigT > 3600e3) continue;   // 1H 收盤 1 小時內才建單
    const k = `${sym}:signal:${a.sigT}`;
    if (state.signals.some(s => s.k === k)) continue;
    if (state.signals.some(s => s.sym === sym && s.model === 'signal' && isOpen(s))) continue;   // 同一幣一次一筆
    const entry = isFinite(m.price) ? m.price : a.close, o = SIGNAL.open(a.sig, entry, a.risk);
    const sig = { k, sym, model: 'signal', ...o, target: o.tp, rr: SIGNAL.P.rr, createdAt: a.sigT, filledAt: a.sigT, checkedT: a.sigT, status: 'filled' };
    // 訊號一律推播（會員自己挑要做哪筆）；超過同時 5 筆的標 extra：照樣追蹤、推後續，但不列入成績單／實盤表現（回測是同時 5 筆，這樣才能跟回測比）
    const nOpen = state.signals.filter(s => s.model === 'signal' && isOpen(s) && !s.extra).length;
    if (nOpen >= SIGNAL.P.maxOpen) sig.extra = true;
    if (m.watchOnly) Object.assign(sig, { cold: true, extra: true });
    state.signals.push(sig); changed = true;
    await emit('signal', sHead(sym, o.dir), [
      BRAND, BAR,
      `💎 進場　${fp(entry)}`,
      `🧱 止損　${fp(o.stop)}（${pct(o.stop, entry)}）`,
      `🏆 止盈　${fp(o.tp)}（${SIGNAL.P.rr}R）`,
      ...(o.beTrig != null ? [`🔐 到 ${fp(o.beTrig)} → 止損移到 ${fp(o.bePx)}，鎖住本金`] : ['🎯 不移保本，打到止盈或止損就出場']),
      BAR,
      sizeShort(entry, o.stop),
      ...(sig.cold ? [COLD_LINE] : []),
      SHORT_NOTE,
    ], { sym, noLink: true });
  }
  for (const s of state.signals) {
    if (s.model !== 'signal' || s.status !== 'filled') continue;
    const m = market[s.sym]; if (!m || !m.ltf || !m.ltf.length) continue;
    for (const b of m.ltf) {
      if (b.t < s.checkedT) continue;
      s.checkedT = b.t + Q; changed = true;
      const ev = SIGNAL.step(s, b), ex = ev.find(e => e.k === 'exit');
      if (ex) {
        s.status = ex.why === 'win' ? 'win' : ex.why === 'be' ? 'be' : 'loss'; s.R = +ex.R.toFixed(2); s.exit = ex.px; s.closedAt = b.t + Q;
        await emit('result', `${sHead(s.sym, s.dir)}｜${{ win: `🏆 止盈出場 +${s.R}R`, be: '🔐 保本出場 0R', loss: `🧱 止損出場 ${s.R}R` }[s.status]}`,
          exitLines(s, ex.px), { sym: s.sym, noLink: true });
        break;
      }
      if (ev.some(e => e.k === 'be')) await emit('result', `${sHead(s.sym, s.dir)}｜🔐 止損移到開倉價`, ['🏮 聚寶盆｜本金鎖住了', BAR, `🧱 新止損　${fp(s.stop)}（開倉價＋手續費）`, `🏆 止盈　　${fp(s.tp)}（不變）`, `💰 已賺到　+${(SIGNAL.P.beAt * SIGNAL.P.rr).toFixed(1)}R`, BAR, `👉 到交易所把止損改到 ${fp(s.stop)}，之後最差打平`, SHORT_NOTE], { sym: s.sym, noLink: true });
    }
  }
  return changed;
}

// 還在追蹤中的幣（就算掉出成交量排名也要繼續抓）
const openSymbols = () => [...new Set(state.signals.filter(s => s.status === 'pending' || s.status === 'filled').map(s => s.sym))];

// ==== 實盤成績單：扣成本後的 R（來回手續費 0.05%×2＋資金費率每 8 小時 0.01%，跟回測同一套算法） ====
const COST = { fee: 0.0005, fund: 0.0001 };
// 回測基準與停用線（停用線＝回測最大回撤的 1.2 倍）
const BENCH = {
  trend: { name: '趨勢策略', exp: 0.078, dd: -32.8, stop: -39, src: 'OKX 56 幣、2025/1～2026/10、不限筆數' },
  signal: { name: '訊號策略', exp: 0.020, dd: -44, stop: -53, src: '1:1 不移保本，OKX 前 60 幣、2025/1～2026/12、同時 5 筆、已扣手續費＋資金費率' },
};
function costR(s) {
  const risk = s.risk || Math.abs(s.entry - (s.stop0 ?? s.stop)); if (!(risk > 0)) return 0;
  const holdH = Math.max(0, ((s.closedAt || Date.now()) - (s.filledAt || s.createdAt)) / 3600e3);
  return (2 * COST.fee * s.entry + COST.fund * (holdH / 8) * s.entry) / risk;
}
function perf() {
  const done = state.signals.filter(s => (s.model === 'trend' || s.model === 'signal') && !s.extra && ['win', 'loss', 'be'].includes(s.status) && s.closedAt).sort((a, b) => a.closedAt - b.closedAt);
  const one = list => {
    let cum = 0, peak = 0, maxDD = 0, streak = 0, maxStreak = 0, win = 0, loss = 0, hold = 0, gross = 0, cost = 0; const curve = [];
    for (const s of list) { const c = costR(s), net = s.R - c; gross += s.R; cost += c; cum += net; peak = Math.max(peak, cum); maxDD = Math.min(maxDD, cum - peak);
      streak = net < 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); if (net > 0) win += net; else loss += net;
      hold += ((s.closedAt - (s.filledAt || s.createdAt)) / 3600e3); curve.push([s.closedAt, +cum.toFixed(3)]); }
    const n = list.length;
    return { n, net: +cum.toFixed(2), gross: +gross.toFixed(2), cost: +cost.toFixed(2), exp: n ? +(cum / n).toFixed(3) : null, winRate: n ? list.filter(s => s.R - costR(s) > 0).length / n : null,
      pf: loss < 0 ? +(win / -loss).toFixed(2) : (win > 0 ? null : null), maxDD: +maxDD.toFixed(2), curDD: +(cum - peak).toFixed(2), maxStreak, avgHold: n ? +(hold / n).toFixed(1) : null, since: n ? list[0].filledAt || list[0].createdAt : null,
      curve: curve.length > 400 ? curve.filter((_, i) => i % Math.ceil(curve.length / 400) === 0 || i === curve.length - 1) : curve };
  };
  const out = { cost: COST, models: {} };
  for (const m of ['trend', 'signal']) {
    const x = one(done.filter(s => s.model === m)), b = BENCH[m];
    x.bench = b; x.open = state.signals.filter(s => s.model === m && !s.extra && s.status === 'filled').length;
    x.lamp = x.maxDD <= b.stop ? 'red' : x.n < 30 ? 'grey' : x.exp < 0 ? 'yellow' : 'green';
    x.lampTxt = { red: `回撤 ${x.maxDD}R 已超過停用線 ${b.stop}R，建議暫停這個策略並檢查`, grey: `樣本不足（${x.n}/30 筆），還不能下結論`, yellow: `扣成本後每筆期望值為負（回測是 +${b.exp}R），持續觀察`, green: '表現在回測預期範圍內' }[x.lamp];
    out.models[m] = x;
  }
  out.all = one(done);
  return out;
}

// 公開帳本：只有已結束的單（不含持倉中，不洩漏還能進場的訊號），給每天自動備份到 GitHub 用
function ledger() {
  return state.signals.filter(s => (s.model === 'trend' || s.model === 'signal') && !s.extra && ['win', 'loss', 'be'].includes(s.status) && s.closedAt)
    .sort((a, b) => a.closedAt - b.closedAt)
    .map(s => ({ k: s.k, model: s.model, sym: s.sym, dir: s.dir, entry: s.entry, stop0: s.stop0 ?? null, tp: s.tp ?? s.tp1 ?? null, exit: s.exit ?? null, R: s.R, netR: +(s.R - costR(s)).toFixed(3), status: s.status,
      signalAt: new Date(s.createdAt).toISOString(), filledAt: new Date(s.filledAt || s.createdAt).toISOString(), closedAt: new Date(s.closedAt).toISOString() }));
}

function stats(all = false) {
  const done = state.signals.filter(s => !s.extra && ['win', 'loss', 'be', 'tp1'].includes(s.status));
  const byModel = (() => { const m = {}; for (const s of done) { const g = s.model === 'trend' ? '趨勢策略' : s.model === 'signal' ? '訊號策略' : 'SMC'; (m[g] ||= []).push(s); } return Object.entries(m).map(([g, a]) => ({ g, n: a.length, winRate: a.filter(s => s.R > 0).length / a.length, R: +a.reduce((x, s) => x + s.R, 0).toFixed(2) })); })();
  const wins = done.filter(s => s.R > 0);
  const sumR = a => +a.reduce((x, s) => x + s.R, 0).toFixed(2);
  const group = (key) => {
    const m = {};
    for (const s of done) { const g = key(s); (m[g] ||= []).push(s); }
    return Object.entries(m).map(([g, a]) => ({ g, n: a.length, winRate: a.filter(s => s.R > 0).length / a.length, R: sumR(a) })).sort((a, b) => b.n - a.n);
  };
  const count = st => state.signals.filter(s => s.status === st).length;
  return {
    total: state.signals.length, resolved: done.length,
    winRate: done.length ? wins.length / done.length : null,
    avgR: done.length ? +(sumR(done) / done.length).toFixed(2) : null, totalR: sumR(done),
    pending: count('pending'), filled: count('filled'), be: count('be'), missed: count('missed'), expired: count('expired'),
    byModel, openTrend: state.signals.filter(s => s.model === 'trend' && s.status === 'filled').length, openSignal: state.signals.filter(s => s.model === 'signal' && s.status === 'filled').length, skipped: count('skipped'),
    byDir: group(s => (s.dir > 0 ? '做多' : '做空')), byZone: group(s => (s.zone === 'fvg' ? 'FVG 進場' : 'OB 進場')), byGrade: group(s => s.grade ? `${s.grade}（${{ S: '70+', A: '55–69', B: '40–54', C: '<40' }[s.grade]} 分）` : '舊訊號（無分數）'), bySym: group(s => s.sym).slice(0, 10),
    perf: perf(),
    recent: (all ? state.signals : state.signals.slice(-60)).slice().reverse(),
  };
}

module.exports = { state, init, onScan, emit, stats, openSymbols, setSettings, DEFAULT_SETTINGS, perf, watchdog, ledger };
