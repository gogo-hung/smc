// 高低點判斷趨勢（不用指標）＋ 15M／30M／1H 找 SMC 進場＋威廉指標（使用者的做法）
// 趨勢（1H，擺動點左右各 3 根確認）：
//   HL ＝ 最近兩個高點一個比一個高、最近兩個低點也一個比一個高 → 多頭；兩個都越來越低 → 空頭；其他＝盤整不做
//   BOS ＝ 收盤突破最近確認的擺動高點 → 多頭，跌破最近擺動低點 → 空頭（維持到反向突破）
// 進場週期 15M／30M／1H：在該週期找順勢推動段（BOS）→ FVG 或 OB 中線在斐波 0.5 以下（做空相反）
//   威廉 %R(14)（進場週期）：none 不看（對照）、os 價格回到區塊時前一根已在超賣（−80 以下）才掛單成交、cross 區塊內 %R 從超賣拉回 → 下一根市價
//   沒有威廉確認的版本：掛單在區塊上緣
// 止損：FVG → 推動起點外 0.1ATR；OB → OB 下緣外 0.3ATR（前一輪回測最好的放法）
// 停利：leg ＝ 推動終點（進場週期的高點）；h1 ＝ 1H 最近的擺動高點（做空是低點），至少 1.5R；r3 ＝ 3R＋1.8R 保本；r2 ＝ 2R＋1R 保本
// 最多抱：15M 24 小時、30M 48 小時、1H 72 小時；同時最多 5 筆；手續費、資金費率同前；打亂對照用打亂順序的 15M K 線
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const { atr, hiN, loN } = require('./intraday2');
const { capN } = require('./smcdiag');
const M15 = 900e3, H = 3600e3, FUND = 0.0001, CAP = 5, PIV = 3, TAKER = 0.0005, MAKER = 0.0002;
const TF = { m15: { ms: M15, life: 64, max: 96 }, m30: { ms: 2 * M15, life: 48, max: 96 }, h1: { ms: H, life: 48, max: 72 } };
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `mstruct-${EXCHANGE}${TAG}.md`);
const willr = (b, n = 14) => { const hh = hiN(b, n), ll = loN(b, n); return b.map((x, i) => hh[i] - ll[i] > 0 ? (hh[i] - x.c) / (hh[i] - ll[i]) * -100 : NaN); };
const agg = (b, ms) => { const m = new Map(); for (const x of b) { const k = Math.floor(x.t / ms) * ms, g = m.get(k); if (!g) m.set(k, { t: k, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v }); else { g.h = Math.max(g.h, x.h); g.l = Math.min(g.l, x.l); g.c = x.c; g.v += x.v; } } return [...m.values()]; };
function rnd32(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function shuffle15(b, seed) { const r = rnd32(seed), rel = b.map((x, i) => ({ g: i ? x.o / b[i - 1].c : 1, c: x.c / x.o, h: x.h / x.o, l: x.l / x.o, v: x.v }));
  for (let i = rel.length - 1; i > 1; i--) { const j = 1 + Math.floor(r() * i); [rel[i], rel[j]] = [rel[j], rel[i]]; }
  let pc = b[0].o; return b.map((x, i) => { const q = rel[i], o = i ? pc * q.g : x.o, y = { t: x.t, o, c: o * q.c, h: o * q.h, l: o * q.l, v: q.v }; pc = y.c; return y; }); }

// 擺動點（左右 PIV 根），回傳每根收盤時「已確認」的擺動點清單事件
function pivots(b) { const ev = []; for (let i = 2 * PIV; i < b.length; i++) { const p = i - PIV; let ph = true, pl = true;
  for (let k = 1; k <= PIV; k++) { if (!(b[p].h > b[p - k].h && b[p].h >= b[p + k].h)) ph = false; if (!(b[p].l < b[p - k].l && b[p].l <= b[p + k].l)) pl = false; }
  if (ph) ev.push({ i, p, type: 'H', v: b[p].h }); if (pl) ev.push({ i, p, type: 'L', v: b[p].l }); } return ev; }
// 1H 趨勢序列：tr[i]＝第 i 根 1H 收盤時的趨勢；swH[i]／swL[i]＝當時最近確認的擺動高／低點
function trend1h(h1, mode) {
  const ev = pivots(h1), tr = new Array(h1.length).fill(0), swH = new Array(h1.length).fill(NaN), swL = new Array(h1.length).fill(NaN);
  const Hs = [], Ls = []; let e = 0, st = 0;
  for (let i = 0; i < h1.length; i++) {
    while (e < ev.length && ev[e].i === i) { (ev[e].type === 'H' ? Hs : Ls).push(ev[e].v); e++; }
    const lh = Hs.at(-1), ll = Ls.at(-1);
    if (mode === 'HL') { if (Hs.length >= 2 && Ls.length >= 2) st = lh > Hs.at(-2) && ll > Ls.at(-2) ? 1 : lh < Hs.at(-2) && ll < Ls.at(-2) ? -1 : 0; }
    else { if (lh != null && h1[i].c > lh) st = 1; else if (ll != null && h1[i].c < ll) st = -1; }
    tr[i] = st; swH[i] = lh ?? NaN; swL[i] = ll ?? NaN;
  }
  return { tr, swH, swL };
}
function legs(b, ms, T, h1) {
  const A = atr(b), out = [], PH = [], PL = []; let j1 = -1;
  const isPH = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].h > b[p - k].h && b[p].h >= b[p + k].h)) return false; return true; };
  const isPL = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].l < b[p - k].l && b[p].l <= b[p + k].l)) return false; return true; };
  for (let i = 2 * PIV + 20; i < b.length; i++) {
    const p = i - PIV, confT = b[i].t + ms;
    while (j1 + 1 < h1.length && h1[j1 + 1].t + H <= confT) j1++;     // 最近一根已收完的 1H
    const t = j1 < 0 ? 0 : T.tr[j1];
    for (const dir of [1, -1]) {
      if (!(dir > 0 ? isPH(p) : isPL(p))) continue;
      (dir > 0 ? PH : PL).push(p);
      const opp = dir > 0 ? PL : PH, same = dir > 0 ? PH : PL;
      let a = null; for (let k = opp.length - 1; k >= 0; k--) if (opp[k] < p) { a = opp[k]; break; } if (a == null) continue;
      let prev = null; for (let k = same.length - 1; k >= 0; k--) if (same[k] < a) { prev = same[k]; break; } if (prev == null) continue;
      if (t !== dir || !(dir > 0 ? b[p].h > b[prev].h : b[p].l < b[prev].l)) continue;
      const lo = dir > 0 ? b[a].l : b[p].l, hi = dir > 0 ? b[p].h : b[a].h, zs = [];
      for (let k = a + 2; k <= p; k++) {
        if (dir > 0 && b[k].l > b[k - 2].h) zs.push({ kind: 'FVG', lo: b[k - 2].h, hi: b[k].l });
        if (dir < 0 && b[k].h < b[k - 2].l) zs.push({ kind: 'FVG', lo: b[k].h, hi: b[k - 2].l });
      }
      for (let k = a + 1; k >= Math.max(0, a - 3); k--) if (dir > 0 ? b[k].c < b[k].o : b[k].c > b[k].o) { zs.push({ kind: 'OB', lo: b[k].l, hi: b[k].h }); break; }
      const half = dir > 0 ? hi - 0.5 * (hi - lo) : lo + 0.5 * (hi - lo), ok = zs.filter(z => dir > 0 ? (z.lo + z.hi) / 2 <= half : (z.lo + z.hi) / 2 >= half);
      if (ok.length) out.push({ dir, confT, lo, hi, half, zs: ok, atr: A[p], h1T: j1 < 0 ? NaN : (dir > 0 ? T.swH[j1] : T.swL[j1]) });
    }
  }
  return out;
}
function run(b, ms, L, cfg) {
  const A = atr(b), w = willr(b), out = [], tf = Object.values(TF).find(x => x.ms === ms); let busyT = 0, k0 = 0;
  for (const g of L) {
    if (g.confT < busyT) continue;
    const cand = g.zs.filter(z => z.kind === cfg.kind); if (!cand.length) continue;
    const dir = g.dir, z = cand.sort((x, y) => dir > 0 ? y.hi - x.hi : x.lo - y.lo)[0];
    while (k0 < b.length && b[k0].t < g.confT) k0++;
    const end = Math.min(b.length - 2, k0 + tf.life), lim = cfg.wr === 'cross' ? null : (dir > 0 ? z.hi : z.lo);
    let ent = null, ei = -1;
    for (let j = k0; j <= end; j++) {
      const x = b[j];
      if (lim != null && (dir > 0 ? x.l <= lim : x.h >= lim)) {
        if (cfg.wr === 'os' && !(dir > 0 ? w[j - 1] <= -80 : w[j - 1] >= -20)) break;   // 回到區塊時，前一根還沒超賣 → 這段不做
        ent = dir > 0 ? Math.min(x.o, lim) : Math.max(x.o, lim); ei = j; break;
      }
      if (dir > 0 ? x.l <= g.lo : x.h >= g.hi) break;
      if (lim == null) {
        const inZ = dir > 0 ? x.l <= z.hi && x.l <= g.half : x.h >= z.lo && x.h >= g.half;
        const crossed = dir > 0 ? w[j - 1] < -80 && w[j] >= -80 : w[j - 1] > -20 && w[j] <= -20;
        if (inZ && crossed && (dir > 0 ? x.c > z.lo : x.c < z.hi)) { ent = b[j + 1].o; ei = j + 1; break; }
        if (inZ && (dir > 0 ? x.c < z.lo : x.c > z.hi)) break;   // 收破區塊：放棄
      }
    }
    if (ent == null) continue;
    const a1 = A[ei - 1];
    const stop = cfg.kind === 'FVG' ? (dir > 0 ? g.lo - 0.1 * g.atr : g.hi + 0.1 * g.atr) : (dir > 0 ? z.lo - 0.3 * a1 : z.hi + 0.3 * a1);
    const risk = dir * (ent - stop); if (!(risk > 0) || risk / ent < 0.002) continue;
    let tp;
    if (cfg.tp === 'leg') tp = dir > 0 ? g.hi : g.lo;
    else if (cfg.tp === 'h1') { const h = g.h1T; tp = isFinite(h) && dir * (h - ent) > 0 ? h : (dir > 0 ? g.hi : g.lo); }
    else tp = ent + dir * (cfg.tp === 'r2' ? 2 : 3) * risk;
    if ((cfg.tp === 'leg' || cfg.tp === 'h1') && dir * (tp - ent) / risk < 1.5) continue;
    const beR = cfg.tp === 'r2' ? 1 : cfg.tp === 'r3' ? 1.8 : null, beT = beR ? ent + dir * beR * risk : null, feeIn = lim == null ? TAKER : MAKER;
    let st = stop, exitPx = null, why = '', j;
    const last = Math.min(b.length - 1, ei + tf.max);
    for (j = ei; j <= last; j++) {
      const x = b[j], hit = px => dir > 0 ? x.h >= px : x.l <= px;
      if (dir > 0 ? x.l <= st : x.h >= st) { exitPx = st; why = st === stop ? 'SL' : 'BE'; break; }
      if (j === ei && lim != null) continue;
      if (hit(tp)) { exitPx = tp; why = 'TP'; break; }
      if (beT != null && hit(beT)) st = ent + dir * ent * (feeIn + TAKER) * 1.05;
    }
    if (exitPx == null) { j = last; exitPx = b[last].c; why = 'TIME'; }
    const hrs = (b[j].t + ms - b[ei].t) / H, R = dir * (exitPx - ent) / risk - (ent * (feeIn + (why === 'TP' ? MAKER : TAKER)) + FUND * hrs / 8 * ent) / risk;
    out.push({ inT: b[ei].t, t: b[j].t + ms, R, why, hrs, rr: dir * (tp - ent) / risk });
    busyT = b[j].t + ms;
  }
  return out;
}

function build(m15) {   // 從 15M 合成 30M、1H
  const B = { m15, m30: agg(m15, 2 * M15), h1: agg(m15, H) };
  return B;
}
(async () => {
  const data = await load();
  const syms = Object.keys(data).slice(0, +process.env.TOPN || 60).filter(s => data[s].m15 && data[s].m15.length > 20000);
  const t0 = process.env.T0 ? Date.parse(process.env.T0) : Date.UTC(2025, 0, 1), Y0 = new Date(t0).getUTCFullYear(), HALVES = [Y0 + '上', Y0 + '下', (Y0 + 1) + '上', (Y0 + 1) + '下'];
  const prep = m15of => { const P = {}; for (const s of syms) { const B = build(m15of(s)), T = { HL: trend1h(B.h1, 'HL'), BOS: trend1h(B.h1, 'BOS') }, Lg = {};
    for (const tm of ['HL', 'BOS']) for (const tf of Object.keys(TF)) Lg[tm + tf] = legs(B[tf], TF[tf].ms, T[tm], B.h1); P[s] = { B, Lg }; } return P; };
  const REAL = prep(s => data[s].m15);
  console.log('真實資料準備好');
  const PLC = [1, 2].map(k => prep(s => shuffle15(data[s].m15, k * 7919 + s.length)));
  console.log('打亂資料準備好');
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0), p = x => (x * 100).toFixed(0) + '%';
  const TMN = { HL: '高低點排列（HH＋HL）', BOS: '結構突破（收盤破前高／前低）' }, WRN = { none: '不看威廉（掛區塊上緣）', os: '回到區塊時已超賣（掛單）', cross: '區塊內 %R 從超賣拉回（市價）' }, TPN = { leg: '推動終點', h1: '1H 前高／前低', r3: '3R＋1.8R 保本', r2: '2R＋1R 保本' };
  let md = `# 高低點判斷趨勢＋15M／30M／1H 找 SMC 進場＋威廉（${EXCHANGE}，${syms.length} 幣，${new Date(t0).toISOString().slice(0, 10)} 起）\n\n趨勢只看 1H 擺動高低點（左右各 ${PIV} 根確認），不用任何指標。⭐＝4 個半年都賺，而且比打亂 K 線好 0.05R 以上。\n\n`;
  md += `| 趨勢 | 進場週期 | 區塊 | 威廉 | 停利 | 筆數 | 勝率 | 平均盈虧比 | 抱單中位數 | 平均每筆 | 打亂對照 | 真實−打亂 | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|---|---|---|---|---|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
  const rows = [];
  for (const tm of ['HL', 'BOS']) for (const tf of Object.keys(TF)) for (const kind of ['FVG', 'OB']) for (const wr of Object.keys(WRN)) for (const tp of Object.keys(TPN)) {
    const cfg = { kind, wr, tp }, go = P => { let all = []; for (const s of syms) all = all.concat(run(P[s].B[tf], TF[tf].ms, P[s].Lg[tm + tf], cfg)); return capN(all.filter(r => r.inT >= t0), CAP).sort((a, b) => a.t - b.t); };
    const q = go(REAL); if (q.length < 20) { md += `| ${TMN[tm]} | ${tf.toUpperCase()} | ${kind} | ${WRN[wr]} | ${TPN[tp]} | ${q.length} | 太少 |\n`; continue; }
    let e = 0, pk = 0, dd = 0; const half = {}; for (const r of q) { e += r.R; pk = Math.max(pk, e); dd = Math.min(dd, e - pk); const dt = new Date(r.t), k = dt.getUTCFullYear() + (dt.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; }
    const pl = PLC.map(P => { const q2 = go(P); return q2.reduce((x, r) => x + r.R, 0) / (q2.length || 1); }).reduce((a, x) => a + x, 0) / 2;
    const avg = e / q.length, edge = avg - pl, ok = HALVES.every(h => (half[h] || 0) > 0) && edge > 0.05, win = q.filter(r => r.R > 0.05).length / q.length;
    const hrs = q.map(r => r.hrs).sort((a, b) => a - b)[q.length >> 1], rr = q.reduce((a, r) => a + r.rr, 0) / q.length;
    rows.push({ tm, tf, kind, wr, tp, n: q.length, e, dd, avg, pl, edge, ok, win });
    md += `| ${TMN[tm]} | ${tf.toUpperCase()} | ${kind} | ${WRN[wr]} | ${TPN[tp]} | ${q.length} | ${p(win)} | ${rr.toFixed(1)} | ${hrs.toFixed(1)}h | ${(avg >= 0 ? '+' : '') + avg.toFixed(3)} | ${pl.toFixed(3)} | ${(edge >= 0 ? '+' : '') + edge.toFixed(3)} | ${HALVES.map(h => f(half[h] || 0)).join(' | ')} | ${f(e)} | ${dd.toFixed(0)} | ${ok ? '⭐' : ''} |\n`;
  }
  console.log('矩陣跑完');
  const top = [...rows].sort((a, b) => b.edge - a.edge);
  md += `\n## 每個半年都賺＋比打亂好 0.05R 以上（⭐）\n\n${rows.filter(r => r.ok).sort((a, b) => b.avg - a.avg).map(r => `- ${TMN[r.tm]}｜${r.tf.toUpperCase()}｜${r.kind}｜${WRN[r.wr]}｜${TPN[r.tp]}：${r.n} 筆、勝率 ${p(r.win)}、每筆 ${r.avg.toFixed(3)}R（打亂 ${r.pl.toFixed(3)}）、合計 ${f(r.e)}R、回撤 ${r.dd.toFixed(0)}R`).join('\n') || '（沒有）'}\n`;
  md += `\n## 真實優勢前 10 名\n\n${top.slice(0, 10).map(r => `- ${TMN[r.tm]}｜${r.tf.toUpperCase()}｜${r.kind}｜${WRN[r.wr]}｜${TPN[r.tp]}：每筆 ${r.avg.toFixed(3)}R（打亂 ${r.pl.toFixed(3)}）、勝率 ${p(r.win)}、合計 ${f(r.e)}R${r.ok ? ' ⭐' : ''}`).join('\n')}\n`;
  // 各因素平均：同其他條件下，換一個條件平均每筆差多少
  md += `\n## 各條件平均（所有組合的平均每筆 R／真實−打亂）\n\n`;
  for (const [key, names] of [['tm', TMN], ['tf', { m15: '15M', m30: '30M', h1: '1H' }], ['kind', { FVG: 'FVG', OB: 'OB' }], ['wr', WRN], ['tp', TPN]]) {
    md += `- ${Object.entries(names).map(([k, n]) => { const r = rows.filter(x => x[key] === k); return `${n}：${(r.reduce((a, x) => a + x.avg, 0) / (r.length || 1)).toFixed(3)}／${(r.reduce((a, x) => a + x.edge, 0) / (r.length || 1)).toFixed(3)}`; }).join('｜')}\n`;
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
