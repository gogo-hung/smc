// 訊號策略②改版：找「真的短線」（抱幾小時～1 天）而且勝率比較高的版本
// 同一批進場訊號 × 不同出場方式，每組都看：勝率、保本率、平均抱幾小時、2025/2026、各半年、最大回撤
// 條件跟上線規則一樣：OKX 成交額前 60 名、1H 收盤後下一根開盤進場、同一根同時碰止損止盈算止損、同時最多 5 筆、
// 市價手續費 0.05%×2、資金費率每 8 小時 0.01%（一律當成要付）。勝＝扣成本後 > +0.05R，保本＝±0.05R 以內
const fs = require('fs'), path = require('path');
const { load, EXCHANGE } = require('./hist');
const I = require('./intraday2');
const { ema, atr, rsi, supertrend, trendSeries, aligner, hiN, loN } = I;
const H = 3600e3, H4 = 4 * H, FEE = 0.0005, FUND = 0.0001, CAP = 5;
const TAG = process.env.TAG || '', OUT = path.join(__dirname, '..', 'research-cache', `short3-${EXCHANGE}${TAG}.md`);

// ---------- 進場（回傳訊號：i＝訊號那根，dir，risk＝止損距離） ----------
const ctx = d => { const b = d.ltf, tr = trendSeries(d.htf), al = aligner(d.htf, H4); return { b, A: atr(b), c: b.map(x => x.c), h4: i => { const j = al(b[i].t + H); return j < 0 ? 0 : tr[j]; } }; };
const ENTRY = {
  'ST':  ['1H Supertrend(14,3) 翻向，4H 順勢（現在的）', d => { const { b, A, h4 } = ctx(d), x = supertrend(b, 14, 3), o = [];
    for (let i = 210; i < b.length; i++) { if (!(x.dir[i] && x.dir[i - 1] === -x.dir[i])) continue; const dir = x.dir[i]; if (h4(i) !== dir) continue;
      const r = Math.max(Math.abs(b[i].c - x.line[i]), 0.5 * A[i]); if (r > 4 * A[i]) continue; o.push({ i, dir, risk: r }); } return o; }],
  'STn': ['1H Supertrend(14,3) 翻向，不看 4H', d => { const { b, A } = ctx(d), x = supertrend(b, 14, 3), o = [];
    for (let i = 210; i < b.length; i++) { if (!(x.dir[i] && x.dir[i - 1] === -x.dir[i])) continue; const dir = x.dir[i];
      const r = Math.max(Math.abs(b[i].c - x.line[i]), 0.5 * A[i]); if (r > 4 * A[i]) continue; o.push({ i, dir, risk: r }); } return o; }],
  'DC':  ['1H Donchian 20 突破，4H 順勢，止損 2ATR', d => { const { b, A, h4 } = ctx(d), hh = hiN(b, 20), ll = loN(b, 20), o = [];
    for (let i = 210; i < b.length; i++) { const dir = h4(i); if (!dir) continue;
      const brk = dir > 0 ? b[i].c > hh[i - 1] && b[i - 1].c <= hh[i - 2] : b[i].c < ll[i - 1] && b[i - 1].c >= ll[i - 2]; if (brk) o.push({ i, dir, risk: 2 * A[i] }); } return o; }],
  'PB':  ['順勢回踩 1H EMA20 收回（4H 順勢、1H EMA20>EMA50），止損 1.5ATR', d => { const { b, A, c, h4 } = ctx(d), e20 = ema(c, 20), e50 = ema(c, 50), o = [];
    for (let i = 210; i < b.length; i++) { const dir = h4(i); if (!dir || dir * (e20[i] - e50[i]) <= 0) continue;
      const touch = dir > 0 ? b[i].l <= e20[i] && b[i].c > e20[i] && b[i].c > b[i].o : b[i].h >= e20[i] && b[i].c < e20[i] && b[i].c < b[i].o;
      const was = dir > 0 ? b[i - 1].c > e20[i - 1] && b[i - 2].c > e20[i - 2] : b[i - 1].c < e20[i - 1] && b[i - 2].c < e20[i - 2];
      if (touch && was) o.push({ i, dir, risk: 1.5 * A[i] }); } return o; }],
  'RS':  ['順勢 RSI(14) 回到 40／60 以外再拉回（4H 順勢），止損 1.5ATR', d => { const { b, A, c, h4 } = ctx(d), r = rsi(c, 14), o = [];
    for (let i = 210; i < b.length; i++) { const dir = h4(i); if (!dir) continue;
      if (dir > 0 ? r[i - 1] < 40 && r[i] >= 40 : r[i - 1] > 60 && r[i] <= 60) o.push({ i, dir, risk: 1.5 * A[i] }); } return o; }],
};

// ---------- 出場 ----------
// rr＝止盈幾 R；be＝走到幾 R 那根收完止損移到開倉價＋手續費；part＝在 p1 R 先平一半（之後剩下一半止損移到開倉價）；max＝最多抱幾根 1H
const EXIT = {
  A: ['止盈 3R、1.8R 保本、不限時間（現在的）', { rr: 3, be: 1.8, max: 1e6 }],
  B: ['止盈 1.5R、1R 保本、最多 24 小時', { rr: 1.5, be: 1, max: 24 }],
  C: ['止盈 1R、最多 12 小時', { rr: 1, max: 12 }],
  D: ['1R 先平一半＋剩下保本，2R 全出、最多 24 小時', { rr: 2, part: 1, max: 24 }],
  E: ['止盈 2R、1R 保本、最多 24 小時', { rr: 2, be: 1, max: 24 }],
  F: ['1R 先平一半＋剩下保本，3R 全出、最多 48 小時', { rr: 3, part: 1, max: 48 }],
  G: ['止盈 1.2R、最多 8 小時', { rr: 1.2, max: 8 }],
};
function sim(b, sigs, o) {
  const out = []; let busy = -1;
  for (const s of sigs) {
    if (s.i <= busy || s.i + 1 >= b.length) continue;
    const e = b[s.i + 1].o, risk = s.risk, dir = s.dir, last = Math.min(b.length - 1, s.i + o.max), cost = 2 * FEE * e;
    let stop = e - dir * risk, half = 0, beOn = false, exitPx = null, j;
    const tp = e + dir * o.rr * risk, p1 = o.part ? e + dir * o.part * risk : null, beT = o.be ? e + dir * o.be * risk : null;
    for (j = s.i + 1; j <= last; j++) {
      const x = b[j], hit = px => dir > 0 ? x.h >= px : x.l <= px, hitS = dir > 0 ? x.l <= stop : x.h >= stop;
      if (hitS) { exitPx = stop; break; }
      if (p1 != null && !half && hit(p1)) { half = 1; stop = e + dir * cost * 1.05; }
      if (hit(tp)) { exitPx = tp; break; }
      if (beT != null && !beOn && hit(beT)) { beOn = true; stop = e + dir * cost * 1.05; }   // 那根收完才生效：下一根起算
    }
    if (exitPx == null) { j = last; exitPx = b[last].c; }
    const hrs = (b[j].t + H - b[s.i + 1].t) / H;
    const move = dir * (exitPx - e) / risk, R = half ? 0.5 * o.part + 0.5 * move : move;
    const Rnet = R - (cost + FUND * hrs / 8 * e) / risk;
    out.push({ inT: b[s.i + 1].t, t: b[j].t + H, R: Rnet, hrs });
    busy = j;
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
  const sigCache = {}; for (const [k, [, fn]] of Object.entries(ENTRY)) { sigCache[k] = {}; for (const s of syms) { try { sigCache[k][s] = fn(data[s]); } catch (e) { sigCache[k][s] = []; } } }
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(0);
  let md = `# 訊號策略改版：短線、高勝率版本回測（${EXCHANGE}，前 ${syms.length} 名，${new Date(t0).toISOString().slice(0, 10)} 起）\n\n`;
  md += `同時最多 ${CAP} 筆、市價 0.05%×2＋資金費率每 8h 0.01%，單位 R（每筆定損）。勝＝扣成本後 > +0.05R。⭐＝每個半年都賺。\n\n`;
  md += `| 進場 | 出場 | 筆數 | 勝率 | 保本 | 平均每筆 | 抱單中位數 | ${YEARS.join(' | ')} | ${HALVES.join(' | ')} | 合計 | 最大回撤 | |\n|---|---|---|---|---|---|---|${YEARS.map(() => '---').join('|')}|${HALVES.map(() => '---').join('|')}|---|---|---|\n`;
  const rows = [];
  for (const [ek, [en]] of Object.entries(ENTRY)) for (const [xk, [xn, o]] of Object.entries(EXIT)) {
    let all = []; for (const s of syms) all = all.concat(sim(data[s].ltf, sigCache[ek][s], o));
    const q = capN(all.filter(r => r.inT >= t0), CAP).sort((a, b) => a.t - b.t); if (!q.length) continue;
    let e = 0, p = 0, dd = 0; const half = {}, yr = {};
    for (const r of q) { e += r.R; p = Math.max(p, e); dd = Math.min(dd, e - p); const d = new Date(r.t), k = d.getUTCFullYear() + (d.getUTCMonth() < 6 ? '上' : '下'); half[k] = (half[k] || 0) + r.R; yr[d.getUTCFullYear()] = (yr[d.getUTCFullYear()] || 0) + r.R; }
    const win = q.filter(r => r.R > 0.05).length / q.length, be = q.filter(r => Math.abs(r.R) <= 0.05).length / q.length, hrs = q.map(r => r.hrs).sort((a, b) => a - b)[q.length >> 1];
    const allH = HALVES.every(h => (half[h] || 0) > 0);
    rows.push({ ek, xk, tot: e, dd, allH, win });
    md += `| ${ek} | ${xk} | ${q.length} | ${(win * 100).toFixed(0)}% | ${(be * 100).toFixed(0)}% | ${(e / q.length >= 0 ? '+' : '') + (e / q.length).toFixed(3)} | ${hrs.toFixed(0)}h | ${YEARS.map(y => f(yr[y] || 0)).join(' | ')} | ${HALVES.map(h => f(half[h] || 0)).join(' | ')} | ${f(e)} | ${dd.toFixed(0)} | ${allH ? '⭐' : ''} |\n`;
    console.log(ek, xk, 'done');
  }
  md += `\n進場代號：\n${Object.entries(ENTRY).map(([k, [n]]) => `- ${k}：${n}`).join('\n')}\n\n出場代號：\n${Object.entries(EXIT).map(([k, [n]]) => `- ${k}：${n}`).join('\n')}\n\n`;
  const good = rows.filter(r => r.allH && r.win >= 0.4).sort((a, b) => b.tot / -Math.min(-1, b.dd) - a.tot / -Math.min(-1, a.dd));
  md += `## 勝率 ≥ 40% 而且每個半年都賺（依 合計÷回撤 排序）\n\n${good.length ? good.map(r => `- ${r.ek}＋${r.xk}：勝率 ${(r.win * 100).toFixed(0)}%、合計 ${f(r.tot)}R、回撤 ${r.dd.toFixed(0)}R`).join('\n') : '（沒有）'}\n`;
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, md); console.log(md);
})();
