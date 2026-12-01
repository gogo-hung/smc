// SMC＋斐波（＋威廉）診斷：找出「輸在哪裡」，再測幾個針對性的改法
// 第 1 部分：基準做法（1H 推動段、碰區塊收盤後市價進場、止損在推動起點外、止盈 2R＋1R 保本）每一筆都記下特徵，分組看勝率和平均 R
// 第 2 部分：改法矩陣 推動段週期 {1H, 4H} × 進場 {市價, 掛區塊上緣, 掛區塊中線, 掛斐波 0.618} × 止損 {推動起點, 區塊外, 1.5ATR} × 出場 {推動終點, 2R, 3R}
// 手續費：市價進場 0.05%、掛單進場 0.02%；止盈用掛單 0.02%、止損／時間到用市價 0.05%；資金費率每 8h 0.01%；同時最多 5 筆
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const { atr, trendSeries, aligner, hiN, loN } = require('./intraday2');
const H = 3600e3, H4 = 4 * H, FUND = 0.0001, CAP = 5, PIV = 3, TAKER = 0.0005, MAKER = 0.0002;
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `smcdiag-${EXCHANGE}${TAG}.md`);
const willr = (b, n = 14) => { const hh = hiN(b, n), ll = loN(b, n); return b.map((x, i) => hh[i] - ll[i] > 0 ? (hh[i] - x.c) / (hh[i] - ll[i]) * -100 : NaN); };

// ---------- 推動段（tf＝'h1' 或 'h4'）----------
function legs(d, tf) {
  const b = tf === 'h1' ? d.ltf : d.htf, step = tf === 'h1' ? H : H4, n = b.length, A = atr(b), tr = trendSeries(d.htf), al = aligner(d.htf, H4), out = [];
  const isPH = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].h > b[p - k].h && b[p].h >= b[p + k].h)) return false; return true; };
  const isPL = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].l < b[p - k].l && b[p].l <= b[p + k].l)) return false; return true; };
  let lastPH = [], lastPL = [];
  for (let i = 220; i < n; i++) {
    const p = i - PIV, confT = b[i].t + step, j4 = tf === 'h1' ? al(confT) : i, t = j4 < 0 ? 0 : tr[j4];
    for (const dir of [1, -1]) {
      if (!(dir > 0 ? isPH(p) : isPL(p))) continue;
      (dir > 0 ? lastPH : lastPL).push(p);
      const opp = dir > 0 ? lastPL : lastPH, same = dir > 0 ? lastPH : lastPL;
      const a = [...opp].reverse().find(x => x < p); if (a == null) continue;
      const prev = [...same].reverse().find(x => x < a); if (prev == null) continue;
      if (t !== dir || !(dir > 0 ? b[p].h > b[prev].h : b[p].l < b[prev].l)) continue;
      const lo = dir > 0 ? b[a].l : b[p].l, hi = dir > 0 ? b[p].h : b[a].h, zones = [];
      for (let k = a + 2; k <= p; k++) {
        if (dir > 0 && b[k].l > b[k - 2].h) zones.push({ kind: 'FVG', lo: b[k - 2].h, hi: b[k].l });
        if (dir < 0 && b[k].h < b[k - 2].l) zones.push({ kind: 'FVG', lo: b[k].h, hi: b[k - 2].l });
      }
      for (let k = a + 1; k >= Math.max(0, a - 3); k--) if (dir > 0 ? b[k].c < b[k].o : b[k].c > b[k].o) { zones.push({ kind: 'OB', lo: b[k].l, hi: b[k].h }); break; }
      const fib = r => dir > 0 ? hi - r * (hi - lo) : lo + r * (hi - lo), half = fib(0.5);
      const zs = zones.filter(z => dir > 0 ? (z.lo + z.hi) / 2 <= half : (z.lo + z.hi) / 2 >= half);
      if (!zs.length) continue;
      // 最靠近 0.5 的區塊（價格最先碰到的那個）
      zs.sort((x, y) => dir > 0 ? y.hi - x.hi : x.lo - y.lo);
      out.push({ dir, tf, confT, lo, hi, fib, zone: zs[0], zones: zs, atr: A[p], size: (hi - lo) / A[p], life: tf === 'h1' ? 48 : 120 });
    }
  }
  return out;
}

// ---------- 進場＋模擬（全部用 1H K 線跑）----------
// entry：'mkt' 碰區塊那根收盤後下一根市價；'top' 掛區塊靠近價格那一邊；'mid' 掛區塊中線；'f618' 掛斐波 0.618
// stopMode：'leg' 推動起點外 0.1ATR；'zone' 區塊另一邊外 0.1ATR；'atr' 進場價 1.5×ATR(1H)
// exit：'leg' 推動終點（至少 1.5R）；'r2' 2R＋1R 保本；'r3' 3R＋1.8R 保本
function run(d, L, cfg, rec) {
  const b = d.ltf, A1 = atr(b), w = willr(b), out = []; let busyT = 0, k0 = 0;
  for (const g of L) {
    if (g.confT < busyT) continue;
    while (k0 < b.length && b[k0].t < g.confT) k0++;
    const dir = g.dir, z = g.zone, half = g.fib(0.5), end = Math.min(b.length - 1, k0 + g.life);
    const lim = cfg.entry === 'top' ? (dir > 0 ? z.hi : z.lo) : cfg.entry === 'mid' ? (z.lo + z.hi) / 2 : cfg.entry === 'f618' ? g.fib(0.618) : null;
    let ent = null, ei = -1;
    for (let j = k0; j <= end; j++) {
      const x = b[j];
      if (lim != null && (dir > 0 ? x.l <= lim : x.h >= lim)) { ent = dir > 0 ? Math.min(x.o, lim) : Math.max(x.o, lim); ei = j; break; }   // 掛單先成交（同一根再跌破起點＝成交後被止損）
      if (dir > 0 ? x.l <= g.lo : x.h >= g.hi) break;                                  // 起點被破：作廢
      if (lim == null) {                                                               // 市價：碰區塊＋過 0.5 那根收完，下一根開盤
        const touch = (dir > 0 ? x.l <= z.hi && x.l <= half : x.h >= z.lo && x.h >= half);
        if (touch && j + 1 < b.length) { if (cfg.wr && !(dir > 0 ? w[j] <= -80 : w[j] >= -20)) break; ent = b[j + 1].o; ei = j + 1; break; }
      }
    }
    if (ent == null) continue;
    const a1 = A1[ei - 1];   // 進場前最後一根已收完的 ATR（成交那根還沒收完，不能用）
    const stop = cfg.stop === 'leg' ? (dir > 0 ? g.lo - 0.1 * g.atr : g.hi + 0.1 * g.atr) : cfg.stop === 'zone' ? (dir > 0 ? z.lo - 0.1 * a1 : z.hi + 0.1 * a1) : ent - dir * 1.5 * a1;
    const risk = dir * (ent - stop); if (!(risk > 0) || risk / ent < 0.002) continue;
    const tp = cfg.exit === 'leg' ? (dir > 0 ? g.hi : g.lo) : ent + dir * (cfg.exit === 'r2' ? 2 : 3) * risk;
    if (cfg.exit === 'leg' && dir * (tp - ent) / risk < 1.5) continue;
    const beR = cfg.exit === 'r2' ? 1 : cfg.exit === 'r3' ? 1.8 : null, beT = beR ? ent + dir * beR * risk : null;
    const feeIn = lim == null ? TAKER : MAKER;
    let st = stop, exitPx = null, why = '', j, mfe = 0, bars = 0;
    const last = Math.min(b.length - 1, ei + 72);
    for (j = ei; j <= last; j++) {
      const x = b[j], hit = px => dir > 0 ? x.h >= px : x.l <= px;
      if (dir > 0 ? x.l <= st : x.h >= st) { exitPx = st; why = st === stop ? 'SL' : 'BE'; break; }
      if (j === ei && lim != null) continue;   // 掛單成交那根：高低點可能發生在成交前，只檢查止損（保守）
      mfe = Math.max(mfe, dir * ((dir > 0 ? x.h : x.l) - ent) / risk); if (hit(tp)) { exitPx = tp; why = 'TP'; break; }
      if (beT != null && hit(beT)) st = ent + dir * ent * (feeIn + TAKER) * 1.05;
    }
    if (exitPx == null) { j = last; exitPx = b[last].c; why = 'TIME'; }
    bars = j - ei + 1;
    const feeOut = why === 'TP' ? MAKER : TAKER, hrs = bars;
    const R = dir * (exitPx - ent) / risk - (ent * (feeIn + feeOut) + FUND * hrs / 8 * ent) / risk;
    const r = { inT: b[ei].t, t: b[j].t + H, R, why, mfe, bars, dir, stopPct: risk / ent * 100, size: g.size, kind: z.kind, depth: dir * (g.hi * (dir > 0) + g.lo * (dir < 0) - ent) / (g.hi - g.lo), wr: w[Math.max(0, ei - 1)], hour: new Date(b[ei].t).getUTCHours() };
    if (rec) r.btc = rec(b[ei].t);
    out.push(r); busyT = b[j].t + H;
  }
  return out;
}
// 安慰劑：把 1H K 線（每根的漲跌幅＋上下影線比例）順序打亂，重組價格；4H 用打亂後的 1H 合成。波動一樣，但真的走勢結構被破壞
function shuffled(d, seed) {
  let a = seed >>> 0; const rnd = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const b = d.ltf, rel = b.map((x, i) => ({ g: i ? x.o / b[i - 1].c : 1, c: x.c / x.o, h: x.h / x.o, l: x.l / x.o, v: x.v }));
  for (let i = rel.length - 1; i > 1; i--) { const j = 1 + Math.floor(rnd() * i); [rel[i], rel[j]] = [rel[j], rel[i]]; }
  let pc = b[0].o; const ltf = b.map((x, i) => { const r = rel[i], o = i ? pc * r.g : x.o, bar = { t: x.t, o, c: o * r.c, h: o * r.h, l: o * r.l, v: r.v }; pc = bar.c; return bar; });
  const m = new Map(); for (const x of ltf) { const k = Math.floor(x.t / H4) * H4, g = m.get(k); if (!g) m.set(k, { t: k, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v }); else { g.h = Math.max(g.h, x.h); g.l = Math.min(g.l, x.l); g.c = x.c; g.v += x.v; } }
  return { ltf, htf: [...m.values()] };
}
function capN(all, n) { const acc = [], open = []; for (const r of [...all].sort((a, b) => a.inT - b.inT)) { while (open.length && open[0] <= r.inT) open.shift(); if (open.length >= n) continue; acc.push(r); open.push(r.t); open.sort((a, b) => a - b); } return acc; }

module.exports = { shuffled, capN, willr };
if (require.main === module) (async () => {
  const data = await load();
  const syms = Object.keys(data).slice(0, +process.env.TOPN || 60).filter(s => data[s].htf && data[s].htf.length > 400 && data[s].ltf && data[s].ltf.length > 1000);
  const t0 = process.env.T0 ? Date.parse(process.env.T0) : Date.UTC(2025, 0, 1), Y0 = new Date(t0).getUTCFullYear(), HALVES = [Y0 + '上', Y0 + '下', (Y0 + 1) + '上', (Y0 + 1) + '下'];
  const btcTr = data.BTC ? (() => { const tr = trendSeries(data.BTC.htf), al = aligner(data.BTC.htf, H4); return t => { const j = al(t); return j < 0 ? 0 : tr[j]; }; })() : null;
  const L = { h1: {}, h4: {} }; for (const s of syms) { L.h1[s] = legs(data[s], 'h1'); L.h4[s] = legs(data[s], 'h4'); }
  const PB = [1, 2].map(k => { const D = {}, LL = { h1: {}, h4: {} }; for (const s of syms) { D[s] = shuffled(data[s], k * 7919 + s.length); LL.h1[s] = legs(D[s], 'h1'); LL.h4[s] = legs(D[s], 'h4'); } return { D, LL }; });
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0), p = x => (x * 100).toFixed(0) + '%';
  const summ = q => { q = q.sort((a, b) => a.t - b.t); let e = 0, pk = 0, dd = 0; const half = {}; for (const r of q) { e += r.R; pk = Math.max(pk, e); dd = Math.min(dd, e - pk); const dt = new Date(r.t), k = dt.getUTCFullYear() + (dt.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; } return { n: q.length, e, dd, half, win: q.filter(r => r.R > 0.05).length / (q.length || 1) }; };
  let md = `# SMC＋斐波 診斷與改法（${EXCHANGE}，前 ${syms.length} 名，2025-01-01 起）\n\n手續費：市價進場 0.05%、掛單進場 0.02%；止盈掛單 0.02%、止損／時間到市價 0.05%；資金費率每 8h 0.01%；同時最多 5 筆；最多抱 72 小時。\n\n`;

  // ---------- 第 1 部分：診斷 ----------
  for (const [label, cfg] of [['基準：1H 推動段、市價進場、止損推動起點、2R＋1R 保本', { entry: 'mkt', stop: 'leg', exit: 'r2' }], ['基準＋碰區塊時威廉超賣', { entry: 'mkt', stop: 'leg', exit: 'r2', wr: true }]]) {
    let all = []; for (const s of syms) all = all.concat(run(data[s], L.h1[s], cfg, btcTr));
    const q = capN(all.filter(r => r.inT >= t0), CAP), S = summ([...q]);
    md += `## 診斷：${label}\n\n${S.n} 筆、勝率 ${p(S.win)}、平均每筆 ${(S.e / S.n).toFixed(3)}R、合計 ${f(S.e)}R\n\n`;
    const sl = q.filter(r => r.why === 'SL');
    md += `**輸的單長什麼樣（被止損 ${sl.length} 筆）**：進場後 1 根就被打掉 ${p(sl.filter(r => r.bars <= 1).length / sl.length)}、3 根內 ${p(sl.filter(r => r.bars <= 3).length / sl.length)}、6 根內 ${p(sl.filter(r => r.bars <= 6).length / sl.length)}；被止損前曾經賺到 0.5R 的 ${p(sl.filter(r => r.mfe >= 0.5).length / sl.length)}、1R 的 ${p(sl.filter(r => r.mfe >= 1).length / sl.length)}（1R 以後會移保本，所以這種是保本前的回吐）\n\n`;
    md += `**全部單最遠走多遠（MFE）**：到 0.5R ${p(q.filter(r => r.mfe >= 0.5).length / q.length)}、1R ${p(q.filter(r => r.mfe >= 1).length / q.length)}、2R ${p(q.filter(r => r.mfe >= 2).length / q.length)}、3R ${p(q.filter(r => r.mfe >= 3).length / q.length)}；出場：止盈 ${p(q.filter(r => r.why === 'TP').length / q.length)}、保本 ${p(q.filter(r => r.why === 'BE').length / q.length)}、止損 ${p(sl.length / q.length)}、時間到 ${p(q.filter(r => r.why === 'TIME').length / q.length)}\n\n`;
    const groups = [
      ['方向', r => r.dir > 0 ? '做多' : '做空'],
      ['跟 BTC 4H 同方向', r => r.btc === r.dir ? '同方向' : r.btc === -r.dir ? '反方向' : 'BTC 盤整'],
      ['區塊', r => r.kind],
      ['進場時回檔深度（斐波）', r => r.depth < 0.5 ? '<0.5' : r.depth < 0.618 ? '0.5～0.618' : r.depth < 0.79 ? '0.618～0.79' : '>0.79'],
      ['止損距離', r => r.stopPct < 1 ? '<1%' : r.stopPct < 2 ? '1～2%' : r.stopPct < 4 ? '2～4%' : '>4%'],
      ['推動段大小（幾倍 ATR）', r => r.size < 4 ? '<4' : r.size < 8 ? '4～8' : r.size < 15 ? '8～15' : '>15'],
      ['進場時 %R（做空反過來看）', r => { const v = r.dir > 0 ? r.wr : -100 - r.wr; return v <= -95 ? '極度超賣 ≤−95' : v <= -80 ? '超賣 −95～−80' : v <= -50 ? '−80～−50' : '−50 以上'; }],
      ['進場時段（台灣時間）', r => { const h = (r.hour + 8) % 24; return h < 8 ? '00～08' : h < 16 ? '08～16（亞洲）' : h < 21 ? '16～21（歐洲）' : '21～24（美國）'; }],
    ];
    for (const [gn, fn] of groups) {
      const m = {}; for (const r of q) (m[fn(r)] = m[fn(r)] || []).push(r);
      md += `| ${gn} | 筆數 | 勝率 | 平均每筆 | 走到 1R | 3 根內被打掉 |\n|---|---|---|---|---|---|\n`;
      for (const [k, v] of Object.entries(m).sort()) md += `| ${k} | ${v.length} | ${p(v.filter(r => r.R > 0.05).length / v.length)} | ${(v.reduce((a, r) => a + r.R, 0) / v.length).toFixed(3)} | ${p(v.filter(r => r.mfe >= 1).length / v.length)} | ${p(v.filter(r => r.why === 'SL' && r.bars <= 3).length / v.length)} |\n`;
      md += '\n';
    }
  }

  // ---------- 第 2 部分：改法矩陣 ----------
  md += `## 改法比較\n\n「打亂對照」＝同規則跑在打亂順序的 K 線上（2 次平均），代表這個規則「本來就會有」的偏差；**真實 − 打亂** 才是真的優勢。⭐＝4 個半年都賺，而且真實比打亂好 0.05R 以上。\n\n| 推動段 | 進場 | 止損 | 出場 | 筆數 | 勝率 | 平均每筆 | 打亂對照 | 真實−打亂 | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|---|---|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
  const EN = { mkt: '市價（收盤確認）', top: '掛區塊上緣', mid: '掛區塊中線', f618: '掛斐波 0.618' }, ST = { leg: '推動起點外', zone: '區塊外', atr: '1.5ATR' }, EX = { leg: '推動終點', r2: '2R＋1R 保本', r3: '3R＋1.8R 保本' };
  const best = [];
  for (const tf of ['h1', 'h4']) for (const entry of Object.keys(EN)) for (const stop of Object.keys(ST)) for (const exit of Object.keys(EX)) {
    let all = []; for (const s of syms) all = all.concat(run(data[s], L[tf][s], { entry, stop, exit }));
    const q = capN(all.filter(r => r.inT >= t0), CAP); if (q.length < 20) continue; const S = summ(q);
    const plc = PB.map(({ D, LL }) => { let a2 = []; for (const s of syms) a2 = a2.concat(run(D[s], LL[tf][s], { entry, stop, exit })); const q2 = capN(a2.filter(r => r.inT >= t0), CAP); return q2.reduce((x, r) => x + r.R, 0) / (q2.length || 1); }), pl = (plc[0] + plc[1]) / 2, edge = S.e / S.n - pl;
    const ok = HALVES.every(h => (S.half[h] || 0) > 0) && edge > 0.05;
    best.push({ tf, entry, stop, exit, ...S, ok, edge, pl });
    md += `| ${tf.toUpperCase()} | ${EN[entry]} | ${ST[stop]} | ${EX[exit]} | ${S.n} | ${p(S.win)} | ${(S.e / S.n).toFixed(3)} | ${pl.toFixed(3)} | ${(edge >= 0 ? '+' : '') + edge.toFixed(3)} | ${HALVES.map(h => f(S.half[h] || 0)).join(' | ')} | ${f(S.e)} | ${S.dd.toFixed(0)} | ${ok ? '⭐' : ''} |\n`;
  }
  best.sort((a, b) => b.edge - a.edge);
  md += `\n### 真實優勢（真實−打亂）前 10 名\n\n${best.slice(0, 10).map(r => `- ${r.tf.toUpperCase()}｜${EN[r.entry]}｜止損${ST[r.stop]}｜${EX[r.exit]}：${r.n} 筆、勝率 ${p(r.win)}、每筆 ${(r.e / r.n).toFixed(3)}R（打亂 ${r.pl.toFixed(3)}）、合計 ${f(r.e)}R、回撤 ${r.dd.toFixed(0)}R${r.ok ? ' ⭐' : ''}`).join('\n')}\n`;
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
