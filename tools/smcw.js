// SMC＋斐波＋威廉指標進場回測（使用者的做法）
// 做多：4H 大趨勢多頭（EMA50>EMA200 且收盤>EMA50）→ 1H 出現上漲推動（擺動低點 L → 擺動高點 H，而且 H 突破前一個擺動高點＝BOS）
//   → 在這段推動裡找 FVG 或 OB → 價格回到這個區塊，而且區塊在斐波 0.5 以下（便宜區）→ 威廉指標 %R(14) 在超賣（−80 以下）→ 進場
//   止損：L 下面 0.1×ATR；止盈看出場方式；做空完全相反（溢價區、%R −20 以上）
// 沒有偷看未來：擺動點要右邊 3 根收完才確認；訊號那根收盤後下一根開盤進場；同一根同時碰止損止盈算止損
// 每一段推動只做一次；推動出現後 48 根 1H 內沒回來就作廢；價格跌破 L（做空是漲破 H）就作廢
// 同時最多 5 筆、資金費率每 8 小時 0.01%，手續費分市價 0.05%、掛單 0.02% 兩種看
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const { atr, trendSeries, aligner, hiN, loN } = require('./intraday2');
const H = 3600e3, M15 = 900e3, H4 = 4 * H, FUND = 0.0001, CAP = 5, PIV = 3, LIFE = 48;
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `smcw-${EXCHANGE}${TAG}.md`);
const willr = (b, n = 14) => { const hh = hiN(b, n), ll = loN(b, n); return b.map((x, i) => hh[i] - ll[i] > 0 ? (hh[i] - x.c) / (hh[i] - ll[i]) * -100 : NaN); };

// ---------- 找推動段＋區塊（1H） ----------
function legs(d) {
  const b = d.ltf, n = b.length, tr = trendSeries(d.htf), al = aligner(d.htf, H4), A = atr(b), out = [];
  const isPH = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].h > b[p - k].h && b[p].h >= b[p + k].h)) return false; return true; };
  const isPL = p => { for (let k = 1; k <= PIV; k++) if (!(b[p].l < b[p - k].l && b[p].l <= b[p + k].l)) return false; return true; };
  const PH = [], PL = [];
  for (let i = 220; i < n; i++) {
    const p = i - PIV; // 這根收完時，p 這個擺動點剛好確認
    const j4 = al(b[i].t + H), t = j4 < 0 ? 0 : tr[j4];
    if (isPH(p)) { PH.push(p);
      const a = PL.filter(x => x < p).at(-1), prev = PH.filter(x => x < (a ?? p)).at(-1);
      if (t > 0 && a != null && prev != null && b[p].h > b[prev].h) out.push(mk(b, A, 1, a, p, i)); }
    if (isPL(p)) { PL.push(p);
      const a = PH.filter(x => x < p).at(-1), prev = PL.filter(x => x < (a ?? p)).at(-1);
      if (t < 0 && a != null && prev != null && b[p].l < b[prev].l) out.push(mk(b, A, -1, a, p, i)); }
  }
  return out;
}
// dir=1：a＝起點低點、p＝終點高點；dir=-1：a＝起點高點、p＝終點低點
function mk(b, A, dir, a, p, conf) {
  const lo = dir > 0 ? b[a].l : b[p].l, hi = dir > 0 ? b[p].h : b[a].h, zones = [];
  for (let k = a + 2; k <= p; k++) {   // FVG：三根 K 中間那根推出來的缺口
    if (dir > 0 && b[k].l > b[k - 2].h) zones.push({ kind: 'FVG', lo: b[k - 2].h, hi: b[k].l });
    if (dir < 0 && b[k].h < b[k - 2].l) zones.push({ kind: 'FVG', lo: b[k].h, hi: b[k - 2].l });
  }
  for (let k = a + 1; k >= Math.max(0, a - 3); k--) {   // OB：起漲前最後一根反向 K
    if (dir > 0 ? b[k].c < b[k].o : b[k].c > b[k].o) { zones.push({ kind: 'OB', lo: b[k].l, hi: b[k].h }); break; }
  }
  const fib = r => dir > 0 ? hi - r * (hi - lo) : lo + r * (hi - lo);   // 回檔比例 r（0＝推動終點，1＝起點）
  return { dir, a, p, conf, lo, hi, fib, zones, atr: A[p] };
}

// ---------- 進場 ----------
// zoneKind：'FVG'、'OB'、'ANY'；wr：'none' 不看威廉、'in' 碰區塊那根 %R 已在超賣、'cross' 在區塊內 %R 從超賣拉回、'm15' 15 分鐘 %R 從超賣拉回
function entries(d, L, zoneKind, wr) {
  const b = d.ltf, w = willr(b), out = [];
  const m = d.m15, w15 = m ? willr(m) : null; let mi = 0;
  for (const g of L) {
    const half = g.fib(0.5), zs = g.zones.filter(z => (zoneKind === 'ANY' || z.kind === zoneKind) && (g.dir > 0 ? (z.lo + z.hi) / 2 <= half : (z.lo + z.hi) / 2 >= half));
    if (!zs.length) continue;
    const stop = g.dir > 0 ? g.lo - 0.1 * g.atr : g.hi + 0.1 * g.atr;
    let touched = -1;
    for (let j = g.conf + 1; j < Math.min(b.length - 1, g.conf + LIFE); j++) {
      const x = b[j];
      if (g.dir > 0 ? x.l <= g.lo : x.h >= g.hi) break;                       // 起點被破：作廢
      const inZ = zs.some(z => g.dir > 0 ? x.l <= z.hi && x.h >= z.lo : x.h >= z.lo && x.l <= z.hi);
      const cheap = g.dir > 0 ? x.l <= half : x.h >= half;
      if (inZ && cheap && touched < 0) touched = j;
      if (touched < 0) continue;
      const os = v => g.dir > 0 ? v <= -80 : v >= -20, crossBack = (v0, v1) => g.dir > 0 ? v0 < -80 && v1 >= -80 : v0 > -20 && v1 <= -20;
      if (wr === 'none' && j === touched) { out.push({ tf: 'h1', i: j, dir: g.dir, stop, g }); break; }
      if (wr === 'in' && j === touched) { if (os(w[j])) out.push({ tf: 'h1', i: j, dir: g.dir, stop, g }); break; }
      if (wr === 'cross' && j - touched <= 6 && crossBack(w[j - 1], w[j])) { out.push({ tf: 'h1', i: j, dir: g.dir, stop, g }); break; }
      if (wr === 'm15' && m) {   // 碰到區塊那根 1H 開始，往後 6 小時內找 15M %R 從超賣拉回
        const t0 = b[touched].t, t1 = t0 + 6 * H; while (mi > 0 && m[mi].t > t0) mi--; while (mi < m.length && m[mi].t < t0) mi++;
        let hit = -1; for (let k = Math.max(1, mi); k < m.length && m[k].t < t1; k++) { if (g.dir > 0 ? m[k].l <= g.lo : m[k].h >= g.hi) break; if (crossBack(w15[k - 1], w15[k])) { hit = k; break; } }
        if (hit >= 0) out.push({ tf: 'm15', i: hit, dir: g.dir, stop, g });
        break;
      }
      if (j - touched > 6) break;
    }
  }
  return out;
}

// ---------- 出場 ----------
const EXIT = {
  A: ['止盈＝推動終點（斐波 0），至少 1.5R 才做', { tp: 'leg', minRR: 1.5 }],
  B: ['止盈 2R，走到 1R 移保本', { rr: 2, be: 1 }],
  C: ['止盈＝斐波 −0.27 延伸，走到 1R 移保本', { tp: 'ext', be: 1, minRR: 1.5 }],
  D: ['止盈 3R，走到 1.8R 移保本', { rr: 3, be: 1.8 }],
};
function sim(d, sigs, o, fee) {
  const out = []; let busyT = 0;
  for (const s of sigs.sort((x, y) => (x.tf === 'h1' ? d.ltf : d.m15)[x.i].t - (y.tf === 'h1' ? d.ltf : d.m15)[y.i].t)) {
    const bars = s.tf === 'h1' ? d.ltf : d.m15, tf = s.tf === 'h1' ? H : M15, maxBars = 72 * H / tf;
    if (s.i + 1 >= bars.length || bars[s.i + 1].t < busyT) continue;
    const e = bars[s.i + 1].o, dir = s.dir, risk = dir * (e - s.stop); if (!(risk > 0) || risk / e < 0.002) continue;
    const tp = o.tp === 'leg' ? (dir > 0 ? s.g.hi : s.g.lo) : o.tp === 'ext' ? s.g.fib(-0.27) : e + dir * o.rr * risk;
    if (o.minRR && dir * (tp - e) / risk < o.minRR) continue;
    const cost = 2 * fee * e, beT = o.be ? e + dir * o.be * risk : null, last = Math.min(bars.length - 1, s.i + maxBars);
    let stop = s.stop, exitPx = null, j;
    for (j = s.i + 1; j <= last; j++) {
      const x = bars[j], hit = px => dir > 0 ? x.h >= px : x.l <= px;
      if (dir > 0 ? x.l <= stop : x.h >= stop) { exitPx = stop; break; }
      if (hit(tp)) { exitPx = tp; break; }
      if (beT != null && hit(beT)) stop = e + dir * cost * 1.05;
    }
    if (exitPx == null) { j = last; exitPx = bars[last].c; }
    const hrs = (bars[j].t + tf - bars[s.i + 1].t) / H;
    out.push({ inT: bars[s.i + 1].t, t: bars[j].t + tf, R: dir * (exitPx - e) / risk - (cost + FUND * hrs / 8 * e) / risk, hrs, rr: dir * (tp - e) / risk });
    busyT = bars[j].t + tf;
  }
  return out;
}
function capN(all, n) { const acc = [], open = []; for (const r of [...all].sort((a, b) => a.inT - b.inT)) { while (open.length && open[0] <= r.inT) open.shift(); if (open.length >= n) continue; acc.push(r); open.push(r.t); open.sort((a, b) => a - b); } return acc; }

(async () => {
  const data = await load();
  const syms = Object.keys(data).slice(0, +process.env.TOPN || 60).filter(s => data[s].htf && data[s].htf.length > 400 && data[s].ltf && data[s].ltf.length > 1000);
  const t0 = process.env.T0 ? Date.parse(process.env.T0) : Date.UTC(2025, 0, 1);
  const yEnd = new Date(Math.max(...syms.map(s => data[s].ltf.at(-1).t)));
  const HALVES = []; for (let y = new Date(t0).getUTCFullYear(); y <= yEnd.getUTCFullYear(); y++) { HALVES.push(y + '上'); if (y < yEnd.getUTCFullYear() || yEnd.getUTCMonth() >= 6) HALVES.push(y + '下'); }
  const YEARS = [...new Set(HALVES.map(h => h.slice(0, 4)))];
  const L = {}; for (const s of syms) { try { L[s] = legs(data[s]); } catch (e) { L[s] = []; console.error(s, e.message); } }
  console.log('推動段', Object.values(L).reduce((a, x) => a + x.length, 0));
  const SETUPS = [];
  for (const wr of ['none', 'in', 'cross', 'm15']) for (const zk of ['ANY', 'FVG', 'OB']) SETUPS.push([wr, zk]);
  const WRN = { none: '不看威廉（對照）', in: '碰區塊時 %R 已超賣', cross: '區塊內 %R 從超賣拉回', m15: '15M %R 從超賣拉回' };
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0);
  let md = `# SMC（FVG／OB）＋斐波 0.5 以下＋威廉指標 進場回測（${EXCHANGE}，前 ${syms.length} 名，${new Date(t0).toISOString().slice(0, 10)} 起）\n\n`;
  md += `4H 順勢 → 1H 推動段（擺動點左右各 ${PIV} 根、要有 BOS）→ 區塊中線在斐波 0.5 以下（做空在 0.5 以上）→ 價格回到區塊 → 威廉確認 → 下一根開盤市價進場。止損在推動起點外 0.1ATR、最多抱 72 小時、同時最多 ${CAP} 筆。勝＝扣成本後 > +0.05R。⭐＝每個半年都賺。\n\n`;
  const rows = [];
  for (const [fee, fname] of [[0.0005, '市價 0.05%'], [0.0002, '掛單 0.02%']]) {
    md += `## 手續費：${fname}\n\n| 威廉 | 區塊 | 出場 | 筆數 | 一週幾筆 | 勝率 | 平均每筆 | 平均盈虧比 | 抱單中位數 | ${YEARS.join(' | ')} | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|---|---|${YEARS.map(() => '---').join('|')}|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
    for (const [wr, zk] of SETUPS) {
      const sig = {}; for (const s of syms) sig[s] = entries(data[s], L[s], zk, wr);
      for (const [xk, [, o]] of Object.entries(EXIT)) {
        let all = []; for (const s of syms) all = all.concat(sim(data[s], [...sig[s]], o, fee));
        const q = capN(all.filter(r => r.inT >= t0), CAP).sort((a, b) => a.t - b.t); if (q.length < 10) { md += `| ${WRN[wr]} | ${zk} | ${xk} | ${q.length} | 太少 |\n`; continue; }
        let e = 0, p = 0, dd = 0; const half = {}, yr = {};
        for (const r of q) { e += r.R; p = Math.max(p, e); dd = Math.min(dd, e - p); const dt = new Date(r.t), k = dt.getUTCFullYear() + (dt.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; yr[dt.getUTCFullYear()] = (yr[dt.getUTCFullYear()] || 0) + r.R; }
        const weeks = (q.at(-1).t - q[0].inT) / (7 * 864e5), win = q.filter(r => r.R > 0.05).length / q.length, hrs = q.map(r => r.hrs).sort((a, b) => a - b)[q.length >> 1], rr = q.reduce((a, r) => a + r.rr, 0) / q.length;
        const allH = HALVES.every(h => (half[h] || 0) > 0);
        rows.push({ fname, wr, zk, xk, tot: e, dd, allH, win, n: q.length });
        md += `| ${WRN[wr]} | ${zk} | ${xk} | ${q.length} | ${(q.length / weeks).toFixed(1)} | ${(win * 100).toFixed(0)}% | ${(e / q.length >= 0 ? '+' : '') + (e / q.length).toFixed(3)} | ${rr.toFixed(1)} | ${hrs.toFixed(0)}h | ${YEARS.map(y => f(yr[y] || 0)).join(' | ')} | ${HALVES.map(h => f(half[h] || 0)).join(' | ')} | ${f(e)} | ${dd.toFixed(0)} | ${allH ? '⭐' : ''} |\n`;
      }
      console.log(fname, wr, zk, 'done');
    }
    md += '\n';
  }
  md += `出場代號：\n${Object.entries(EXIT).map(([k, [n]]) => `- ${k}：${n}`).join('\n')}\n\n`;
  const good = rows.filter(r => r.allH).sort((a, b) => b.tot / -Math.min(-1, b.dd) - a.tot / -Math.min(-1, a.dd));
  md += `## 每個半年都賺的組合（依 合計÷回撤 排序）\n\n${good.length ? good.map(r => `- ${r.fname}｜${WRN[r.wr]}＋${r.zk}＋${r.xk}：${r.n} 筆、勝率 ${(r.win * 100).toFixed(0)}%、合計 ${f(r.tot)}R、回撤 ${r.dd.toFixed(0)}R`).join('\n') : '（沒有）'}\n`;
  // 威廉有沒有幫忙：同區塊同出場，加威廉 vs 不加
  md += `\n## 威廉指標有沒有幫忙（市價，同區塊＋同出場，平均每筆 R：不看威廉 → 加威廉）\n\n`;
  for (const zk of ['ANY', 'FVG', 'OB']) for (const xk of Object.keys(EXIT)) { const g = w => rows.find(r => r.fname === '市價 0.05%' && r.wr === w && r.zk === zk && r.xk === xk); const base = g('none'); if (!base) continue;
    md += `- ${zk}＋${xk}：不看 ${(base.tot / base.n).toFixed(3)}（${base.n} 筆、勝率 ${(base.win * 100).toFixed(0)}%）` + ['in', 'cross', 'm15'].map(w => { const x = g(w); return x ? `｜${WRN[w]} ${(x.tot / x.n).toFixed(3)}（${x.n} 筆、${(x.win * 100).toFixed(0)}%）` : ''; }).join('') + '\n'; }
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
