// 威廉指標（Williams %R）15 分鐘短線策略回測
// %R = (N 根最高 − 收盤) ÷ (N 根最高 − N 根最低) × −100，範圍 0～−100；−20 以上＝超買、−80 以下＝超賣
// 條件：OKX 成交額前 60 名、15M 收盤後下一根開盤進場、同一根同時碰止損止盈算止損、同時最多 5 筆、
// 資金費率每 8 小時 0.01%（一律當成要付）。手續費分兩種看：市價 0.05%×2、掛單 0.02%×2。勝＝扣成本後 > +0.05R
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const { ema, atr, trendSeries, aligner, hiN, loN } = require('./intraday2');
const M15 = 900e3, H4 = 4 * 3600e3, FUND = 0.0001, CAP = 5;
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `willr-${EXCHANGE}${TAG}.md`);
const willr = (b, n) => { const hh = hiN(b, n), ll = loN(b, n); return b.map((x, i) => hh[i] - ll[i] > 0 ? (hh[i] - x.c) / (hh[i] - ll[i]) * -100 : NaN); };

// ---------- 進場 ----------
// 每個進場回傳 [{ i, dir, risk, wr }]；止損一律 1.5×ATR(14)（15M），但至少 0.25%（太近的止損手續費會吃掉整筆）
const prep = d => { const b = d.m15, A = atr(b), c = b.map(x => x.c), w = willr(b, 14), tr = trendSeries(d.htf), al = aligner(d.htf, H4), e200 = ema(c, 200);
  return { b, A, c, w, e200, h4: i => { const j = al(b[i].t + M15); return j < 0 ? 0 : tr[j]; }, risk: i => Math.max(1.5 * A[i], 0.0025 * b[i].c) }; };
const up = (w, i, lv) => w[i - 1] < lv && w[i] >= lv, dn = (w, i, lv) => w[i - 1] > lv && w[i] <= lv;
const ENTRY = {
  W1: ['超買超賣反轉：%R 從 −80 下面穿上來做多、從 −20 上面穿下來做空（不看趨勢）', d => { const p = prep(d), o = [];
    for (let i = 300; i < p.b.length; i++) { const dir = up(p.w, i, -80) ? 1 : dn(p.w, i, -20) ? -1 : 0; if (dir) o.push({ i, dir, risk: p.risk(i), wr: p.w }); } return o; }],
  W2: ['W1＋只做 4H 趨勢方向（4H 多頭只做 −80 穿上來，空頭只做 −20 穿下來）', d => { const p = prep(d), o = [];
    for (let i = 300; i < p.b.length; i++) { const t = p.h4(i); if (!t) continue; if (t > 0 ? up(p.w, i, -80) : dn(p.w, i, -20)) o.push({ i, dir: t, risk: p.risk(i), wr: p.w }); } return o; }],
  W3: ['順勢回檔：價格在 15M EMA200 同一邊＋4H 順勢，%R 回到超賣／超買再拉回', d => { const p = prep(d), o = [];
    for (let i = 300; i < p.b.length; i++) { const t = p.h4(i); if (!t || t * (p.c[i] - p.e200[i]) <= 0) continue; if (t > 0 ? up(p.w, i, -80) : dn(p.w, i, -20)) o.push({ i, dir: t, risk: p.risk(i), wr: p.w }); } return o; }],
  W4: ['追強勢：4H 順勢，%R 衝進 −20 以上做多（−80 以下做空），Larry Williams 原本的動能用法', d => { const p = prep(d), o = [];
    for (let i = 300; i < p.b.length; i++) { const t = p.h4(i); if (!t) continue; if (t > 0 ? up(p.w, i, -20) : dn(p.w, i, -80)) o.push({ i, dir: t, risk: p.risk(i), wr: p.w }); } return o; }],
  W5: ['雙週期：%R(112) 在 −50 上面（大方向多），%R(14) 從 −80 穿上來做多；空單相反', d => { const p = prep(d), wl = willr(p.b, 112), o = [];
    for (let i = 300; i < p.b.length; i++) { if (wl[i] > -50 && up(p.w, i, -80)) o.push({ i, dir: 1, risk: p.risk(i), wr: p.w }); else if (wl[i] < -50 && dn(p.w, i, -20)) o.push({ i, dir: -1, risk: p.risk(i), wr: p.w }); } return o; }],
  W6: ['%R 穿越 −50（中線）＋15M EMA200 同邊＋4H 順勢', d => { const p = prep(d), o = [];
    for (let i = 300; i < p.b.length; i++) { const t = p.h4(i); if (!t || t * (p.c[i] - p.e200[i]) <= 0) continue; if (t > 0 ? up(p.w, i, -50) : dn(p.w, i, -50)) o.push({ i, dir: t, risk: p.risk(i), wr: p.w }); } return o; }],
};

// ---------- 出場（max＝最多抱幾根 15M） ----------
const EXIT = {
  A: ['止盈 1R、最多 4 小時', { rr: 1, max: 16 }],
  B: ['止盈 1.5R、1R 保本、最多 8 小時', { rr: 1.5, be: 1, max: 32 }],
  C: ['止盈 2R、1R 保本、最多 12 小時', { rr: 2, be: 1, max: 48 }],
  D: ['%R 走到另一邊（多單到 −20、空單到 −80）就出、最多 8 小時', { rr: 99, wrOut: true, max: 32 }],
  E: ['1R 先平一半＋剩下保本，2R 全出、最多 12 小時', { rr: 2, part: 1, max: 48 }],
};
function sim(b, sigs, o, fee) {
  const out = []; let busy = -1;
  for (const s of sigs) {
    if (s.i <= busy || s.i + 1 >= b.length) continue;
    const e = b[s.i + 1].o, risk = s.risk, dir = s.dir, last = Math.min(b.length - 1, s.i + o.max), cost = 2 * fee * e;
    let stop = e - dir * risk, half = 0, beOn = false, exitPx = null, j;
    const tp = e + dir * o.rr * risk, p1 = o.part ? e + dir * o.part * risk : null, beT = o.be ? e + dir * o.be * risk : null;
    for (j = s.i + 1; j <= last; j++) {
      const x = b[j], hit = px => dir > 0 ? x.h >= px : x.l <= px;
      if (dir > 0 ? x.l <= stop : x.h >= stop) { exitPx = stop; break; }
      if (p1 != null && !half && hit(p1)) { half = 1; stop = e + dir * cost * 1.05; }
      if (hit(tp)) { exitPx = tp; break; }
      if (o.wrOut && (dir > 0 ? s.wr[j] >= -20 : s.wr[j] <= -80)) { exitPx = x.c; break; }
      if (beT != null && !beOn && hit(beT)) { beOn = true; stop = e + dir * cost * 1.05; }
    }
    if (exitPx == null) { j = last; exitPx = b[last].c; }
    const hrs = (b[j].t + M15 - b[s.i + 1].t) / 3600e3, move = dir * (exitPx - e) / risk, R = half ? 0.5 * o.part + 0.5 * move : move;
    out.push({ inT: b[s.i + 1].t, t: b[j].t + M15, R: R - (cost + FUND * hrs / 8 * e) / risk, hrs, stopPct: risk / e * 100 });
    busy = j;
  }
  return out;
}
function capN(all, n) { const acc = [], open = []; for (const r of [...all].sort((a, b) => a.inT - b.inT)) { while (open.length && open[0] <= r.inT) open.shift(); if (open.length >= n) continue; acc.push(r); open.push(r.t); open.sort((a, b) => a - b); } return acc; }

(async () => {
  const data = await load();
  const syms = Object.keys(data).slice(0, +process.env.TOPN || 60).filter(s => data[s].m15 && data[s].m15.length > 5000 && data[s].htf && data[s].htf.length > 400);
  const t0 = process.env.T0 ? Date.parse(process.env.T0) : Date.UTC(2025, 0, 1);
  const yEnd = new Date(Math.max(...syms.map(s => data[s].m15.at(-1).t)));
  const HALVES = []; for (let y = new Date(t0).getUTCFullYear(); y <= yEnd.getUTCFullYear(); y++) { HALVES.push(y + '上'); if (y < yEnd.getUTCFullYear() || yEnd.getUTCMonth() >= 6) HALVES.push(y + '下'); }
  const YEARS = [...new Set(HALVES.map(h => h.slice(0, 4)))];
  const sigs = {}; for (const [k, [, fn]] of Object.entries(ENTRY)) { sigs[k] = {}; for (const s of syms) { try { sigs[k][s] = fn(data[s]); } catch (e) { sigs[k][s] = []; console.error(k, s, e.message); } } console.log(k, 'signals', Object.values(sigs[k]).reduce((a, x) => a + x.length, 0)); }
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0);
  let md = `# 威廉指標 15 分鐘策略回測（${EXCHANGE}，前 ${syms.length} 名，${new Date(t0).toISOString().slice(0, 10)} 起）\n\n`;
  md += `%R(14)、止損 1.5×ATR（至少 0.25%）、同時最多 ${CAP} 筆、資金費率每 8h 0.01%，單位 R（每筆定損）。勝＝扣成本後 > +0.05R。⭐＝每個半年都賺。\n\n`;
  const rows = [];
  for (const [fee, fname] of [[0.0005, '市價 0.05%'], [0.0002, '掛單 0.02%']]) {
    md += `## 手續費：${fname}\n\n| 進場 | 出場 | 筆數 | 一天幾筆 | 勝率 | 平均每筆 | 手續費佔 | 抱單中位數 | ${YEARS.join(' | ')} | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|---|${YEARS.map(() => '---').join('|')}|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
    for (const [ek] of Object.entries(ENTRY)) for (const [xk, [, o]] of Object.entries(EXIT)) {
      let all = []; for (const s of syms) all = all.concat(sim(data[s].m15, sigs[ek][s], o, fee));
      const q = capN(all.filter(r => r.inT >= t0), CAP).sort((a, b) => a.t - b.t); if (!q.length) continue;
      let e = 0, p = 0, dd = 0; const half = {}, yr = {};
      for (const r of q) { e += r.R; p = Math.max(p, e); dd = Math.min(dd, e - p); const d = new Date(r.t), k = d.getUTCFullYear() + (d.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; yr[d.getUTCFullYear()] = (yr[d.getUTCFullYear()] || 0) + r.R; }
      const days = (q.at(-1).t - q[0].inT) / 864e5, win = q.filter(r => r.R > 0.05).length / q.length, hrs = q.map(r => r.hrs).sort((a, b) => a - b)[q.length >> 1];
      const feeR = q.reduce((a, r) => a + 2 * fee / (r.stopPct / 100), 0) / q.length, allH = HALVES.every(h => (half[h] || 0) > 0);
      rows.push({ fname, ek, xk, tot: e, dd, allH, win, n: q.length });
      md += `| ${ek} | ${xk} | ${q.length} | ${(q.length / days).toFixed(1)} | ${(win * 100).toFixed(0)}% | ${(e / q.length >= 0 ? '+' : '') + (e / q.length).toFixed(3)} | ${feeR.toFixed(2)}R | ${hrs.toFixed(1)}h | ${YEARS.map(y => f(yr[y] || 0)).join(' | ')} | ${HALVES.map(h => f(half[h] || 0)).join(' | ')} | ${f(e)} | ${dd.toFixed(0)} | ${allH ? '⭐' : ''} |\n`;
    }
    md += '\n';
  }
  md += `進場代號：\n${Object.entries(ENTRY).map(([k, [n]]) => `- ${k}：${n}`).join('\n')}\n\n出場代號：\n${Object.entries(EXIT).map(([k, [n]]) => `- ${k}：${n}`).join('\n')}\n\n`;
  const good = rows.filter(r => r.allH).sort((a, b) => b.tot / -Math.min(-1, b.dd) - a.tot / -Math.min(-1, a.dd));
  md += `## 每個半年都賺的組合（依 合計÷回撤 排序）\n\n${good.length ? good.map(r => `- ${r.fname}｜${r.ek}＋${r.xk}：${r.n} 筆、勝率 ${(r.win * 100).toFixed(0)}%、合計 ${f(r.tot)}R、回撤 ${r.dd.toFixed(0)}R`).join('\n') : '（沒有）'}\n`;
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
