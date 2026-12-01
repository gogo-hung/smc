// SMC＋獵取流動性＋區塊下緣止損（使用者的做法）
// 共同：4H 順勢 → 1H 推動段（擺動點左右 3 根＋BOS）→ 區塊（FVG 或 OB，分開看）中線在斐波 0.5 以下（做空相反）
// 止損：FVG 進場放 FVG 下緣外、OB 進場放 OB 下緣外（緩衝 0.1 或 0.3×ATR）；對照組＝推動起點外
// 獵取（做多為例，做空相反）：
//   none ＝ 不看獵取，掛單在區塊上緣
//   pre  ＝ 推動前獵取：推動起點那根的低點跌破「前一個擺動低點」再收回上面（掃完賣方流動性才拉上去做 BOS），掛單在區塊上緣
//   pull ＝ 回踩時獵取：回到區塊的那根 1H 刺破前 5 根最低點、收盤收回前 5 根最低點上面、而且沒收破區塊下緣 → 下一根開盤市價進場，止損放在「區塊下緣」和「掃出來的影線低點」比較低的那個外面
// 出場：2R＋1R 保本、3R＋1.8R 保本、推動終點（至少 1.5R）；最多抱 72 小時；同時最多 5 筆
// 手續費：市價進場 0.05%、掛單進場 0.02%；止盈掛單 0.02%、止損／時間到 0.05%；資金費率每 8h 0.01%
// 「打亂對照」：同規則跑在打亂 1H 順序的 K 線上（2 次平均），真實−打亂＝真的優勢
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const { atr, trendSeries, aligner, loN, hiN } = require('./intraday2');
const { shuffled, capN } = require('./smcdiag');
const H = 3600e3, H4 = 4 * H, FUND = 0.0001, CAP = 5, PIV = 3, TAKER = 0.0005, MAKER = 0.0002, LIFE = 48;
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `smcsweep-${EXCHANGE}${TAG}.md`);

function legs(d) {
  const b = d.ltf, n = b.length, A = atr(b), tr = trendSeries(d.htf), al = aligner(d.htf, H4), out = [];
  const isPH = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].h > b[p - k].h && b[p].h >= b[p + k].h)) return false; return true; };
  const isPL = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].l < b[p - k].l && b[p].l <= b[p + k].l)) return false; return true; };
  const PH = [], PL = [];
  for (let i = 220; i < n; i++) {
    const p = i - PIV, confT = b[i].t + H, j4 = al(confT), t = j4 < 0 ? 0 : tr[j4];
    for (const dir of [1, -1]) {
      if (!(dir > 0 ? isPH(p) : isPL(p))) continue;
      (dir > 0 ? PH : PL).push(p);
      const opp = dir > 0 ? PL : PH, same = dir > 0 ? PH : PL;
      let ai = -1; for (let k = opp.length - 1; k >= 0; k--) if (opp[k] < p) { ai = k; break; } if (ai < 0) continue; const a = opp[ai];
      let prev = null; for (let k = same.length - 1; k >= 0; k--) if (same[k] < a) { prev = same[k]; break; } if (prev == null) continue;
      if (t !== dir || !(dir > 0 ? b[p].h > b[prev].h : b[p].l < b[prev].l)) continue;
      // 推動前獵取：起點 a 跌破前一個同類擺動點（opp[ai-1]），而且 a 那根收盤收回該點之上（60 根內）
      const pa = ai > 0 ? opp[ai - 1] : null;
      const pre = pa != null && a - pa <= 60 && (dir > 0 ? b[a].l < b[pa].l && b[a].c > b[pa].l : b[a].h > b[pa].h && b[a].c < b[pa].h);
      const lo = dir > 0 ? b[a].l : b[p].l, hi = dir > 0 ? b[p].h : b[a].h, zones = [];
      for (let k = a + 2; k <= p; k++) {
        if (dir > 0 && b[k].l > b[k - 2].h) zones.push({ kind: 'FVG', lo: b[k - 2].h, hi: b[k].l });
        if (dir < 0 && b[k].h < b[k - 2].l) zones.push({ kind: 'FVG', lo: b[k].h, hi: b[k - 2].l });
      }
      for (let k = a + 1; k >= Math.max(0, a - 3); k--) if (dir > 0 ? b[k].c < b[k].o : b[k].c > b[k].o) { zones.push({ kind: 'OB', lo: b[k].l, hi: b[k].h }); break; }
      const fib = r => dir > 0 ? hi - r * (hi - lo) : lo + r * (hi - lo), half = fib(0.5);
      const zs = zones.filter(z => dir > 0 ? (z.lo + z.hi) / 2 <= half : (z.lo + z.hi) / 2 >= half);
      if (zs.length) out.push({ dir, confT, lo, hi, fib, zs, atr: A[p], pre });
    }
  }
  return out;
}

function run(d, L, cfg) {
  const b = d.ltf, A1 = atr(b), l5 = loN(b, 5), h5 = hiN(b, 5), out = []; let busyT = 0, k0 = 0;
  for (const g of L) {
    if (g.confT < busyT) continue;
    if (cfg.sweep === 'pre' && !g.pre) continue;
    const cand = g.zs.filter(z => z.kind === cfg.kind); if (!cand.length) continue;
    const dir = g.dir, z = cand.sort((x, y) => dir > 0 ? y.hi - x.hi : x.lo - y.lo)[0], half = g.fib(0.5);
    while (k0 < b.length && b[k0].t < g.confT) k0++;
    const end = Math.min(b.length - 2, k0 + LIFE), lim = cfg.sweep === 'pull' ? null : (dir > 0 ? z.hi : z.lo);
    let ent = null, ei = -1, wick = null;
    for (let j = k0; j <= end; j++) {
      const x = b[j];
      if (lim != null && (dir > 0 ? x.l <= lim : x.h >= lim)) { ent = dir > 0 ? Math.min(x.o, lim) : Math.max(x.o, lim); ei = j; break; }
      if (dir > 0 ? x.l <= g.lo : x.h >= g.hi) break;                         // 推動起點被破：作廢
      if (lim == null) {                                                     // 回踩時獵取
        const inZone = dir > 0 ? x.l <= z.hi && x.l <= half : x.h >= z.lo && x.h >= half;
        const swept = dir > 0 ? x.l < l5[j - 1] && x.c > l5[j - 1] && x.c > z.lo : x.h > h5[j - 1] && x.c < h5[j - 1] && x.c < z.hi;
        if (inZone && swept) { ent = b[j + 1].o; ei = j + 1; wick = dir > 0 ? x.l : x.h; break; }
      }
    }
    if (ent == null) continue;
    const a1 = A1[ei - 1], buf = cfg.stop === 'zone3' ? 0.3 : 0.1;
    let stop = cfg.stop === 'leg' ? (dir > 0 ? g.lo - 0.1 * g.atr : g.hi + 0.1 * g.atr) : (dir > 0 ? z.lo - buf * a1 : z.hi + buf * a1);
    if (wick != null && cfg.stop !== 'leg') stop = dir > 0 ? Math.min(stop, wick - buf * a1) : Math.max(stop, wick + buf * a1);
    const risk = dir * (ent - stop); if (!(risk > 0) || risk / ent < 0.002) continue;
    const tp = cfg.exit === 'leg' ? (dir > 0 ? g.hi : g.lo) : ent + dir * (cfg.exit === 'r2' ? 2 : 3) * risk;
    if (cfg.exit === 'leg' && dir * (tp - ent) / risk < 1.5) continue;
    const beR = cfg.exit === 'r2' ? 1 : cfg.exit === 'r3' ? 1.8 : null, beT = beR ? ent + dir * beR * risk : null, feeIn = lim == null ? TAKER : MAKER;
    let st = stop, exitPx = null, why = '', j, mfe = 0;
    const last = Math.min(b.length - 1, ei + 72);
    for (j = ei; j <= last; j++) {
      const x = b[j], hit = px => dir > 0 ? x.h >= px : x.l <= px;
      if (dir > 0 ? x.l <= st : x.h >= st) { exitPx = st; why = st === stop ? 'SL' : 'BE'; break; }
      if (j === ei && lim != null) continue;   // 掛單成交那根只檢查止損
      mfe = Math.max(mfe, dir * ((dir > 0 ? x.h : x.l) - ent) / risk);
      if (hit(tp)) { exitPx = tp; why = 'TP'; break; }
      if (beT != null && hit(beT)) st = ent + dir * ent * (feeIn + TAKER) * 1.05;
    }
    if (exitPx == null) { j = last; exitPx = b[last].c; why = 'TIME'; }
    const hrs = j - ei + 1, R = dir * (exitPx - ent) / risk - (ent * (feeIn + (why === 'TP' ? MAKER : TAKER)) + FUND * hrs / 8 * ent) / risk;
    out.push({ inT: b[ei].t, t: b[j].t + H, R, why, mfe, bars: hrs, stopPct: risk / ent * 100 });
    busyT = b[j].t + H;
  }
  return out;
}

(async () => {
  const data = await load();
  const syms = Object.keys(data).slice(0, +process.env.TOPN || 60).filter(s => data[s].htf && data[s].htf.length > 400 && data[s].ltf && data[s].ltf.length > 1000);
  const t0 = process.env.T0 ? Date.parse(process.env.T0) : Date.UTC(2025, 0, 1), Y0 = new Date(t0).getUTCFullYear(), HALVES = [Y0 + '上', Y0 + '下', (Y0 + 1) + '上', (Y0 + 1) + '下'];
  const L = {}; for (const s of syms) L[s] = legs(data[s]);
  const PB = [1, 2].map(k => { const D = {}, LL = {}; for (const s of syms) { D[s] = shuffled(data[s], k * 7919 + s.length); LL[s] = legs(D[s]); } return { D, LL }; });
  const nLeg = Object.values(L).reduce((a, x) => a + x.length, 0), nPre = Object.values(L).reduce((a, x) => a + x.filter(g => g.pre).length, 0);
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0), p = x => (x * 100).toFixed(0) + '%';
  const SW = { none: '不看獵取（掛區塊上緣）', pre: '推動前獵取（掛區塊上緣）', pull: '回踩時獵取（收回後市價）' }, ST = { zone: '區塊下緣外 0.1ATR', zone3: '區塊下緣外 0.3ATR', leg: '推動起點外（對照）' }, EX = { r2: '2R＋1R 保本', r3: '3R＋1.8R 保本', leg: '推動終點' };
  let md = `# SMC＋獵取流動性＋區塊下緣止損（${EXCHANGE}，${syms.length} 幣，${new Date(t0).toISOString().slice(0, 10)} 起）\n\n推動段 ${nLeg} 段，其中「推動前有獵取」${nPre} 段（${p(nPre / nLeg)}）。⭐＝4 個半年都賺，而且真實比打亂好 0.05R 以上。\n\n`;
  md += `| 區塊 | 獵取 | 止損 | 出場 | 筆數 | 勝率 | 平均每筆 | 打亂對照 | 真實−打亂 | 止損距離中位數 | 3 根內被打掉 | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|---|---|---|---|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
  const rows = [];
  for (const kind of ['FVG', 'OB']) for (const sweep of Object.keys(SW)) for (const stop of Object.keys(ST)) for (const exit of Object.keys(EX)) {
    const cfg = { kind, sweep, stop, exit };
    let all = []; for (const s of syms) all = all.concat(run(data[s], L[s], cfg));
    const q = capN(all.filter(r => r.inT >= t0), CAP).sort((a, b) => a.t - b.t); if (q.length < 20) { md += `| ${kind} | ${SW[sweep]} | ${ST[stop]} | ${EX[exit]} | ${q.length} | 太少 |\n`; continue; }
    let e = 0, pk = 0, dd = 0; const half = {}; for (const r of q) { e += r.R; pk = Math.max(pk, e); dd = Math.min(dd, e - pk); const dt = new Date(r.t), k = dt.getUTCFullYear() + (dt.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; }
    const plc = PB.map(({ D, LL }) => { let a2 = []; for (const s of syms) a2 = a2.concat(run(D[s], LL[s], cfg)); const q2 = capN(a2.filter(r => r.inT >= t0), CAP); return q2.reduce((x, r) => x + r.R, 0) / (q2.length || 1); }), pl = (plc[0] + plc[1]) / 2;
    const avg = e / q.length, edge = avg - pl, ok = HALVES.every(h => (half[h] || 0) > 0) && edge > 0.05, win = q.filter(r => r.R > 0.05).length / q.length;
    const sp = q.map(r => r.stopPct).sort((a, b) => a - b)[q.length >> 1], fast = q.filter(r => r.why === 'SL' && r.bars <= 3).length / q.length;
    rows.push({ kind, sweep, stop, exit, n: q.length, e, dd, avg, pl, edge, ok, win });
    md += `| ${kind} | ${SW[sweep]} | ${ST[stop]} | ${EX[exit]} | ${q.length} | ${p(win)} | ${(avg >= 0 ? '+' : '') + avg.toFixed(3)} | ${pl.toFixed(3)} | ${(edge >= 0 ? '+' : '') + edge.toFixed(3)} | ${sp.toFixed(2)}% | ${p(fast)} | ${HALVES.map(h => f(half[h] || 0)).join(' | ')} | ${f(e)} | ${dd.toFixed(0)} | ${ok ? '⭐' : ''} |\n`;
    console.log(kind, sweep, stop, exit, q.length, avg.toFixed(3));
  }
  rows.sort((a, b) => b.edge - a.edge);
  md += `\n## 真實優勢（真實−打亂）前 12 名\n\n${rows.slice(0, 12).map(r => `- ${r.kind}｜${SW[r.sweep]}｜止損${ST[r.stop]}｜${EX[r.exit]}：${r.n} 筆、勝率 ${p(r.win)}、每筆 ${r.avg.toFixed(3)}R（打亂 ${r.pl.toFixed(3)}）、合計 ${f(r.e)}R、回撤 ${r.dd.toFixed(0)}R${r.ok ? ' ⭐' : ''}`).join('\n')}\n`;
  md += `\n## 獵取有沒有幫忙（同區塊、同止損、同出場：不看獵取 → 推動前獵取 → 回踩時獵取，平均每筆 R）\n\n`;
  for (const kind of ['FVG', 'OB']) for (const stop of Object.keys(ST)) for (const exit of Object.keys(EX)) { const g = sw => rows.find(r => r.kind === kind && r.sweep === sw && r.stop === stop && r.exit === exit);
    md += `- ${kind}＋${ST[stop]}＋${EX[exit]}：` + Object.keys(SW).map(sw => { const r = g(sw); return r ? `${SW[sw].slice(0, 5)} ${r.avg.toFixed(3)}（${r.n} 筆、${p(r.win)}）` : `${SW[sw].slice(0, 5)} —`; }).join('｜') + '\n'; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
