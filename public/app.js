// ===== APP =====
(() => {
const $ = id => document.getElementById(id);
const store = { get(k){try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}}, set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}} };

// ---- 資料來源：有後端就讀 api/market（BingX 即時 K 線），沒有就用示範資料 ----
const BASE = {BTC:98000,ETH:3600,SOL:180,XRP:2.4,DOGE:0.21,BNB:640,ADA:0.7,AVAX:30,LINK:18,SUI:3.5,TON:3.2,DOT:5,NEAR:3,APT:6,ARB:0.5,OP:0.9,INJ:15,SEI:0.3,TIA:2.5,WIF:1,PEPE:0.0000105,FET:0.8,RENDER:4,ATOM:5,LTC:95,BCH:450,FIL:3,AAVE:260,UNI:9,ENA:0.5,JUP:0.6,ONDO:1,TAO:400,HBAR:0.2,TRX:0.3,WLD:1.5};
const SEED = {SOL:87,SUI:107,INJ:10,AVAX:290};
const unpack = a => a.map(k=>({t:k[0],o:k[1],h:k[2],l:k[3],c:k[4],v:k[5]}));
const DataSource = {
  mode:'demo', list:Object.keys(BASE), series:{}, htfs:{}, m15s:{}, tick:0, updatedAt:null, serverRules:null, ctx:{btcDir:0,funding:{}},
  async init(){
    let r;
    try{ r=await fetch('api/market',{cache:'no-store'}); }catch(e){ return; }
    if(r.status===401){ location.replace('/login'); return new Promise(()=>{}); }
    if(!r.ok || !(r.headers.get('content-type')||'').includes('json')) return;
    this.mode='live'; this.list=[]; this.series={};
    await this.apply(await r.json());
  },
  async apply(j){
    this.updatedAt=j.updatedAt; this.serverRules=j.rules; if(j.ctx) this.ctx=j.ctx; this.positions=j.positions||[]; this.signal=j.signal||[]; this.others=othersOf(j); this.nOthers=j.othersN||0; this.closed=j.closed||[];
    this.list=(j.symbols||[]).map(x=>x.sym); this.prices={}; for(const x of j.symbols||[]) if(x.price) this.prices[x.sym]=x.price;
    for(const x of j.symbols||[]){ this.series[x.sym]=unpack(x.ltf); this.htfs[x.sym]=unpack(x.htf); if(x.m15) this.m15s[x.sym]=unpack(x.m15); }
  },
  async refresh(){ const r=await fetch('api/market',{cache:'no-store'}); if(r.status===401) return location.replace('/login'); if(r.ok) await this.apply(await r.json()); },
  ltf(sym){ if(this.mode==='demo'){ if(!this.series[sym]) this.series[sym]=SMC.genSeries(sym,BASE[sym],1920,SEED[sym]||1); return SMC.aggregate(this.series[sym],4); } return this.series[sym]; }, // 示範：15M 合成 1H
  htf(sym){ return this.mode==='live'? this.htfs[sym] : undefined; },
  m15(sym){ if(this.mode==='demo'){ this.ltf(sym); return this.series[sym]; } return this.m15s[sym]; },
  async advance(){
    if(this.mode==='demo'){ this.tick++; for(const s in this.series) SMC.addBar(this.series[s], s, this.tick); return; }
    const r=await fetch('api/scan',{method:'POST'}); if(r && r.ok){ const j=await r.json().catch(()=>({})); if(j.skipped) showToast('1 分鐘內剛掃描過，已顯示最新結果'); await this.refresh(); }
  }
};
// 伺服器有設 ADMIN_TOKEN 時，寫入動作需要密碼（只存在這台電腦的瀏覽器）
async function adminFetch(url,opt={}){
  const go=()=>fetch(url,{...opt,headers:{'Content-Type':'application/json','x-admin-token':store.get('smc-admin')||'',...(opt.headers||{})}});
  let r=await go();
  if(r.status===401){
    const t=(window.prompt('請輸入管理員密碼（Render 的 ADMIN_TOKEN），輸入一次後這台瀏覽器會記住')||'').trim();
    if(!t) return r;
    store.set('smc-admin',t); r=await go();
    if(r.status===401){ store.set('smc-admin',''); showToast('管理員密碼不正確，請到 Render 的 Environment 確認 ADMIN_TOKEN'); }
  }
  return r;
}

// ---- rules ----
// 策略：日線 / H4 找趨勢 → 1H 結構裡的 OB → 1H 型態；斐波、EMA、FVG、掃流動性、日線同向 = 加分
const DEFAULTS={swingLen:3,htfSwing:3,breakBy:'close',obInvalid:'close',fibMin:0.618,emaLen:50,lookback:10,entry:'close',minRR:3,stopBuf:0.2,target:'htf',btcFilter:'block',fundingMax:0.05,side:'both',stopMode:'ob',
  pattern:'engulf',cFib:'need',cEma:'need',cFvg:'need',cSweep:'score',cDaily:'score',minScore:0,beAt:0.5,minQuality:0,fvgEntry:'on',fvgStop:'ob',fvgFib:0,
  model:'bf',tpR:2,p1:1,mtfFib:0.715,mtfWait:48,mtfFvg:'on',mtfMinRR:1.5,mtfReanchor:'on',mtfSwing:3,mtfPois:6,bfEntry:'mid',bfTarget:'fixed',bfEma:'on',bfPd:'on',bfWait:24};
const FVG_ZH={waiting:'等價格回到 FVG',testing:'價格在 FVG 裡，觀察反應',broken:'FVG 已被收盤穿過 → 改看 OB',entry:'FVG 反應確認'};
const BONUS_ZH={fib:'斐波便宜區',ema:'EMA 順勢',fvg:'OB 帶 FVG',sweep:'掃流動性',daily:'日線同向'};
const condKey=k=>'c'+k[0].toUpperCase()+k.slice(1);
function ruleChips(r){
  if(r.model==='mtf') return ['4H OB / FVG → 15M CHoCH', r.mtfFvg!=='off'?'15M 推動要有 FVG':'', `斐波 ${r.mtfFib} 掛單`, '止損前低・止盈前高（做空相反）', `RR ≥ ${r.mtfMinRR}`, `${Math.round(r.mtfWait/4)}H 沒成交取消`,
    r.mtfReanchor!=='off'?'成交前斐波跟著新高更新':'', r.p1>0?`${r.p1}R 平一半＋保本`:'不分批', {warn:'逆 BTC 警告',block:'逆 BTC 濾掉',off:''}[r.btcFilter], {long:'只做多',short:'只做空'}[r.side]||'多空都做'].filter(Boolean);
  if(r.model==='bf') return ['BOS + FVG 回踩', `FVG ${r.bfEntry==='edge'?'邊緣':'中間'}掛限價單`, `止損 OB 外 + ${r.stopBuf}%`, r.bfTarget==='htf'?`目標 H4 極值（RR ≥ ${r.minRR}）`:`目標 ${r.tpR}R`,
    r.bfEma!=='off'?`EMA${r.emaLen} 順勢`:'', r.bfPd!=='off'?'折價 / 溢價區':'', `${r.bfWait}H 沒成交取消`, r.p1>0?`${r.p1}R 平一半＋保本`: r.beAt>0?`到 ${Math.round(r.beAt*100)}% 移保本`:'不分批',
    {warn:'逆 BTC 警告',block:'逆 BTC 濾掉',off:''}[r.btcFilter], {long:'只做多',short:'只做空'}[r.side]||'多空都做'].filter(Boolean);
  const req=[],bon=[]; for(const k of ['fib','ema','fvg','sweep','daily']){ const m=r[condKey(k)]; const n=k==='fib'?`斐波 ≥ ${r.fibMin}`:k==='ema'?`EMA${r.emaLen}`:BONUS_ZH[k]; if(m==='need') req.push(n+'（必要）'); else if(m==='score') bon.push(n); }
  return [r.fvgEntry==='on'?`先看 FVG（止損放${r.fvgStop==='ob'?' OB':' FVG'} 外）`:'只看 OB', r.pattern==='both'?'吞沒或 Pin bar':'吞沒', ...req, bon.length?`加分 ≥ ${Math.min(r.minScore,bon.length)}/${bon.length}：${bon.join('、')}`:'', `型態 ${r.lookback}H 內`, r.entry==='close'?'型態收盤進場':'OB 邊緣進場',
    r.minQuality>0?`品質 ≥ ${r.minQuality} 分`:'', `RR ≥ ${r.minRR}`, r.beAt>0?`到 ${Math.round(r.beAt*100)}% 移保本`:'不移保本', r.target==='swing'?'目標 1H 前高/低':'目標 H4 極值', {warn:'逆 BTC 警告',block:'逆 BTC 濾掉',off:''}[r.btcFilter], {long:'只做多',short:'只做空'}[r.side]||'多空都做', `止損：${{swing:'1H 波段點',leg:'推動起點',ob:'OB 外側'}[r.stopMode||'swing']} + ${r.stopBuf}%`].filter(Boolean);
}
let rules = {...DEFAULTS, ...(store.get('smc-rules-v11')||{})};
function syncForm(){ for(const k in DEFAULTS){ const el=$(k); if(el.type==='checkbox') el.checked=rules[k]; else el.value=rules[k]; } renderSum(); }
function renderSum(){
  const t=ruleChips(rules);
  $('ruleSum').innerHTML=t.map(x=>`<span>${x}</span>`).join('');
}
function readForm(){ for(const k in DEFAULTS){ const el=$(k); rules[k] = el.type==='checkbox'? el.checked : (typeof DEFAULTS[k]==='number'? (isFinite(parseFloat(el.value))?parseFloat(el.value):DEFAULTS[k]) : el.value); } store.set('smc-rules-v11',rules); renderSum(); }

// ---- state ----
let results=[], selected=null, filt='trigger', dirF=0, tf='htf', prevTrig=null, q='';
const STAGES=[['htf','H4 趨勢'],['poi','回到 4H OB / FVG'],['choch','15M CHoCH 換方向'],['fvg15','15M 推動有 FVG'],['bos','1H 順勢 BOS'],['pd','折價 / 溢價區'],['live','掛單有效'],['ob','1H OB'],['engulf','1H 型態'],['rr','RR 達標'],['fib','斐波便宜區'],['ema','EMA 順勢'],['fvg','OB 帶 FVG'],['sweep','掃流動性'],['daily','日線同向']];
const stagesOf=r=>STAGES.filter(([k])=>r.need.includes(k)||(r.bonus||[]).includes(k));

const fp = p => p==null||!isFinite(p) ? '—' : p>=1000? p.toLocaleString('en-US',{maximumFractionDigits:1}) : p>=10? p.toFixed(2) : p>=1? p.toFixed(3) : p>=0.01? p.toFixed(4) : p.toPrecision(4);
const hhmm = d => d.toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',hour12:false});

// ==== 推薦幣種：策略①（4H EMA50/200 趨勢＋MACD 金叉＋爆量）====
const TSTAGES=[['trend','4H 趨勢（EMA50 / EMA200）'],['macd','MACD 柱翻到順勢方向'],['vol','成交量 ≥ 1.5 倍均量']];
function trendResult(sym){
  const h4=DataSource.htf(sym), h1=DataSource.ltf(sym);
  if(!h4||h4.length<210||!h1||!h1.length) return null;
  const I=TREND.indicators(h4), n=h4.length-1, a=TREND.analyze(sym,h4), pos=(DataSource.positions||[]).find(p=>p.sym===sym&&p.model!=='signal'), last=h1[h1.length-1].c;
  const st={trend:!!a.trend, macd:!!a.trend && (a.trend>0? I.hist[n]>0 : I.hist[n]<0), vol:(a.volRatio||0)>=TREND.P.volMult};
  let status='idle', dir=a.trend, kind='';
  if(pos){ status='trigger'; dir=pos.dir; kind='pos'; } else if(a.sig){ status='trigger'; dir=a.sig; kind='sig'; } else if(a.state==='watch'){ status='watch'; kind='wait'; } else if(a.trend && st.macd) kind='running';
  const r={sym,model:'trend',dir,trend:a.trend,status,kind,st,need:TSTAGES.map(x=>x[0]),met:Object.values(st).filter(Boolean).length,ltf:h1,htf:h4,I,a,pos,last,atr:a.atr,hist:I.hist[n],volRatio:a.volRatio,near:a.atr? Math.abs(I.hist[n])/a.atr : 9};
  if(pos){ const risk=Math.abs(pos.entry-pos.stop0); Object.assign(r,{entry:pos.entry,stop:pos.stop,target:pos.tp1,rr:1,R:(last-pos.entry)*pos.dir/risk,dist:(last-pos.entry)/pos.entry*100}); }
  else if(a.sig){ Object.assign(r,{entry:a.close,stop:a.close-a.sig*2*a.atr,target:a.close+a.sig*2*a.atr,rr:1,dist:(last-a.close)/a.close*100}); }
  return r;
}
function scan(){
  results=DataSource.list.map(trendResult).filter(Boolean);
  if(!$('detailModal').hidden && selected) setTimeout(renderDetail,0);
  const btc=results.find(r=>r.sym==='BTC'), bd=btc? btc.trend : 0;
  $('nBtc').innerHTML = bd? `<span class="dir ${bd>0?'L':'S'}" style="font-size:16px">${bd>0?'多頭':'空頭'}</span>` : '<span class="muted" style="font-size:16px">盤整</span>';
  const order={trigger:0,watch:1,idle:2};
  results.sort((a,b)=>order[a.status]-order[b.status] || (a.kind==='pos'?0:1)-(b.kind==='pos'?0:1) || (a.status==='watch'? a.near-b.near : 0) || a.sym.localeCompare(b.sym));
  const trig=new Set(results.filter(r=>r.status==='trigger').map(r=>r.sym));
  if(prevTrig){ [...trig].filter(s=>!prevTrig.has(s)).forEach(s=>{ const r=results.find(x=>x.sym===s); showToast(`${s} ${r.dir>0?'做多':'做空'}：${r.kind==='pos'?'已進場':'4H 觸發'}`); }); }
  prevTrig=trig;
  $('nT').textContent=results.filter(r=>r.status==='trigger'&&r.kind!=='pos').length+(DataSource.signal||[]).filter(a=>a.state==='trigger').length; renderSig(); $('nW').textContent=results.filter(r=>r.status==='watch').length; $('nA').textContent=results.length;
  $('lastScan').textContent= DataSource.mode==='live' ? (DataSource.updatedAt? hhmm(new Date(DataSource.updatedAt)) : '掃描中') : hhmm(new Date());
  renderRows(); if(!$('detailModal').hidden && results.find(r=>r.sym===selected)) renderDetail();
  updateHero();
}

function alertNew(r){
  if(DataSource.mode==='demo'){ Feed.items.unshift({id:'d'+Date.now()+r.sym,t:Date.now(),type:'signal',title:`🎯 ${r.sym}/USDT ${r.dir>0?'做多':'做空'}：訊號成立`,body:`進場 ${fp(r.entry)}　止損 ${fp(r.stop)}　RR ${r.rr.toFixed(2)}`}); renderAlerts(); }
  showToast(`新訊號：${r.sym} ${r.dir>0?'做多':'做空'}，進場 ${fp(r.entry)}，RR ${r.rr.toFixed(1)}`);
}
function showToast(msg){ const t=$('toast'); t.textContent=msg; t.hidden=false; clearTimeout(showToast._t); showToast._t=setTimeout(()=>t.hidden=true,5000); }

// 訊號多久了：觸發 = 型態 K 收盤時間；觀察 = 進入斐波便宜區那根收盤時間
const barMs=r=> r.ltf&&r.ltf.length>1 ? r.ltf[1].t-r.ltf[0].t : 3600e3;
const tfName=ms=> ms>=86400e3?'D1': ms>=14400e3?'H4': ms>=3600e3?'1H': `${Math.round(ms/60000)}M`;
function since(r){
  if(r.model==='mtf'){ const i=r.sigIdx; if(i==null||!r.ltf[i]||r.status==='idle') return null; return { ts: r.ltf[i].t + barMs(r), what: 'CHoCH 出現', tf: tfName(barMs(r)) }; }
  if(r.model==='bf'){ const i=r.sigIdx; if(i==null||!r.ltf[i]||r.status==='idle') return null; return { ts: r.ltf[i].t + barMs(r), what: 'BOS 出現', tf: tfName(barMs(r)) }; }
  const idx = r.status==='trigger' ? r.sigIdx : r.status==='watch' ? r.fibIdx : null;
  if(idx==null || !r.ltf[idx]) return null;
  return { ts: r.ltf[idx].t + barMs(r), what: r.status==='trigger' ? `${r.engulf?r.engulf.kind:'型態'}出現` : '進入便宜區', tf: tfName(barMs(r)) };
}
function ago(ts){ const m=Math.max(0,Math.floor((Date.now()-ts)/60000)); if(m<1) return '剛剛'; if(m<60) return `${m} 分鐘前`; const h=Math.floor(m/60); return h<24? `${h} 小時前` : `${Math.floor(h/24)} 天前`; }
const fullTime=ts=>new Date(ts).toLocaleString('zh-TW',{month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false});
setInterval(()=>document.querySelectorAll('.age[data-ts]').forEach(el=>{ const ts=+el.dataset.ts; el.querySelector('b').textContent=ago(ts); el.classList.toggle('fresh',Date.now()-ts<3600e3); }),30000);

// 倉位計算：本金×風險% ＝ 每筆最多虧多少（1R）；倉位＝1R÷止損距離；保證金放 1R 的 2 倍（回測：保證金是定損 2 倍才不會比止損先爆倉）
const Sizer={ cap:+(store.get('sz-cap')||1000), pct:+(store.get('sz-pct')||1), get R(){ return this.cap*this.pct/100; } };
function sizeTxt(entry, stop){
  const dist=Math.abs(entry-stop)/entry; if(!(dist>0)) return '';
  const R=Sizer.R, notional=R/dist, margin=2*R, lev=notional/margin;
  if(lev>50) return `<div class="size bad">止損只有 ${(dist*100).toFixed(2)}%，要開 ${Math.ceil(lev)} 倍以上，手續費和爆倉風險太高，建議跳過</div>`;
  return `<div class="size">建議倉位 <b>${Math.round(notional).toLocaleString()}U</b>・保證金至少 <b>${Math.round(margin)}U</b>（約 ${Math.max(1,Math.ceil(lev))} 倍，放越多槓桿越低）・止損虧 ${Math.round(R)}U</div>`;
}
function renderSizer(){
  $('szCap').value=Sizer.cap; $('szPct').value=Sizer.pct;
  $('szOut').innerHTML=`1R ＝ <b>${Math.round(Sizer.R)}U</b>（每筆打到止損最多虧這麼多）${Sizer.pct>2?'・<span style="color:var(--short)">超過 2% 回測顯示容易大回撤</span>':''}`;
}
for(const [id,k] of [['szCap','cap'],['szPct','pct']]) $(id).addEventListener('change',e=>{ const v=+e.target.value; if(!(v>0)) return; Sizer[k]=k==='pct'?Math.min(10,v):v; store.set(k==='cap'?'sz-cap':'sz-pct',Sizer[k]); renderSizer(); renderRows(); renderSig(); renderPositions(); });
renderSizer();
// 還能不能追：現價離訊號進場價幾 R（price＝掃描時的即時價，沒有就用最新 1H 收盤）
const nowPx=sym=>{ const s=DataSource.series[sym], c=s&&s.length?s[s.length-1].c:null, p=(DataSource.prices||{})[sym]; return p&&c&&Math.abs(p/c-1)<0.2? p : c; };   // 即時價跟最新 1H 收盤差太多（資料怪）就用收盤價
function chase(dir, entry, risk, px, tp){
  if(!(risk>0)||px==null) return '';
  const d=dir*(px-entry)/risk, rem=tp!=null? dir*(tp-px)/(dir*(px-entry)+risk) : null;
  const [cls,txt]= d<=-0.5? ['bad','接近止損，不建議進場'] : d<=0.3? ['ok','價格還在進場價附近，可進場'] : d<=0.5? ['warn','已經跑一段，建議小倉或掛回踩'] : ['bad','已經跑太遠，不建議追'];
  return `<div class="chase ${cls}" title="現價 ${fp(px)}，離進場價 ${d>=0?'+':''}${d.toFixed(2)}R"><b>${d>=0?'+':''}${d.toFixed(2)}R</b>${txt}${rem!=null&&d>-0.5&&d<=0.5?`・現在進剩 1:${Math.max(0,rem).toFixed(1)}`:''}</div>`;
}
function spark(r){
  const c=(r.ltf||[]).slice(-64).map(b=>b.c); if(c.length<2) return '';
  const lo=Math.min(...c), hi=Math.max(...c), k=hi-lo||1;
  const pts=c.map((v,i)=>`${(i/(c.length-1)*100).toFixed(1)},${(28-(v-lo)/k*26).toFixed(1)}`).join(' ');
  const col = r.dir>0? 'var(--long)' : r.dir<0? 'var(--short)' : 'var(--muted)';
  let lvl=''; if(r.entry && r.entry>=lo && r.entry<=hi){ const yy=(28-(r.entry-lo)/k*26).toFixed(1); lvl=`<line x1="0" x2="100" y1="${yy}" y2="${yy}" stroke="var(--fg)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" opacity=".5"/>`; }
  return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">${lvl}<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}
// 市場狀態：掃描中的幣有幾成有 4H 趨勢（兩個策略都要 4H 順勢才做，盤整時訊號本來就少）
function renderRegime(){
  const n=results.length; if(!n){ $('regime').hidden=true; return; } $('regime').hidden=false;
  const up=results.filter(r=>r.trend>0).length, dn=results.filter(r=>r.trend<0).length, pctT=(up+dn)/n, btc=results.find(r=>r.sym==='BTC');
  const kind=pctT>=0.4?'trend':pctT<0.25?'range':'mix';
  const txt={trend:'趨勢盤：兩個策略比較容易出訊號，也比較容易賺。',range:'盤整盤：大部分幣沒有 4H 趨勢，兩個策略的訊號會變少，這是正常的。沒訊號就不要自己硬開單。',mix:'轉換中：有一部分幣有趨勢，訊號數量普通。'}[kind];
  $('regime').className='regime '+kind;
  $('regime').innerHTML=`<span class="tagr">${{trend:'趨勢盤',range:'盤整盤',mix:'轉換中'}[kind]}</span><span>${txt}<span class="muted">（${n} 個幣裡 ${Math.round(pctT*100)}% 有 4H 趨勢：多頭 ${up}、空頭 ${dn}；BTC ${btc?(btc.trend>0?'多頭':btc.trend<0?'空頭':'盤整'):'—'}）</span></span>`;
}
function renderRows(){
  renderRegime(); if(window.__desk) window.__desk.render();
  const view=results.filter(r=>(q ? r.sym.includes(q) : (filt==='all' || (r.status===filt && !(filt==='trigger' && r.kind==='pos')))) && (!dirF || r.dir===dirF));   // 持倉已經在上面的持倉卡，看板的「剛觸發」不重複顯示
  const H4=4*3600e3;
  $('rows').innerHTML = view.map(r=>{
    const stages=TSTAGES.map(([k,n])=>`<i class="${r.st[k]?'on':''}" title="${n}"></i>`).join('');
    const dir = r.dir? `<span class="dir ${r.dir>0?'L':'S'}">${r.dir>0?'多':'空'}</span>` : '<span class="muted" style="font-size:12px">盤整</span>';
    const stTxt={pos:'持倉中',sig:'剛觸發',wait:'等金叉',running:'趨勢中'}[r.kind]||'無趨勢';
    const chg = r.ltf.length>24 ? (r.last/r.ltf[r.ltf.length-25].c-1)*100 : null;
    const age = r.kind==='pos'? `<div class="age ${Date.now()-r.pos.filledAt<3600e3?'fresh':''}" data-ts="${r.pos.filledAt}" title="進場：${fullTime(r.pos.filledAt)}"><span class="tf">H4</span>進場 <b>${ago(r.pos.filledAt)}</b></div>`
      : r.kind==='sig'? `<div class="age fresh" data-ts="${r.a.sigT}" title="${fullTime(r.a.sigT)}"><span class="tf">H4</span>收盤觸發 <b>${ago(r.a.sigT)}</b></div>` : '';
    const Rtxt=v=>`<b style="color:${v>=0?'var(--long)':'var(--short)'}">${v>=0?'+':''}${v.toFixed(2)}R</b>`;
    let bottom;
    if(r.kind==='pos') bottom=`<div class="kv"><div><span>進場</span><b>${fp(r.entry)}</b></div><div><span>目前</span>${Rtxt(r.R)}</div>
        <div><span>${r.pos.be||((r.stop-r.entry)*r.dir>=0)?'保本':'止損'}</span><b>${fp(r.stop)}</b></div><div><span>TP1${r.pos.tp1Hit?' ✓':''}</span><b>${fp(r.target)}</b></div></div>`;
    else if(r.kind==='sig') bottom=chase(r.dir,r.entry,Math.abs(r.entry-r.stop),nowPx(r.sym),null)+sizeTxt(r.entry,r.stop)+`<div class="kv"><div><span>進場</span><b>${fp(r.entry)}</b></div><div><span>TP1</span><b>${fp(r.target)}</b></div>
        <div><span>止損</span><b>${fp(r.stop)}</b></div><div><span>距離</span><b>${r.dist>0?'+':''}${r.dist.toFixed(1)}%</b></div></div>`;
    else { const miss=[]; if(!r.st.trend) miss.push('4H 趨勢（EMA50 / 200 同向）'); else if(r.kind==='running') miss.push('已經在走，等下一次回檔後再金叉'); else { miss.push(`MACD ${r.trend>0?'金叉':'死叉'}（差 ${r.near.toFixed(2)} ATR）`); if(!r.st.vol) miss.push(`爆量（現在 ${(r.volRatio||0).toFixed(1)} 倍）`); }
      bottom=`<div class="miss">${r.kind==='running'?'':'還差：'}${miss.join('、')}</div>`; }
    return `<div class="card ${r.status}" data-s="${r.sym}" role="option" tabindex="0" aria-selected="${r.sym===selected}">
      <div class="hd"><b>${r.sym}</b>${dir}<span class="status ${r.status}">${stTxt}</span></div>
      ${age}
      <div class="px"><span class="p">${fp(r.last)}</span><span class="d">${chg==null?'':`24h ${chg>0?'+':''}${chg.toFixed(1)}%`}</span></div>
      ${spark(r)}
      <div class="prog"><span class="stages">${stages}</span><span>${r.met}/3</span></div>
      ${bottom}
    </div>`;
  }).join('');
  $('empty').hidden = view.length>0;
  const canAdd = q && DataSource.mode==='live' && /^[A-Z0-9]{2,15}$/.test(q) && !results.some(r=>r.sym===q);
  const nWatch=results.filter(r=>r.status==='watch').length;
  $('bgT').textContent=`背景監控 ${results.length} 個・${nWatch} 個在等 MACD 交叉`;
  $('showWatch').hidden=true;
  $('emptyTxt').textContent = !q ? '目前沒有新訊號。等待中的幣在背景監控，4H 收盤「趨勢＋MACD 交叉＋爆量」全部滿足時會直接跳出來，也會推到 Discord（持倉在上面的持倉卡）。'
    : canAdd ? `${q} 不在目前的掃描名單裡。` : `找不到「${q}」。`;
  $('addBtn').hidden=!canAdd; if(canAdd) $('addBtn').textContent=`把 ${q} 加入掃描`;
}

// 詳情視窗最上面「📌 這筆單」：有持倉時用文字說明進場邏輯、點位、倉位、現在能不能進
function renderTrade(r){
  const p=(DataSource.positions||[]).find(x=>x.sym===r.sym), box=$('dTrade');
  $('dChk').hidden=$('dCalc').hidden=!!p;   // 有持倉時「這筆單」已經講清楚，趨勢策略條件和空白的倉位計算先收起來
  if(!p){ box.hidden=true; return; } box.hidden=false;
  const L=p.dir>0, sig=p.model==='signal', risk=Math.abs(p.entry-p.stop0)||1, px=nowPx(p.sym)||posPx(p), d=p.dir*(px-p.entry)/risk, slR=p.dir*(p.stop-p.entry)/risk, a=ageTxt(p);
  const why=sig
    ? `4H 是${L?'多':'空'}頭趨勢（EMA50 在 EMA200 ${L?'上':'下'}方、收盤在 EMA50 ${L?'上':'下'}方），價格先${L?'回檔':'反彈'}，接著 1H Supertrend 翻回${L?'多':'空'}方向，代表${L?'回檔':'反彈'}結束、趨勢重新開始，所以在 1H 收盤後${L?'做多':'做空'}。`
    : `4H 是${L?'多':'空'}頭趨勢，MACD 柱剛翻成${L?'正':'負'}（動能轉向趨勢方向），而且成交量放大到均量 1.5 倍以上，所以在 4H 收盤後${L?'做多':'做空'}。`;
  const exit=sig
    ? (p.beTrig!=null ? `止損放在 Supertrend 線外；止盈是 ${((p.tp-p.entry)*p.dir/risk).toFixed(0)}R。價格走到 ${fp(p.beTrig)} 時，止損移到開倉價，之後最差打平。` : `止損放在 Supertrend 線外；止盈是 ${((p.tp-p.entry)*p.dir/risk).toFixed(0)}R（1:1），不移保本，打到止盈或止損就出場。`)
    : `止損是 2 倍 ATR；到 TP1（1R）可以先出一部分或把止損移到開倉價；剩下的用移動止損（最高價回落 3 倍 ATR）抱到趨勢結束。`;
  box.innerHTML=`<h3>📌 這筆單（${sig?'⚡訊號策略':'📈趨勢策略'}・${L?'做多':'做空'}）</h3>
    <p><b>為什麼進場：</b>${why}</p><p><b>怎麼出場：</b>${exit}</p>
    <div class="rows"><span>進場</span><b>${fp(p.entry)}</b><span>止損</span><b style="color:var(--short)">${fp(p.stop)}${p.stop!==p.stop0?`（原本 ${fp(p.stop0)}）`:''}</b><span>${sig?'止盈':'TP1'}</span><b style="color:var(--long)">${fp(sig?p.tp:p.tp1)}</b><span>現價</span><b>${fp(px)}（${d>=0?'+':''}${d.toFixed(2)}R）</b>${a?`<span>跳出</span><b>${a}前</b>`:''}</div>
    ${sizeTxt(p.entry,p.stop0)}${p.be||slR>=0?'<div class="chase mute">止損已移到開倉價以上，錯過的人不建議新進</div>':chase(p.dir,p.entry,risk,px,sig?p.tp:null)}`;
  $('dSub').className='d-status k-pos'; $('dSub').innerHTML=`<span class="pill">${sig?'⚡訊號':'📈趨勢'}</span><span>${L?'多單':'空單'}進行中，目前 ${d>=0?'+':''}${d.toFixed(2)}R</span>`;
}
function renderDetail(){
  const r=results.find(x=>x.sym===selected);
  for(const id of ['chart','levels']) $(id).hidden=!r; document.querySelector('#detailModal .tabs').hidden=!r;
  if(!r){   // K 線還沒到（伺服器剛重啟、這個幣還沒掃到）：先用持倉資料顯示「這筆單」，資料到了會自動補上圖表
    const p=(DataSource.positions||[]).find(x=>x.sym===selected);
    $('dName').innerHTML=`${esc(selected||'')}<span class="muted" style="font-size:14px">/USDT</span>`; $('dPx').textContent='';
    $('dSub').className='d-status'; $('dSub').innerHTML='<span class="pill">載入中</span><span>K 線資料還在載入（伺服器剛更新或重啟時約 1～3 分鐘），好了會自動顯示圖表</span>';
    $('dChk').hidden=true; $('dProg').textContent='';
    if(p) renderTrade({sym:selected}); else $('dTrade').hidden=true;
    if(p) $('dSub').insertAdjacentHTML('beforeend','<span class="muted" style="font-weight:400;font-size:12px">（圖表載入中）</span>');
    return;
  }
  $('dName').innerHTML=`${r.sym}<span class="muted" style="font-size:14px">/USDT</span>`;
  document.querySelector('[data-tf="ltf"]').textContent='1H'; document.querySelector('[data-tf="htf"]').textContent='4H';
  const ser=r.ltf||[], chg=ser.length>24?(r.last/ser[ser.length-25].c-1)*100:null;
  $('dPx').innerHTML=`${fp(r.last)}${chg==null?'':` <span style="font-size:13px;color:${chg>=0?'var(--long)':'var(--short)'}">${chg>=0?'+':''}${chg.toFixed(2)}% 24h</span>`}`;
  const ST={pos:['持倉中',`${r.dir>0?'多單':'空單'}進行中，目前 ${r.R>=0?'+':''}${(r.R||0).toFixed(2)}R`],sig:['剛觸發',`4H 剛觸發${r.dir>0?'做多':'做空'}訊號`],wait:['等待中',`4H ${r.trend>0?'多頭':'空頭'}，等 MACD ${r.trend>0?'金叉':'死叉'}＋爆量`],running:['順勢中',`4H ${r.trend>0?'多頭':'空頭'}，MACD 已經順勢（這段錯過，等下一次）`]}[r.kind]||['無趨勢','4H 沒有明確趨勢（EMA50 / 200 不同向）'];
  $('dSub').className='d-status k-'+(r.kind||'idle'); $('dSub').innerHTML=`<span class="pill">${ST[0]}</span><span>${ST[1]}</span>`;
  const lv=r.entry? [['進場',r.entry,'e'],['止損',r.stop,'s'],['TP1（1R）',r.target,'t'],...(r.kind==='pos'?[['目前 R',r.R,'']]:[])] : [['4H ATR',r.atr,''],['2 ATR 止損距離',2*r.atr,'s']];
  $('levels').innerHTML=lv.map(([k,v,c])=>`<div class="lv ${c}"><div class="label">${k}</div><div class="x">${k==='目前 R'?`${v>=0?'+':''}${v.toFixed(2)}R`:fp(v)}</div></div>`).join('');
  const n=r.htf.length-1, I=r.I, D=r.trend>0;
  const val={
    trend: r.trend? `EMA50 ${fp(I.e50[n])} ${D?'>':'<'} EMA200 ${fp(I.e200[n])}，收盤在 EMA50 ${D?'上方':'下方'}` : `EMA50 ${fp(I.e50[n])}、EMA200 ${fp(I.e200[n])}，收盤 ${fp(I.c[n])}：方向不一致`,
    macd: `柱狀圖 ${I.hist[n]>=0?'+':''}${I.hist[n].toPrecision(3)}（前一根 ${I.hist[n-1]>=0?'+':''}${I.hist[n-1].toPrecision(3)}）${r.trend&&!r.st.macd?`，差 ${r.near.toFixed(2)} ATR 翻${D?'正':'負'}`:''}`,
    vol: `最後一根 4H 是 20 根均量的 ${(r.volRatio||0).toFixed(2)} 倍`,
  };
  $('dFlags').hidden=true; $('qualBox').hidden=true;
  $('checks').innerHTML=TSTAGES.map(([k,nm])=>`<li><span class="k"><span class="mark ${r.st[k]?'y':'n'}">${r.st[k]?'✓':'·'}</span>${nm}</span><span class="v mono">${val[k]}</span></li>`).join('')
    + `<li><span class="k"><span class="mark n">·</span>出場規則</span><span class="v">止損 2 倍 ATR；1H 結構延續且賺 0.5R 移保本；最高價回落 3 倍 ATR 出場</span></li>`;
  $('dProg').textContent=`${TSTAGES.filter(([k])=>r.st[k]).length}/${TSTAGES.length} 條件`;
  renderTrade(r);
  calc(); draw();
}

function calc(){
  const r=results.find(x=>x.sym===selected);
  const eq=+$('equity').value||0, rp=+$('riskPct').value||0, mg=+$('margin').value||0;
  store.set('smc-calc',{eq,rp,mg});
  if(!r||!r.entry){ $('calcOut').innerHTML='<div class="muted" style="grid-column:1/-1">這個幣還沒有進場位，無法計算倉位。</div>'; return; }
  const risk=eq*rp/100, sp=Math.abs(r.entry-r.stop)/r.entry, notional=risk/sp, lev=mg? notional/mg : 0, qty=notional/r.entry;
  $('calcOut').innerHTML=[['可虧金額',`${risk.toFixed(2)} U`],['止損距離',`${(sp*100).toFixed(2)}%`],['倉位名目',`${notional.toFixed(0)} U`],['數量',`${fp(qty)} ${r.sym}`],['所需槓桿',`${lev.toFixed(1)}x`],['到 TP1 獲利',`${(risk*r.rr).toFixed(2)} U`]]
    .map(([k,v])=>`<div><span class="muted">${k}</span><b>${v}</b></div>`).join('');
}

// ---- chart ----
function draw(){
  const r=results.find(x=>x.sym===selected); const cv=$('chart'); if(!r) return;
  const dpr=window.devicePixelRatio||1, W=cv.clientWidth, H=cv.clientHeight; cv.width=W*dpr; cv.height=H*dpr;
  const g=cv.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
  const css=getComputedStyle(document.documentElement), C=k=>css.getPropertyValue(k).trim();
  drawChart(g,W,H,r,tf,C);
}
function drawChart(g,W,H,r,tf,C){
  const src = tf==='ltf'? r.ltf : r.htf, N=Math.min(120,src.length), off=src.length-N, bars=src.slice(off);
  const sub = tf==='htf'? Math.round(H*0.22) : 0, PH=H-sub;   // 4H 下方畫 MACD 柱
  let lo=Math.min(...bars.map(b=>b.l)), hi=Math.max(...bars.map(b=>b.h));
  [r.entry,r.stop,r.target].forEach(v=>{ if(v){lo=Math.min(lo,v);hi=Math.max(hi,v);} });
  const pad=(hi-lo)*0.06; lo-=pad; hi+=pad;
  const R=82, T=10, B=18, cw=(W-R-8)/N;
  const y=p=>T+(hi-p)/(hi-lo)*(PH-T-B), x=i=>8+(i-off)*cw+cw/2;
  g.font='11px "JetBrains Mono",monospace'; g.textBaseline='middle'; g.strokeStyle=C('--line'); g.lineWidth=1;
  const tag=(t,xx,yy,col)=>{ g.font='600 11px "Noto Sans TC",sans-serif'; const w=g.measureText(t).width; xx=Math.min(Math.max(xx,10),W-R-w-6);
    g.globalAlpha=.85; g.fillStyle=C('--raise'); g.fillRect(xx-3,yy-8,w+6,16); g.globalAlpha=1; g.fillStyle=col; g.fillText(t,xx,yy); g.font='11px "JetBrains Mono",monospace'; };
  const lv=[['進場',r.entry,C('--fg')],['止損',r.stop,C('--short')],['TP1',r.target,C('--long')]].filter(v=>v[1]).map(v=>({n:v[0],p:v[1],col:v[2],y:y(v[1]),ty:y(v[1])})).sort((a,b)=>a.y-b.y);
  for(let i=1;i<lv.length;i++) if(lv[i].ty-lv[i-1].ty<17) lv[i].ty=lv[i-1].ty+17;
  for(let k=0;k<=4;k++){ const p=lo+(hi-lo)*k/4, yy=Math.round(y(p))+.5; g.strokeStyle=C('--line'); g.globalAlpha=.6; g.beginPath(); g.moveTo(8,yy); g.lineTo(W-R,yy); g.stroke(); g.globalAlpha=1;
    if(!lv.some(v=>Math.abs(v.ty-yy)<14)) { g.fillStyle=C('--muted'); g.fillText(fp(p),W-R+6,yy); } }
  bars.forEach((b,j)=>{ const i=j+off, up=b.c>=b.o, col=up?C('--long'):C('--short'); g.strokeStyle=col; g.fillStyle=col;
    const xx=Math.round(x(i))+.5; g.beginPath(); g.moveTo(xx,y(b.h)); g.lineTo(xx,y(b.l)); g.stroke();
    const bw=Math.max(1,cw*.62); g.fillRect(x(i)-bw/2,y(Math.max(b.o,b.c)),bw,Math.max(1,Math.abs(y(b.o)-y(b.c)))); });
  if(tf==='htf'){
    const line=(arr,col,name)=>{ g.strokeStyle=col; g.lineWidth=1.6; g.beginPath(); let s0=false; for(let i=off;i<src.length;i++){ const e=arr[i]; if(e==null) continue; if(!s0){g.moveTo(x(i),y(e));s0=true;} else g.lineTo(x(i),y(e)); } g.stroke(); g.lineWidth=1;
      const le=arr[src.length-1]; if(le!=null) tag(name,x(src.length-1)-64,y(le)+12,col); };
    line(r.I.e50,C('--watch'),'EMA50'); line(r.I.e200,C('--accent'),'EMA200');
    for(let i=off;i<src.length;i++){ const d=TREND.signalAt(r.I,i); if(!d) continue; const b=src[i], xx=x(i), yy=d>0? y(b.l)+12 : y(b.h)-12; g.fillStyle=d>0?C('--long'):C('--short'); g.beginPath();
      if(d>0){g.moveTo(xx,yy-6);g.lineTo(xx-6,yy+4);g.lineTo(xx+6,yy+4);} else {g.moveTo(xx,yy+6);g.lineTo(xx-6,yy-4);g.lineTo(xx+6,yy-4);} g.fill(); }
    const hs=r.I.hist.slice(off), mx=Math.max(...hs.map(v=>Math.abs(v||0)))||1, y0=PH+sub/2;
    g.strokeStyle=C('--line'); g.beginPath(); g.moveTo(8,PH+.5); g.lineTo(W-R,PH+.5); g.stroke();
    hs.forEach((v,j)=>{ if(v==null) return; const i=j+off, hgt=v/mx*(sub/2-6); g.fillStyle=v>=0?C('--long'):C('--short'); g.globalAlpha=.75; g.fillRect(x(i)-Math.max(1,cw*.31),y0-Math.max(0,hgt),Math.max(1,cw*.62),Math.abs(hgt)); g.globalAlpha=1; });
    g.fillStyle=C('--muted'); g.fillText('MACD 柱',W-R+6,y0);
  }
  lv.forEach(v=>{ const yy=Math.round(v.y)+.5;
    g.strokeStyle=v.col; g.setLineDash([6,4]); g.beginPath(); g.moveTo(8,yy); g.lineTo(W-R,yy); g.stroke(); g.setLineDash([]);
    if(Math.abs(v.ty-v.y)>1){ g.beginPath(); g.moveTo(W-R,yy); g.lineTo(W-R+3,v.ty); g.stroke(); }
    g.fillStyle=v.col; g.fillRect(W-R+3,v.ty-8,R-5,16); g.fillStyle=C('--bg'); g.font='600 10px "Noto Sans TC",sans-serif'; g.fillText(v.n,W-R+6,v.ty);
    g.font='10px "JetBrains Mono",monospace'; g.fillText(fp(v.p),W-R+30,v.ty); g.font='11px "JetBrains Mono",monospace'; });
}

// ---- events ----
// 點卡片 → 跳出詳情小視窗
let lastCard=null;
function openDetail(){ $('detailModal').hidden=false; renderDetail(); $('detailClose').focus({preventScroll:true}); }
function closeDetail(){ $('detailModal').hidden=true; if(lastCard) lastCard.focus({preventScroll:true}); }
const pick=el=>{ if(!el) return; selected=el.dataset.s; lastCard=el; renderRows(); lastCard=$('rows').querySelector(`[data-s="${selected}"]`); openDetail(); };
$('detailClose').onclick=closeDetail;
$('detailModal').addEventListener('click',e=>{ if(e.target===$('detailModal')) closeDetail(); });
$('showWatch').onclick=()=>{ filt='watch'; document.querySelectorAll('[data-f]').forEach(x=>x.setAttribute('aria-pressed',x.dataset.f==='watch')); renderRows(); };
$('rows').addEventListener('click',e=>pick(e.target.closest('[data-s]')));
$('rows').addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); pick(e.target.closest('[data-s]')); } });
document.querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>{ filt=b.dataset.f; document.querySelectorAll('[data-f]').forEach(x=>x.setAttribute('aria-pressed',x===b)); renderRows(); });
document.querySelectorAll('[data-d]').forEach(b=>b.onclick=()=>{ const d=+b.dataset.d; dirF = dirF===d?0:d; document.querySelectorAll('[data-d]').forEach(x=>x.setAttribute('aria-pressed',+x.dataset.d===dirF)); renderRows(); });
document.querySelectorAll('[data-tf]').forEach(b=>b.onclick=()=>{ tf=b.dataset.tf; document.querySelectorAll('[data-tf]').forEach(x=>x.setAttribute('aria-pressed',x===b)); draw(); });
$('rules').addEventListener('input',()=>{ readForm(); scan(); });
$('rules').addEventListener('submit',e=>e.preventDefault());
$('resetRules').onclick=e=>{ e.preventDefault(); e.stopPropagation(); rules={...DEFAULTS}; store.set('smc-rules-v11',rules); syncForm(); scan(); };
$('scanBtn').onclick=async()=>{ const b=$('scanBtn'); b.disabled=true; b.textContent= DataSource.mode==='live'?'向 BingX 抓資料中…':'掃描中…';
  try{ await DataSource.advance(); scan(); } finally { b.disabled=false; b.textContent='立即掃描'; } };
$('pushRules').onclick=async e=>{ e.preventDefault(); e.stopPropagation(); const r=await adminFetch('api/rules',{method:'POST',body:JSON.stringify(rules)});
  if(r&&r.ok) showToast('推播已改用這組參數'); else if(r&&r.status!==401) showToast('套用失敗，請確認伺服器狀態'); };
['equity','riskPct','margin'].forEach(id=>$(id).addEventListener('input',calc));
const gate=()=>{ const v=$('verdict');
  if(Feed.locked){ $('g2').checked=false; v.className='verdict stop'; v.textContent=`今天已連虧 ${Feed.lossStreak} 筆，風控鎖啟動：休息，明天再來`; return; }
  const ok=$('g1').checked&&$('g2').checked; v.className='verdict '+(ok?'ok':'stop'); v.textContent= ok? '可以照計畫下單，止損先掛好' : '兩項都確認前，先不要下單'; };
$('g1').onchange=gate; $('g2').onchange=gate;
let timer=null; $('auto').onchange=e=>{ clearInterval(timer); if(!e.target.checked) return;
  timer = DataSource.mode==='live' ? setInterval(async()=>{ await DataSource.refresh(); scan(); },60000) : setInterval(()=>{DataSource.advance(); scan();},30000); };
window.addEventListener('resize',()=>{ if(!$('detailModal').hidden) draw(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change',()=>draw());
new MutationObserver(()=>draw()).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
if(document.fonts) document.fonts.ready.then(()=>draw());

// ---- 搜尋 ----
$('q').addEventListener('input',e=>{ q=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').replace(/USDT$/,''); renderRows();
 });
$('q').addEventListener('keydown',e=>{ if(e.key==='Enter' && !$('addBtn').hidden) $('addBtn').click(); });
$('addBtn').onclick=async()=>{ const b=$('addBtn'), sym=q; b.disabled=true; b.textContent=`正在抓 ${sym} 的 K 線…`;
  try{ const r=await fetch('api/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sym})}); const j=await r.json().catch(()=>({}));
    if(!r.ok){ showToast(j.error||'加入失敗'); return; }
    await DataSource.refresh(); selected=sym; scan(); showToast(`${sym} 已加入，之後每輪都會掃描`);
  } finally { b.disabled=false; } };

// ---- 數據日曆 ----
const Cal={ events:[], cc:store.get('smc-cal-cc')||'USD', imp:+(store.get('smc-cal-imp')||3), ok:false, tab:'eco', earn:null };
const calFmt=(ts,o)=>new Date(ts).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,...o});
const until=ms=>{ const m=Math.round(ms/60000); if(m<60) return `${m} 分鐘後`; const h=Math.floor(m/60); return h<24? `${h} 小時 ${m%60} 分後` : `${Math.floor(h/24)} 天後`; };
async function loadCal(){
  try{ const r=await fetch('api/calendar',{cache:'no-store'}); if(!r.ok||!(r.headers.get('content-type')||'').includes('json')) throw 0;
    const j=await r.json(); Cal.events=j.events||[]; Cal.ok=true; Cal.error=j.error; }
  catch(e){ Cal.ok=false; }
  renderCal(); renderToday();
}
function calView(){ return Cal.events.filter(e=>(Cal.cc==='ALL'||e.country===Cal.cc) && e.rank>=Cal.imp); }
const FLAG={USD:'🇺🇸',EUR:'🇪🇺',GBP:'🇬🇧',JPY:'🇯🇵',CNY:'🇨🇳',AUD:'🇦🇺',NZD:'🇳🇿',CAD:'🇨🇦',CHF:'🇨🇭'};
// 這個數據為什麼會影響行情（白話，依英文標題關鍵字判斷）
function calWhy(e){ const t=e.title||'';
  if(/Rate|Monetary Policy|Interest/i.test(t)&&!/Unemployment/i.test(t)) return '利率決策：升息或態度偏鷹，資金會從風險資產撤出，加密貨幣常承壓；降息或偏鴿則偏利多。公布和記者會前後常有大幅拉扯。';
  if(/CPI|Inflation|PCE|PPI/i.test(t)) return '通膨數據：高於預測代表降息機會變小，美元走強、加密貨幣常下跌；低於預測則偏利多。';
  if(/Non-Farm|Nonfarm|Employment Change|Payrolls/i.test(t)) return '非農就業：就業太強代表不急著降息，對幣圈偏空；太弱則市場預期降息，偏利多。公布當下常有插針。';
  if(/Unemployment|Jobless/i.test(t)) return '失業／領失業金人數：數字變差代表經濟轉弱、降息機會變大；變好則相反。';
  if(/GDP/i.test(t)) return '經濟成長：大幅高於或低於預測都會影響利率預期，進而帶動美元和幣價。';
  if(/PMI|ISM/i.test(t)) return '景氣指標：50 以上代表擴張、以下代表收縮，影響市場對經濟和利率的預期。';
  if(/FOMC|Fed|Powell/i.test(t)) return '聯準會相關：任何對利率方向的暗示都可能讓 BTC 短時間大幅波動。';
  if(/Speaks|Press Conference|Testimony|Statement/i.test(t)) return '官員談話或聲明：可能暗示未來利率方向，盤中容易突然拉扯，持倉要確認止損已掛。';
  if(/Retail Sales/i.test(t)) return '零售銷售：反映消費強弱，影響經濟和利率預期。';
  return '重要經濟數據：公布前後 30 分鐘波動可能放大，避免剛好在公布前進場。'; }
function renderCalHero(list,now){
  const box=$('calHero'), next=list.find(e=>e.ts>now&&e.rank>=3)||list.find(e=>e.ts>now);
  if(!next){ box.hidden=true; return; } box.hidden=false;
  const day=new Date(now), sod=new Date(day.getFullYear(),day.getMonth(),day.getDate()).getTime();
  const today=list.filter(e=>e.ts>=sod&&e.ts<sod+864e5&&e.rank>=3).length, left=list.filter(e=>e.ts>now&&e.rank>=3).length, us=list.filter(e=>e.ts>now&&e.country==='USD'&&e.rank>=3).length;
  const soon=next.ts-now<3600e3;
  box.innerHTML=`<div class="ch-next"><div class="k">${soon?'⚠ 一小時內公布':'下一個重要數據'}</div>
    <div class="t">${FLAG[next.country]||''} ${esc(next.countryZh)}・${esc(next.titleZh)}</div>
    <div class="cd">${until(next.ts-now).replace(/後$/,'')}</div><div class="meta">${calFmt(next.ts,{month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit'})} 公布${next.alert?'・會推播提醒':''}</div>
    ${next.forecast||next.previous?`<div class="fp"><span>預測 <b>${esc(next.forecast||'—')}</b></span><span>前值 <b>${esc(next.previous||'—')}</b></span></div>`:''}
    <div class="why">💡 ${calWhy(next)}</div></div>
    <div class="ch-sum"><div class="ch-stats"><div><b>${today}</b><span>今天高影響</span></div><div><b>${left}</b><span>接下來高影響</span></div><div><b>${us}</b><span>其中美國的</span></div></div>
    <div class="ch-tip"><b>怎麼用：</b>美國的高影響數據（利率、CPI、非農）對加密貨幣影響最大。公布前 30 分鐘避免新開倉，已經有單的確認止損有掛；公布後等第一根 15 分 K 收完再判斷方向。</div></div>`;
}
function renderCal(){
  if(Cal.tab==='earn'){ $('calHero').hidden=true; $('calLegend').hidden=true; return renderEarn(); }
  $('calFilters').hidden=false; $('calLegend').hidden=false;
  document.querySelectorAll('[data-cc]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.cc===Cal.cc));
  document.querySelectorAll('[data-imp]').forEach(b=>b.setAttribute('aria-pressed',+b.dataset.imp===Cal.imp));
  if(!Cal.ok){ $('calNext').textContent= DataSource.mode==='live'?'暫時抓不到日曆，稍後會自動重試':'數據日曆需要連上後端，在你的 Render 網站上會顯示';
    $('calBody').innerHTML='<div class="cal-empty">沒有日曆資料。</div>'; renderCalWarn(); return; }
  const now=Date.now(), list=calView(), next=list.find(e=>e.ts>now);
  renderCalHero(list,now);
  const badge=$('calBadge'); badge.hidden=!next;
  if(next){ const m=Math.round((next.ts-now)/60000); badge.textContent= m<60? `${m} 分` : m<1440? `${Math.floor(m/60)}h${String(m%60).padStart(2,'0')}` : `${Math.floor(m/1440)} 天`;
    badge.classList.toggle('soon',m<60); $('calBtn').title=`下一個：${next.countryZh} ${next.titleZh}`; }
  $('calNext').innerHTML = next ? `下一個：<b>${next.countryZh} ${next.titleZh}</b> · ${calFmt(next.ts,{weekday:'short',hour:'2-digit',minute:'2-digit'})} · ${until(next.ts-now)}` : (Cal.error? '日曆更新失敗，顯示的是舊資料' : '這段期間沒有符合條件的數據');
  if(!list.length){ $('calBody').innerHTML='<div class="cal-empty">這週沒有符合篩選的數據。</div>'; renderCalWarn(); return; }
  let day='', html='';
  for(const e of list){
    const d=calFmt(e.ts,{month:'numeric',day:'numeric',weekday:'short'}); if(d!==day){ day=d; const td=calFmt(now,{month:'numeric',day:'numeric',weekday:'short'}), tm=calFmt(now+864e5,{month:'numeric',day:'numeric',weekday:'short'}); html+=`<div class="cal-day ${d===td?'today':''}">${d===td?'今天　':d===tm?'明天　':''}${d}</div>`; }
    const cls=e.ts<now-60000?'past':(e.ts-now<3600e3?'soon':'');
    const imp={3:'h',2:'m',1:'l'}[e.rank]||'';
    html+=`<div class="cal-row ${cls}"><span class="tm">${calFmt(e.ts,{hour:'2-digit',minute:'2-digit'})}</span><span class="cc"><span class="fl">${FLAG[e.country]||''}</span>${e.countryZh}</span>
      <span class="imp ${imp}" title="${e.impact}"><i></i><i></i><i></i></span>
      <span class="tt">${e.titleZh}${e.alert?'<span class="bell" title="會推播到手機">● 推播</span>':''}${e.titleZh!==e.title?`<small>${e.title}</small>`:''}</span>
      <span class="fv">預測 <b>${e.forecast||'—'}</b></span><span class="fv">前值 <b>${e.previous||'—'}</b></span></div>`;
  }
  $('calBody').innerHTML=html; renderCalWarn();
}
// ---- 上方按鈕開關面板（一次只開一個） ----
// ---- 分頁：左側選單每個按鈕一頁（網址 #stats 這種，上一頁可以回去） ----
const VIEWS={home:['homeBtn','globeModal'],room:['roomBtn',null],track:['trackBtn',null],analyst:['anBtn','anView'],stats:['statsBtn','statsPane'],journal:['journalBtn','journalPane'],cal:['calBtn','calPane'],bt:['btBtn','btPane'],alerts:['alertsBtn','alertsPane'],risk:['riskBtn','riskPane'],coin:[null,'coinView'],rules:['rulesBtn','rulesPane']};
const PANE2VIEW=Object.fromEntries(Object.entries(VIEWS).filter(([,v])=>v[1]).map(([k,v])=>[v[1],k]));
const onOpen={coinView:()=>{ if(window.__coin) window.__coin.load(); },alertsPane:()=>{ Feed.seen=Date.now(); store.set('smc-seen',Feed.seen); setTimeout(renderAlerts,1500); }, statsPane:()=>loadStats(), journalPane:()=>loadJournal(), anView:()=>{ renderAnalyst(); loadSent(); }};
let view='home';
function go(v,push=true){
  if(v==='globe') v='home';
  let arg=null; if(v&&v.startsWith('coin/')){ arg=decodeURIComponent(v.slice(5)); v='coin'; if(window.__coin) window.__coin.set(arg); }
  if(!VIEWS[v] || ((v==='bt'||v==='track'||v==='stats'||v==='journal') && $(VIEWS[v][0]).hidden && meKnown)) v='room'; view=v; document.querySelector('.wrap').dataset.view=v;
  for(const [k,[bt,el]] of Object.entries(VIEWS)){ const on=k===v; if(el) $(el).hidden=!on; const b=$(bt); if(b){ b.removeAttribute('aria-expanded'); if(on) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); } }
  if(typeof Globe!=='undefined'){ if(v==='home') Globe.show(); else Globe.hide(); }
  const el=VIEWS[v][1]; if(el&&onOpen[el]) onOpen[el](); if(v==='room'||v==='track'){ requestAnimationFrame(()=>alignSide()); try{ renderPositions(); }catch(e){} }
  if(push){ const h=v==='home'?'':'#'+(v==='coin'&&window.__coin?'coin/'+window.__coin.sym:v); if(location.hash!==h) history.pushState(null,'',h||location.pathname); }
  if(v==='coin'){ const rb=$('roomBtn'); if(rb) rb.setAttribute('aria-current','page'); }
  scrollTo({top:0});
}
function openDrawer(id){ go(PANE2VIEW[id]||'home'); }
for(const [k,[bt]] of Object.entries(VIEWS)) if($(bt)) $(bt).onclick=()=>go(k);
addEventListener('popstate',()=>go(location.hash.slice(1)||'home',false));
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>go('room'));
document.addEventListener('keydown',e=>{ if(e.key!=='Escape') return; if(!$('postModal').hidden){ $('postModal').hidden=true; return; } if(!$('detailModal').hidden){ closeDetail(); return; } if(view!=='home' && view!=='room') go('room'); });

// 下單前自檢：一小時內有美國高影響數據就提醒
function renderCalWarn(){
  const now=Date.now(), e=Cal.events.find(x=>x.country==='USD' && x.rank>=3 && x.ts>now && x.ts-now<3600e3);
  $('calWarn').hidden=!e; if(e) $('calWarn').textContent=`⚠ ${until(e.ts-now)}公布 ${e.countryZh} ${e.titleZh}，波動大：避免數據前進場，持倉確認止損已掛。`;
}
document.querySelectorAll('[data-cc]').forEach(b=>b.onclick=e=>{ e.preventDefault(); e.stopPropagation(); Cal.cc=b.dataset.cc; store.set('smc-cal-cc',Cal.cc); renderCal(); });
document.querySelectorAll('[data-imp]').forEach(b=>b.onclick=e=>{ e.preventDefault(); e.stopPropagation(); Cal.imp=+b.dataset.imp; store.set('smc-cal-imp',Cal.imp); renderCal(); });
setInterval(renderCal,30000); setInterval(loadCal,15*60000);


// ================= 提醒中心（鈴鐺） =================
const Feed={ items:[], settings:null, locked:false, lossStreak:0, seen:+(store.get('smc-seen')||0), notified:store.get('smc-notified'), telegram:false, discord:false, storage:'', persistent:false };
const TYPE_ZH={signal:'訊號成立',near:'接近進場',result:'訊號結果',calendar:'數據',earnings:'財報'};
const esc=t=>String(t==null?'':t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function loadAlerts(poll){
  if(DataSource.mode!=='live'){ renderAlerts(); return; }
  try{ const r=await fetch('api/alerts',{cache:'no-store'}); if(!r.ok) return; const j=await r.json();
    Object.assign(Feed,{items:j.feed||[], settings:j.settings, locked:j.locked, lossStreak:j.lossStreak, telegram:j.telegram, discord:j.discord, storage:j.storage, persistent:j.persistent});
    browserNotify();
  }catch(e){}
  renderAlerts(); renderLock(); gate();
}
function browserNotify(){
  const newest=Feed.items.length? Feed.items[0].t : 0;
  if(Feed.notified==null){ Feed.notified=newest; store.set('smc-notified',newest); return; }
  const fresh=Feed.items.filter(i=>i.t>Feed.notified).reverse();
  if(fresh.length){ Feed.notified=newest; store.set('smc-notified',newest);
    if('Notification' in window && Notification.permission==='granted') fresh.slice(-5).forEach(i=>{ try{ new Notification(i.title.replace(/<[^>]+>/g,''),{body:i.body,tag:i.id}); }catch(e){} });
    showToast(fresh[fresh.length-1].title); }
}
function renderAlerts(){
  renderFeedBox();
  const unread=Feed.items.filter(i=>i.t>Feed.seen).length;
  $('alertBadge').hidden=!unread; $('alertBadge').textContent=unread>99?'99+':unread;
  const st=Feed.settings;
  if(st){ $('as_signal').checked=st.signal; $('as_near').checked=st.near; $('as_nearPct').value=st.nearPct; $('as_calendar').checked=st.calendar; $('as_result').checked=st.result; }
  const live=DataSource.mode==='live';
  $('alertForm').querySelectorAll('input,button').forEach(el=>{ if(el.id!=='notifyBtn') el.disabled=!live; });
  $('alertStatus').innerHTML = !live ? '示範模式：提醒只顯示在這裡。用你的 Render 網站開啟才會推到手機。'
    : [Feed.discord?'Discord：已設定':'Discord：還沒設定（Render 加上 DISCORD_WEBHOOK_URL）', ...(Feed.telegram?['Telegram：已設定']:[]),
       `資料儲存：${esc(Feed.storage)}`, 'Notification' in window ? `瀏覽器通知：${{granted:'已開啟',denied:'被封鎖（到瀏覽器網站設定開啟）',default:'未開啟'}[Notification.permission]}`:''].filter(Boolean).join('<br>');
  $('feed').innerHTML = Feed.items.length ? Feed.items.slice(0,100).map(i=>`<div class="feed-item ${i.t>Feed.seen?'unread':''}">
      <span class="tm">${hhmm(new Date(i.t))}<span class="tp">${new Date(i.t).toLocaleDateString('zh-TW',{month:'numeric',day:'numeric'})}</span></span>
      <div><b>${esc(i.title)}</b>${i.muted?'<span class="mut">風控鎖住，未推播</span>':''}<span class="tp">${TYPE_ZH[i.type]||''}</span><p>${esc(i.body)}</p></div></div>`).join('')
    : '<div class="cal-empty">還沒有提醒。有新訊號、價格接近進場區、或重要數據快公布時，會出現在這裡。</div>';
}
$('alertForm').addEventListener('submit',async e=>{ e.preventDefault();
  const body={signal:$('as_signal').checked, near:$('as_near').checked, nearPct:+$('as_nearPct').value||0.3, calendar:$('as_calendar').checked, result:$('as_result').checked};
  const r=await adminFetch('api/alert-settings',{method:'POST',body:JSON.stringify(body)});
  if(r&&r.ok){ Feed.settings=await r.json(); showToast('提醒設定已儲存'); renderAlerts(); } });
$('notifyBtn').onclick=async()=>{ if(!('Notification' in window)) return showToast('這個瀏覽器不支援通知');
  const p=await Notification.requestPermission(); showToast(p==='granted'?'瀏覽器通知已開啟（網頁開著時會跳通知）':'瀏覽器通知沒有開啟'); renderAlerts(); };
$('tgTestBtn').onclick=async()=>{ const r=await adminFetch('api/test-alert',{method:'POST'}); if(!r) return; const j=await r.json().catch(()=>({}));
  showToast(r.ok? (j.ok?'測試訊息已送出，去 Discord 看看':'送出失敗，檢查 Webhook 網址') : (j.error||'送出失敗')); };
function renderLock(){
  $('lockBar').hidden=!Feed.locked;
  if(Feed.locked) $('lockBar').textContent=`🔒 今天已連虧 ${Feed.lossStreak} 筆：風控鎖啟動，進場提醒暫停推播。休息，明天再來。`;
}

// ================= 匯出 CSV（Excel 可直接開，含中文） =================
function downloadCSV(name, header, rows){
  const cell=v=>{ const t=v==null?'':String(v); return /[",\n]/.test(t)? `"${t.replace(/"/g,'""')}"` : t; };
  const csv='\ufeff'+[header,...rows].map(r=>r.map(cell).join(',')).join('\r\n');
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  a.download=`${name}-${new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'})}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
const tw=ts=>ts? new Date(ts).toLocaleString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,16) : '';
async function exportSignals(){
  const s=await (await fetch('api/stats?all=1',{cache:'no-store'})).json();
  downloadCSV('訊號紀錄',['訊號時間','幣種','方向','進場','止損','目標','RR','結果','R','進場時間','結束時間','警告'],
    s.recent.slice().reverse().map(x=>[tw(x.createdAt),x.sym,x.dir>0?'多':'空',x.entry,x.stop,x.target,x.rr&&x.rr.toFixed(2),ST_ZH[x.status],x.R??'',tw(x.filledAt),tw(x.closedAt),(x.flags||[]).join('；')]));
}
async function exportJournal(){
  const r=await adminFetch('api/journal?all=1',{cache:'no-store'}); if(!r||!r.ok) return;
  const j=await r.json();
  downloadCSV('交易紀錄',['時間','幣種','方向','盈虧 USDT','照訊號','備註'], j.trades.slice().reverse().map(t=>[tw(t.at),t.sym,t.dir>0?'多':'空',t.pnl,t.followedSignal?'是':'',t.note]));
}

// ================= 歷史回測 =================
const BT={cache:{}, running:false, last:null};
async function btData(sym, days){
  const mtf=rules.model==='mtf', k=`${sym}|${days}|${mtf?'m15':''}`; if(BT.cache[k]) return BT.cache[k];
  if(DataSource.mode!=='live'){ if(mtf){ const m=DataSource.m15(sym); return BT.cache[k]={ltf:m, htf:SMC.aggregate(m,16)}; } const l=DataSource.ltf(sym); return BT.cache[k]={ltf:l, htf:SMC.aggregate(l,4)}; }
  const r=await fetch(`api/history?sym=${encodeURIComponent(sym)}&days=${days}${mtf?'&m15=1':''}`,{cache:'no-store'});
  const j=await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error||`HTTP ${r.status}`);
  return BT.cache[k]= mtf? {ltf:unpack(j.m15||[]), htf:unpack(j.htf)} : {ltf:unpack(j.ltf), htf:unpack(j.htf)};
}
function btProgress(p,txt){ $('btProg').hidden=false; $('btBar').style.width=`${Math.round(p*100)}%`; $('btTxt').textContent=txt; }
// 下載歷史（同時 3 個；下載過的直接用暫存）
async function btLoad(days, n, share=0.6){
  const syms=[...new Set(['BTC',...DataSource.list])].slice(0,Math.max(n,1));
  const data={}, failed=[]; let done=0; const q=[...syms];
  await Promise.all([0,1,2].map(async()=>{ while(q.length){ const sym=q.shift();
    try{ data[sym]=await btData(sym,days); }catch(err){ failed.push(`${sym}：${err.message}`); }
    done++; btProgress(done/syms.length*share, `下載歷史 K 線 ${done}/${syms.length}（${sym}）`); } }));
  return {data, syms, failed};
}
function btSpan(data){ return Object.values(data).reduce((a,d)=>{ const l=d.ltf; return l.length>300? [Math.min(a[0],l[300].t), Math.max(a[1],l[l.length-1].t)] : a; },[Infinity,0]); }
function btRunAll(syms, data, rule, opt){ let trades=[]; for(const sym of syms){ if(!data[sym]) continue; trades=trades.concat(SMC.backtest(sym,data[sym].ltf,data[sym].htf,rule,opt).trades); } return trades; }
function btLock(on, label){ BT.running=on; $('btRun').disabled=on; $('btOpt').disabled=on; if(label) (label==='opt'?$('btOpt'):$('btRun')).textContent= on? '計算中…' : (label==='opt'?'自動找最佳參數':'開始回測'); }

$('btForm').addEventListener('submit',async e=>{ e.preventDefault(); if(BT.running) return;
  btLock(true,'run');
  let days=+$('btDays').value; const n=+$('btN').value, fee=+$('btFee').value||0, wait=+$('btWait').value||24;
  if(rules.model==='mtf' && days>90){ days=90; showToast('4H→15M 模型要抓 15M K 線，回測最多 90 天'); }
  try{
    const {data, syms, failed}=await btLoad(days,n);
    // 2. 逐幣回測
    const ruleSnap={...rules};
    const btcDirAt = data.BTC ? SMC.trendSeries(data.BTC.htf, ruleSnap) : null;
    let trades=[], i=0;
    for(const sym of syms){ i++; if(!data[sym]) continue;
      btProgress(0.6+i/syms.length*0.4, `計算中 ${i}/${syms.length}（${sym}）`); await new Promise(r=>setTimeout(r));
      const r=SMC.backtest(sym, data[sym].ltf, data[sym].htf, ruleSnap, {feePct:fee, maxWait:wait, btcDirAt});
      trades=trades.concat(r.trades); }
    const span = btSpan(data);
    BT.last={trades, rules:ruleSnap, days, syms:syms.filter(x=>data[x]), failed, fee, span};
    btProgress(1, `完成：${BT.last.syms.length} 個幣、${trades.length} 個訊號`);
    renderBT();
  }catch(err){ showToast('回測失敗：'+err.message); }
  finally{ btLock(false,'run'); }
});

// ---- 自動找最佳參數：跑一批組合，前後兩段都要賺才算穩 ----
const OPT_GRID={ minScore:[0,1,2,3,4], beAt:[0,0.5], pattern:['engulf','both'], stopMode:['ob','swing'] };
const optLabel=g=>[`加分 ≥ ${g.minScore}`, g.beAt>0?`到 ${Math.round(g.beAt*100)}% 移保本`:'不移保本', g.pattern==='both'?'吞沒或 Pin bar':'只看吞沒', `止損：${{swing:'1H 波段點',leg:'推動起點',ob:'OB 外側'}[g.stopMode]}`];
$('btOpt').onclick=async()=>{ if(BT.running) return; btLock(true,'opt');
  const days=+$('btDays').value, n=+$('btN').value, fee=+$('btFee').value||0, wait=+$('btWait').value||24;
  try{
    const {data, syms, failed}=await btLoad(days,n,0.25);
    const base={...rules}, combos=[];
    for(const ms of OPT_GRID.minScore) for(const be of OPT_GRID.beAt) for(const pt of OPT_GRID.pattern) for(const sm of OPT_GRID.stopMode)
      combos.push({...base, minScore:ms, beAt:be, pattern:pt, stopMode:sm});
    const span=btSpan(data), mid=(span[0]+span[1])/2, out=[];
    for(let k=0;k<combos.length;k++){
      btProgress(0.25+k/combos.length*0.75, `測試第 ${k+1}/${combos.length} 組：${optLabel(combos[k]).join('、')}`); await new Promise(r=>setTimeout(r));
      const g=combos[k], btcDirAt= data.BTC? SMC.trendSeries(data.BTC.htf,g) : null;
      const trades=btRunAll(syms,data,g,{feePct:fee,maxWait:wait,btcDirAt});
      const st=btStats(trades), res=trades.filter(t=>t.R!=null);
      const R1=res.filter(t=>t.t<mid).reduce((a,t)=>a+t.R,0), R2=res.filter(t=>t.t>=mid).reduce((a,t)=>a+t.R,0);
      out.push({g, st, R1, R2, stable: R1>0 && R2>0 && st.resolved>=30});
    }
    out.sort((a,b)=> (b.stable-a.stable) || (b.st.totalR-a.st.totalR));
    BT.opt={out, days, fee, syms:syms.filter(x=>data[x]), failed, span};
    btProgress(1, `完成：測了 ${out.length} 組參數`);
    renderOpt();
  }catch(err){ showToast('最佳化失敗：'+err.message); }
  finally{ btLock(false,'opt'); }
};
function renderOpt(){
  const O=BT.opt; if(!O) return; const f2=v=>(v>0?'+':'')+v.toFixed(2);
  const nStable=O.out.filter(x=>x.stable).length;
  const rows=O.out.map((x,i)=>`<tr class="${i===0&&x.stable?'best':''}"><td class="num">${i+1}</td><td><div class="chips">${optLabel(x.g).map(c=>`<span>${c}</span>`).join('')}</div></td>
    <td class="num">${x.st.resolved}</td><td class="num">${pct(x.st.winRate)}</td>
    <td class="num" style="color:var(${x.st.totalR>0?'--long':'--short'})">${f2(x.st.totalR)}</td>
    <td class="num">${x.st.pf==null?'—':x.st.pf===Infinity?'∞':x.st.pf.toFixed(2)}</td><td class="num">${f2(x.st.maxDD)}</td><td class="num">${x.st.maxStreak}</td>
    <td class="num">${f2(x.R1)} / ${f2(x.R2)}</td><td>${x.stable?'<span class="opt-ok">✓ 穩</span>':`<span class="opt-no">${x.st.resolved<30?'樣本少':'不穩'}</span>`}</td>
    <td><button class="btn" type="button" data-opt="${i}">套用並查看</button></td></tr>`).join('');
  $('btOut').innerHTML=`<div><h3>參數排行（${O.out.length} 組・${O.syms.length} 個幣・最近 ${O.days} 天）</h3>
    <p class="hint">「穩」= 前半段和後半段都賺錢、而且至少 30 筆已結算。只在某一段賺的組合，多半是剛好貼合那段行情，實盤容易失效。排序：先看穩不穩，再看累計 R。${nStable?'':'<br><b>這次沒有任何一組是穩的</b>：代表目前的策略在這段期間不夠可靠，建議換更長期間（180 天）再試，或回頭調整進場條件。'}</p>
    <div class="tbl-wrap"><table class="mtable"><thead><tr><th class="num">#</th><th>設定</th><th class="num">已結算</th><th class="num">勝率</th><th class="num">累計 R</th><th class="num">獲利因子</th><th class="num">最大回撤</th><th class="num">最大連虧</th><th class="num">前半 / 後半 R</th><th>穩定</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>
    <p class="hint">其他參數沿用目前設定（${{long:'只做多',short:'只做空'}[rules.side]||'多空都做'}、逆 BTC：${{warn:'只標示',block:'濾掉',off:'不管'}[rules.btcFilter]}、止損緩衝 ${rules.stopBuf}%、RR ≥ ${rules.minRR}、目標 ${rules.target==='swing'?'1H 前高/低':'H4 極值'}）。手續費 ${O.fee}%×2。過去表現不代表未來結果。</p>`;
  $('btOut').querySelectorAll('[data-opt]').forEach(bn=>bn.onclick=()=>{ const g=O.out[+bn.dataset.opt].g;
    rules={...DEFAULTS,...g}; store.set('smc-rules-v11',rules); syncForm(); scan();
    showToast('已套用到畫面上的策略參數。確認沒問題後，記得到「策略參數」按「套用到推播」');
    $('btForm').requestSubmit ? $('btForm').requestSubmit() : $('btForm').dispatchEvent(new Event('submit',{cancelable:true})); });
}
function btStats(trades){
  const done=trades.filter(t=>t.R!=null), wins=done.filter(t=>t.R>0);
  const sumW=wins.reduce((a,t)=>a+t.R,0), sumL=done.filter(t=>t.R<=0).reduce((a,t)=>a+t.R,0);
  const seq=done.slice().sort((a,b)=>a.closedT-b.closedT);
  let eq=0, peak=0, dd=0, streak=0, maxStreak=0; const curve=[];
  for(const t of seq){ eq+=t.R; peak=Math.max(peak,eq); dd=Math.min(dd,eq-peak); streak= t.R<=0? streak+1 : 0; maxStreak=Math.max(maxStreak,streak); curve.push({t:t.closedT,eq}); }
  return { n:trades.length, resolved:done.length, winRate: done.length? wins.length/done.length : null, avgR: done.length? (sumW+sumL)/done.length : null,
    totalR: sumW+sumL, pf: sumL<0? sumW/-sumL : (sumW>0? Infinity : null), maxDD: dd, maxStreak, curve,
    be: done.filter(t=>t.status==='be').length, missed: trades.filter(t=>t.status==='missed').length, expired: trades.filter(t=>t.status==='expired').length, open: trades.filter(t=>t.status==='open').length };
}
function btGroup(trades, key){
  const m={}; for(const t of trades){ if(t.R==null) continue; const g=key(t); (m[g] ||= []).push(t); }
  return Object.entries(m).map(([g,a])=>({g, n:a.length, winRate:a.filter(t=>t.R>0).length/a.length, R:a.reduce((x,t)=>x+t.R,0)}));
}
function renderBT(){
  const L=BT.last; if(!L) return;
  const s=btStats(L.trades), f2=v=>v==null?'—':(v>0?'+':'')+v.toFixed(2);
  const tile=(l,v,c='')=>`<div class="tile"><div class="label">${l}</div><div class="n ${c}">${v}</div></div>`;
  const tbl=(t,a,sort)=>{ a.sort(sort||((x,y)=>y.n-x.n)); return `<div><h3>${t}</h3>${a.length?`<table class="mtable"><thead><tr><th></th><th class="num">筆數</th><th class="num">勝率</th><th class="num">累計 R</th></tr></thead><tbody>${a.map(x=>`<tr><td>${esc(x.g)}</td><td class="num">${x.n}</td><td class="num">${pct(x.winRate)}</td><td class="num" style="color:var(${x.R>0?'--long':x.R<0?'--short':'--muted'})">${f2(x.R)}</td></tr>`).join('')}</tbody></table>`:'<p class="hint">沒有已結算的訊號</p>'}</div>`; };
  const month=t=>new Date(t.t).toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}).slice(0,7);
  const r=L.rules, cmp=[...ruleChips(r), `手續費 ${L.fee}%×2`];
  const ST={win:'✅ 目標',loss:'❌ 止損',be:'🛡 保本',tp1:'💰 平一半後保本',missed:'錯過',expired:'過期',open:'持倉中',pending:'等待'};
  const rows=L.trades.slice().sort((a,b)=>b.t-a.t).slice(0,200).map(t=>`<tr><td class="num">${new Date(t.t).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</td><td><b>${esc(t.sym)}</b>${t.againstBtc?' <span class="pill">逆BTC</span>':''}</td><td><span class="dir ${t.dir>0?'L':'S'}">${t.dir>0?'多':'空'}</span></td>
    <td class="num">${t.q!=null?`<span class="qs g${t.grade}">${t.q}</span>`:'—'}</td><td class="num">${fp(t.entry)}</td><td class="num">${fp(t.stop)}</td><td class="num">${fp(t.target)}</td><td class="num">${t.rr.toFixed(2)}</td><td>${t.R!=null?`<span class="pill ${t.R>0?'win':t.status==='be'?'':'loss'}">${t.status==='be'?'保本 ':t.status==='tp1'?'平一半 ':''}${f2(t.R)}R</span>`:`<span class="pill">${ST[t.status]}</span>`}</td></tr>`).join('');
  const sp=L.span[0]<Infinity? `${new Date(L.span[0]).toLocaleDateString('zh-TW')} – ${new Date(L.span[1]).toLocaleDateString('zh-TW')}` : '';
  $('btOut').innerHTML=`
    <div class="bt-cmp">${cmp.map(x=>`<span>${x}</span>`).join('')}<span>${L.syms.length} 個幣 · ${sp}</span></div>
    <div class="tiles">${tile('訊號數',s.n)}${tile('已結算',s.resolved)}${tile('勝率',pct(s.winRate))}${tile('平均 R',f2(s.avgR),s.avgR>0?'pos':s.avgR<0?'neg':'')}${tile('累計 R',f2(s.totalR),s.totalR>0?'pos':s.totalR<0?'neg':'')}${tile('獲利因子',s.pf==null?'—':s.pf===Infinity?'∞':s.pf.toFixed(2))}${tile('最大回撤',s.maxDD?f2(s.maxDD)+'R':'0R','neg')}${tile('最大連虧',s.maxStreak+' 筆')}${r.beAt>0?tile('保本出場',s.be+' 筆'):''}</div>
    <div><h3>資金曲線（累計 R，依出場時間）</h3><canvas id="btEq" aria-label="回測累計 R 曲線"></canvas></div>
    <div class="split">${tbl('依方向',btGroup(L.trades,t=>t.dir>0?'做多':'做空'))}${tbl('順 / 逆 BTC 大盤',btGroup(L.trades,t=>t.againstBtc?'逆 BTC':'順 BTC'))}${tbl('依月份',btGroup(L.trades,month),(a,b)=>a.g.localeCompare(b.g))}</div>
    <div class="split">${tbl('依進場區',btGroup(L.trades,t=>t.zone==='fvg'?'FVG 進場':'OB 進場'))}${tbl('依品質分數',btGroup(L.trades,t=>t.grade?`${t.grade}（${{S:'70+',A:'55–69',B:'40–54',C:'<40'}[t.grade]} 分）`:'—'),(a,b)=>a.g.localeCompare(b.g))}</div>
    <div class="split">${tbl('表現最好的幣',btGroup(L.trades,t=>t.sym),(a,b)=>b.R-a.R)}</div>
    <div><h3>訊號明細（最新 200 筆）</h3><div class="tbl-wrap"><table class="mtable"><thead><tr><th>時間</th><th>幣種</th><th>方向</th><th class="num">分數</th><th class="num">進場</th><th class="num">止損</th><th class="num">目標</th><th class="num">RR</th><th>結果</th></tr></thead><tbody>${rows||''}</tbody></table></div></div>
    <div><button class="btn" type="button" id="btCsv">匯出全部回測明細（CSV）</button></div>
    <p class="hint">錯過 ${s.missed}・過期 ${s.expired}・資料結束時仍持倉 ${s.open}（不計入勝率）。${r.beAt>0?`保本出場算 0R（扣手續費後略負），勝率只算打到目標的單；最大連虧把保本也算進「沒賺」。`:''}同一根 K 棒同時碰到止損與目標保守算止損；進場後下一根才可能打到目標。${L.failed.length?`<br>抓不到資料：${esc(L.failed.slice(0,5).join('；'))}`:''}${DataSource.mode!=='live'?'<br>示範模式：用的是程式產生的 K 線，只有約 20 天。':''}<br>過去表現不代表未來結果。</p>`;
  $('btCsv').onclick=()=>downloadCSV('回測明細',['訊號時間','幣種','方向','品質分數','進場','止損','目標','RR','結果','R','逆BTC','回撤位置'],
    L.trades.slice().sort((a,b)=>a.t-b.t).map(t=>[tw(t.t),t.sym,t.dir>0?'多':'空',t.q??'',t.entry,t.stop,t.target,t.rr.toFixed(2),ST[t.status],t.R!=null?t.R.toFixed(3):'',t.againstBtc?'是':'',t.retr!=null?(t.retr*100).toFixed(0)+'%':'']));
  drawEquity(s.curve);
}
function drawEquity(curve){
  const cv=$('btEq'); if(!cv) return; const dpr=window.devicePixelRatio||1, W=cv.clientWidth, H=cv.clientHeight; cv.width=W*dpr; cv.height=H*dpr;
  const g=cv.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
  const css=getComputedStyle(document.documentElement), C=k=>css.getPropertyValue(k).trim();
  if(!curve.length){ g.fillStyle=C('--muted'); g.font='13px "Noto Sans TC",sans-serif'; g.fillText('沒有已結算的訊號',16,30); return; }
  const pts=[{eq:0},...curve], lo=Math.min(0,...pts.map(p=>p.eq)), hi=Math.max(0,...pts.map(p=>p.eq)), pad=(hi-lo||1)*0.1;
  const L=44, R=12, T=12, B=18, x=i=>L+i/(pts.length-1||1)*(W-L-R), y=v=>T+(hi+pad-v)/((hi+pad)-(lo-pad))*(H-T-B);
  g.font='11px "JetBrains Mono",monospace'; g.textBaseline='middle'; g.fillStyle=C('--muted'); g.strokeStyle=C('--line');
  for(let k=0;k<=4;k++){ const v=lo-pad+((hi+pad)-(lo-pad))*k/4, yy=Math.round(y(v))+.5; g.beginPath(); g.moveTo(L,yy); g.lineTo(W-R,yy); g.stroke(); g.fillText(`${v>0?'+':''}${v.toFixed(1)}R`,4,yy); }
  g.strokeStyle=C('--muted'); g.setLineDash([3,3]); g.beginPath(); g.moveTo(L,y(0)); g.lineTo(W-R,y(0)); g.stroke(); g.setLineDash([]);
  const last=pts[pts.length-1].eq, col= last>=0? C('--long') : C('--short');
  g.beginPath(); pts.forEach((p,i)=>i?g.lineTo(x(i),y(p.eq)):g.moveTo(x(i),y(p.eq))); g.lineTo(x(pts.length-1),y(0)); g.lineTo(x(0),y(0)); g.closePath(); g.globalAlpha=.12; g.fillStyle=col; g.fill(); g.globalAlpha=1;
  g.strokeStyle=col; g.lineWidth=2; g.beginPath(); pts.forEach((p,i)=>i?g.lineTo(x(i),y(p.eq)):g.moveTo(x(i),y(p.eq))); g.stroke(); g.lineWidth=1;
  g.fillStyle=col; g.beginPath(); g.arc(x(pts.length-1),y(last),3.5,0,7); g.fill();
}
window.addEventListener('resize',()=>{ if(!$('btPane').hidden && BT.last) drawEquity(btStats(BT.last.trades).curve); });

// ================= 成績單 =================
const ST_ZH={skipped:'持倉已滿沒做',pending:'等待進場',filled:'已進場',win:'獲利出場',loss:'打到止損',be:'保本出場',tp1:'平一半後保本',missed:'沒回進場就走了',expired:'24h 未成交'};
const pct=v=>v==null?'—':`${(v*100).toFixed(0)}%`;
// 實盤表現：扣成本 R、資金曲線、跟回測對照、停用警示
function perfHtml(P){
  if(!P||!P.models) return '';
  const sg=v=>v==null?'—':`${v>0?'+':''}${v}`;
  const card=(k)=>{ const x=P.models[k], b=x.bench;
    const t=(l,v,sub='',c='')=>`<div class="pt"><span>${l}</span><b class="${c}">${v}</b>${sub?`<i>${sub}</i>`:''}</div>`;
    return `<div class="perf-card"><div class="ph"><b>${k==='signal'?'⚡':'📈'} ${b.name}</b><span class="lamp ${x.lamp}">${{red:'停用警示',grey:'樣本不足',yellow:'低於預期',green:'正常'}[x.lamp]}</span></div>
      <p class="lamp-txt">${esc(x.lampTxt)}</p>
      <div class="pts">${t('已結算',x.n,`持倉中 ${x.open} 筆`)}${t('扣成本累計',sg(x.net)+'R',`未扣 ${sg(x.gross)}R・成本 −${x.cost}R`,x.net>0?'pos':x.net<0?'neg':'')}
      ${t('每筆期望值',x.exp==null?'—':sg(x.exp)+'R',`回測 +${b.exp}R`,x.exp>0?'pos':x.exp<0?'neg':'')}${t('獲利因子',x.pf==null?'—':x.pf,'總賺 ÷ 總賠，>1 才賺')}
      ${t('最大回撤',x.maxDD+'R',`回測 ${b.dd}R・停用線 ${b.stop}R`,x.maxDD<=b.stop?'neg':'')}${t('目前回撤',x.curDD+'R')}
      ${t('勝率（扣成本）',pct(x.winRate))}${t('最長連虧',x.maxStreak+' 筆')}${t('平均持倉',x.avgHold==null?'—':x.avgHold+' 小時')}</div>
      <p class="hint" style="margin:6px 0 0">回測基準：${esc(b.src)}</p></div>`; };
  // 資金曲線（R）
  const lines=[['all','合計','var(--fg)'],['trend','📈趨勢','#4f8bd6'],['signal','⚡訊號','var(--accent)']].map(([k,n,c])=>({n,c,pts:k==='all'?P.all.curve:P.models[k].curve})).filter(l=>l.pts.length);
  let svg='<p class="hint">還沒有已結算的單，第一筆結單後這裡會畫出資金曲線。</p>';
  if(lines.length){ const all=lines.flatMap(l=>l.pts), t0=Math.min(...all.map(p=>p[0])), t1=Math.max(...all.map(p=>p[0]),t0+1), lo=Math.min(0,...all.map(p=>p[1])), hi=Math.max(0,...all.map(p=>p[1])), k=(hi-lo)||1;
    const X=t=>((t-t0)/(t1-t0)*100).toFixed(2), Y=v=>(56-(v-lo)/k*52).toFixed(2);
    svg=`<svg class="eq" viewBox="0 0 100 60" preserveAspectRatio="none" role="img" aria-label="扣成本後的資金曲線"><line x1="0" x2="100" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/>${lines.map(l=>`<polyline fill="none" stroke="${l.c}" stroke-width="${l.n==='合計'?2:1.4}" vector-effect="non-scaling-stroke" points="${[[t0,0],...l.pts].map(p=>`${X(p[0])},${Y(p[1])}`).join(' ')}"/>`).join('')}</svg>
      <div class="eq-leg">${lines.map(l=>`<span><i style="background:${l.c}"></i>${l.n} ${l.pts.length?(l.pts[l.pts.length-1][1]>0?'+':'')+l.pts[l.pts.length-1][1].toFixed(2)+'R':''}</span>`).join('')}<span class="muted">${new Date(t0).toLocaleDateString('zh-TW')} → ${new Date(t1).toLocaleDateString('zh-TW')}</span></div>`; }
  return `<section class="perf"><h3>實盤表現（扣手續費＋資金費率）</h3>${svg}<div class="perf-grid">${card('trend')}${card('signal')}</div>
    <p class="hint">成本算法跟回測一樣：每筆扣來回手續費 ${(P.cost.fee*100).toFixed(2)}%×2（市價單）＋持倉期間資金費率每 8 小時 ${(P.cost.fund*100).toFixed(2)}%，換算成 R。滑價沒算，實際可能再差一點。至少 30 筆才看得出跟回測差多少，100 筆以上比較可靠。</p></section>`;
}
async function loadStats(){
  const box=$('statsBody');
  if(DataSource.mode!=='live'){ box.innerHTML='<div class="cal-empty">成績單需要後端記錄每個訊號，在你的 Render 網站上會顯示。</div>'; return; }
  box.innerHTML='<div class="cal-empty">載入中…</div>';
  let s; try{ s=await (await fetch('api/stats',{cache:'no-store'})).json(); }catch(e){ box.innerHTML='<div class="cal-empty">載入失敗，稍後再試。</div>'; return; }
  const tile=(l,v,c='')=>`<div class="tile"><div class="label">${l}</div><div class="n ${c}">${v}</div></div>`;
  const grp=(t,a)=>`<div><h3>${t}</h3>${a.length?`<table class="mtable"><thead><tr><th></th><th class="num">筆數</th><th class="num">勝率</th><th class="num">累計 R</th></tr></thead><tbody>${a.map(x=>`<tr><td>${esc(x.g)}</td><td class="num">${x.n}</td><td class="num">${pct(x.winRate)}</td><td class="num">${x.R>0?'+':''}${x.R}</td></tr>`).join('')}</tbody></table>`:'<p class="hint">還沒有已結算的訊號</p>'}</div>`;
  const rows=s.recent.map(x=>{ const res= x.status==='win'?`<span class="pill win">+${x.R}R</span>`: x.status==='loss'?`<span class="pill loss">${x.model==='trend'||x.model==='signal'?x.R:-1}R</span>` : x.status==='be'?'<span class="pill">保本 0R</span>' : x.status==='tp1'?`<span class="pill win">平一半 +${x.R}R</span>` : `<span class="pill ${x.status==='filled'?'filled':''}">${ST_ZH[x.status]}${x.status==='filled'&&(x.beHit||x.p1Hit||x.be)?(x.p1Hit?'・已平一半':'・已移保本'):''}</span>`;
    return `<tr><td class="num">${new Date(x.createdAt).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</td><td><b>${esc(x.sym)}</b> <span class="muted" style="font-size:11px">${x.model==='signal'?'⚡訊號':x.model==='trend'?'📈趨勢':''}</span></td><td><span class="dir ${x.dir>0?'L':'S'}">${x.dir>0?'多':'空'}</span></td>
      <td class="num">${fp(x.entry)}</td><td class="num">${fp(x.stop)}</td><td class="num">${x.model==='trend'?'移動止損':fp(x.target)}</td><td class="num">${x.rr!=null?x.rr.toFixed(2):'—'}</td><td>${res}</td></tr>`; }).join('');
  setTimeout(()=>{ const b=$('exportSig'); if(b) b.onclick=exportSignals; });
  box.innerHTML=`${perfHtml(s.perf)}<h3 style="margin-top:8px">全部訊號（未扣成本）</h3><div class="tiles">${tile('已結算',s.resolved)}${tile('勝率',pct(s.winRate))}${tile('平均 R',s.avgR==null?'—':(s.avgR>0?'+':'')+s.avgR, s.avgR>0?'pos':s.avgR<0?'neg':'')}${tile('累計 R',(s.totalR>0?'+':'')+s.totalR, s.totalR>0?'pos':s.totalR<0?'neg':'')}${tile('等待進場',s.pending)}${tile('已進場',s.filled)}${tile('錯過 / 過期',s.missed+s.expired)}</div>
    <div class="split">${grp('依策略',s.byModel||[])}${grp('依品質分數',s.byGrade||[])}${grp('依進場區',s.byZone||[])}${grp('依方向',s.byDir)}${grp('依幣種（前 10）',s.bySym)}</div>
    <div><h3>最近的訊號</h3>${s.recent.length?`<div class="tbl-wrap"><table class="mtable"><thead><tr><th>時間</th><th>幣種</th><th>方向</th><th class="num">進場</th><th class="num">止損</th><th class="num">目標</th><th class="num">RR</th><th>結果</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p class="hint">還沒有訊號。之後每個觸發都會記在這裡。</p>'}</div>
    <div><button class="btn" type="button" id="exportSig">匯出全部訊號紀錄（CSV）</button></div>
    <p class="hint">贏輸都會保留（最近 5000 筆）。統計的是「推播用參數」下的訊號。同一根 K 棒同時碰到止損和目標，保守算止損；24 小時沒回到進場位算過期。</p>`;
}

// ================= 交易紀錄 + 風控鎖 =================
async function loadJournal(){
  if(DataSource.mode!=='live'){ $('jSum').innerHTML='<p class="hint">交易紀錄存在後端，在你的 Render 網站上才能用。</p>'; $('jList').innerHTML=''; return; }
  const r=await adminFetch('api/journal',{cache:'no-store'});
  if(!r||!r.ok){ $('jSum').innerHTML='<p class="hint">交易紀錄是私人資料，需要管理員密碼才能看。</p><button class="btn" type="button" id="jRetry">輸入密碼</button>'; $('jList').innerHTML=''; $('jRetry').onclick=loadJournal; return; }
  renderJournal(await r.json());
}
function renderJournal(j){
  Feed.locked=j.locked; Feed.lossStreak=j.lossStreak; renderLock(); gate();
  const pnl=v=>`<span style="color:var(${v>0?'--long':v<0?'--short':'--muted'})">${v>0?'+':''}${(+v).toFixed(2)} U</span>`;
  $('jSum').innerHTML=`<div class="stat"><div class="label">今日筆數</div><div class="n mono" style="font-size:22px">${j.today.count}</div></div>
    <div class="stat"><div class="label">今日盈虧</div><div class="n mono" style="font-size:22px">${pnl(j.today.pnl)}</div></div>
    <div class="stat"><div class="label">今日連虧</div><div class="n mono" style="font-size:22px;color:var(${j.lossStreak>=j.lockAfter?'--short':'--fg'})">${j.lossStreak} / ${j.lockAfter}</div></div>
    <div class="stat"><div class="label">全部 ${j.all.count} 筆</div><div class="n mono" style="font-size:22px">${pnl(j.all.pnl)}</div></div>
    <div class="stat"><div class="label">勝率</div><div class="n mono" style="font-size:22px">${pct(j.all.winRate)}</div></div>`;
  $('jList').innerHTML = j.trades.length ? `<div class="tbl-wrap"><table class="mtable"><thead><tr><th>時間</th><th>幣種</th><th>方向</th><th class="num">盈虧</th><th>備註</th><th></th></tr></thead><tbody>${j.trades.map(t=>`<tr>
      <td class="num">${new Date(t.at).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</td><td><b>${esc(t.sym)}</b></td>
      <td><span class="dir ${t.dir>0?'L':'S'}">${t.dir>0?'多':'空'}</span></td><td class="num">${pnl(t.pnl)}</td>
      <td style="white-space:normal">${t.followedSignal?'<span class="pill">照訊號</span> ':''}${esc(t.note)}</td><td><button class="j-del" type="button" data-del="${t.id}">刪除</button></td></tr>`).join('')}</tbody></table></div>`
    : '<p class="hint">還沒有紀錄。每筆平倉後記一下盈虧，連虧兩筆系統會幫你上鎖。</p>';
  $('jList').insertAdjacentHTML('beforeend','<div style="margin-top:10px"><button class="btn" type="button" id="exportJ">匯出全部交易紀錄（CSV）</button></div>');
  $('exportJ').onclick=exportJournal;
}
$('jForm').addEventListener('submit',async e=>{ e.preventDefault();
  const body={sym:$('jSym').value, dir:+$('jDir').value, pnl:$('jPnl').value, note:$('jNote').value, followedSignal:$('jSig').checked};
  const r=await adminFetch('api/journal',{method:'POST',body:JSON.stringify(body)}); if(!r) return; const j=await r.json().catch(()=>({}));
  if(!r.ok) return showToast(j.error||'新增失敗');
  $('jPnl').value=''; $('jNote').value=''; $('jSig').checked=false; renderJournal(j); loadAlerts();
  showToast(j.locked?'已記錄。今天連虧兩筆，風控鎖啟動，休息一下。':'已記錄'); });
$('jList').addEventListener('click',async e=>{ const id=e.target.dataset&&e.target.dataset.del; if(!id) return;
  if(e.target.dataset.confirm!=='1'){ e.target.dataset.confirm='1'; e.target.textContent='確定刪除？'; return; }
  const r=await adminFetch('api/journal?id='+encodeURIComponent(id),{method:'DELETE'}); if(r&&r.ok){ renderJournal(await r.json()); loadAlerts(); } });
$('logTradeBtn').onclick=()=>{ const r=results.find(x=>x.sym===selected); $('detailModal').hidden=true; if($('journalPane').hidden) openDrawer('journalPane');
  if(r){ $('jSym').value=r.sym; if(r.dir) $('jDir').value=String(r.dir); $('jSig').checked=r.status==='trigger'; }
  $('journalPane').scrollIntoView({behavior:'smooth',block:'start'}); setTimeout(()=>$('jPnl').focus(),300); };

// ================= 美股財報 =================
document.querySelectorAll('[data-ctab]').forEach(b=>b.onclick=e=>{ e.preventDefault(); Cal.tab=b.dataset.ctab;
  document.querySelectorAll('[data-ctab]').forEach(x=>x.setAttribute('aria-pressed',x===b)); if(Cal.tab==='earn' && !Cal.earn) loadEarn(); else renderCal(); });
async function loadEarn(){
  try{ const r=await fetch('api/earnings',{cache:'no-store'}); if(!r.ok||!(r.headers.get('content-type')||'').includes('json')) throw 0; Cal.earn=await r.json(); }
  catch(e){ Cal.earn={error:'offline',events:[],tickers:[]}; }
  renderCal();
}
function renderEarn(){
  $('calFilters').hidden=true;
  const e=Cal.earn||{events:[],tickers:[]};
  if(DataSource.mode!=='live'){ $('calNext').textContent='財報日曆需要連上後端'; $('calBody').innerHTML='<div class="cal-empty">在你的 Render 網站上會顯示。</div>'; return; }
  $('calNext').textContent = e.updatedAt ? `BingX 美股 ${e.tickers.length} 檔的財報；標「● 推播」的會提醒（在 Render 的 EARNINGS_TICKERS 設定）` : (e.error?'財報資料暫時抓不到，稍後會自動重試':'第一次抓取中…');
  if(!e.events.length){ $('calBody').innerHTML=`<div class="cal-empty">未來兩週追蹤的股票沒有財報。${e.error&&!e.updatedAt?'':'要加股票，在 Render 的 EARNINGS_TICKERS 加上代號。'}</div>`; return; }
  const tw=s=>s==='盤前'?'約台灣晚上 8–9 點半':s==='盤後'?'約台灣隔天凌晨 4–5 點':'時間未定';
  $('calBody').innerHTML=e.events.map(x=>`<div class="cal-row"><span class="tm">${x.date.slice(5).replace('-','/')}</span><span class="cc">${x.session}</span><span class="imp h"><i></i><i></i><i></i></span>
    <span class="tt"><b>${esc(x.sym)}</b> ${esc(x.name)}${x.alert?'<span class="bell" title="會推播到手機">● 推播</span>':''}<small>${tw(x.session)}${x.quarter?'｜'+esc(x.quarter):''}</small></span><span class="fv">EPS 預估 <b>${esc(x.eps)||'—'}</b></span><span class="fv"></span></div>`).join('');
}

// ================= 貼文圖卡 =================
const POST_C={'--bg':'#0f131c','--surface':'#171c28','--raise':'#1e2433','--line':'#283044','--fg':'#e8ebf2','--muted':'#8b93a7','--accent':'#e5a13a','--long':'#2fbf9b','--short':'#ee6a6a','--watch':'#c9a25a'};
$('postRef').value=store.get('smc-post-ref')||'';
function drawPost(){
  const r=results.find(x=>x.sym===selected); if(!r) return;
  const cv=$('postCanvas'), g=cv.getContext('2d'), W=1080, H=1350, C=k=>POST_C[k];
  g.setTransform(1,0,0,1,0,0); g.fillStyle=C('--bg'); g.fillRect(0,0,W,H);
  g.textBaseline='alphabetic'; const D=r.dir>0, dc=r.dir? (D?C('--long'):C('--short')) : C('--muted');
  g.fillStyle=C('--accent'); g.font='700 30px "Chakra Petch","Noto Sans TC",sans-serif'; g.fillText('聚寶盆・趨勢訊號',64,96);
  g.fillStyle=C('--muted'); g.font='400 26px "Noto Sans TC",sans-serif'; const ts=new Date().toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  g.textAlign='right'; g.fillText(`${ts}（台灣）`,W-64,96); g.textAlign='left';
  g.fillStyle=C('--fg'); g.font='700 104px "Chakra Petch","Noto Sans TC",sans-serif'; g.fillText(r.sym,64,214);
  const sw=g.measureText(r.sym).width; g.font='500 40px "Chakra Petch",sans-serif'; g.fillStyle=C('--muted'); g.fillText('/USDT',72+sw,214);
  if(r.dir){ const t=D?'做多':'做空'; g.font='700 40px "Noto Sans TC",sans-serif'; const tw=g.measureText(t).width; g.fillStyle=dc; g.globalAlpha=.18; g.fillRect(W-64-tw-44,150,tw+44,70); g.globalAlpha=1; g.fillText(t,W-64-tw-22,200); }
  const st={pos:'持倉中',sig:'4H 訊號成立',wait:'趨勢中，等待 MACD 金叉',running:'趨勢中'}[r.kind]||'沒有明確趨勢';
  g.font='400 30px "Noto Sans TC",sans-serif'; g.fillStyle=C('--muted'); g.fillText(`${st}　現價 ${fp(r.last)}`,64,270);
  const note=$('postNote').value.trim(); if(note){ g.fillStyle=C('--fg'); g.font='500 32px "Noto Sans TC",sans-serif'; g.fillText(note,64,322); }
  // chart (drawn at half size then scaled 2x)
  g.save(); g.translate(56,350); g.fillStyle=C('--surface'); g.fillRect(0,0,968,600); g.translate(8,8); g.scale(2,2); drawChart(g,476,292,r,'htf',C); g.restore();
  // levels
  const lv=[['進場',fp(r.entry),C('--fg')],['止損',fp(r.stop),C('--short')],['TP1',fp(r.target),C('--long')],['TP2','移動止損',C('--accent')]];
  lv.forEach(([k,v,col],i)=>{ const x=64+i*244; g.fillStyle=C('--raise'); g.fillRect(x,990,224,130); g.fillStyle=C('--muted'); g.font='400 26px "Noto Sans TC",sans-serif'; g.fillText(k,x+22,1036);
    g.fillStyle=col; g.font='600 40px "JetBrains Mono",monospace'; let vv=v; while(g.measureText(vv).width>190 && vv.length>4) vv=vv.slice(0,-1); g.fillText(vv,x+22,1094); });
  const ref=$('postRef').value.trim();
  g.fillStyle=C('--line'); g.fillRect(64,1170,W-128,2);
  if(ref){ g.fillStyle=C('--fg'); g.font='600 32px "Noto Sans TC",sans-serif'; g.fillText(ref,64,1230); }
  g.fillStyle=C('--muted'); g.font='400 24px "Noto Sans TC",sans-serif'; g.fillText('4H EMA50/200 趨勢＋MACD 金叉＋爆量・2ATR 止損、3ATR 移動止損｜僅供個人投資記錄，非投資建議',64,ref?1280:1230);
}
$('postBtn').onclick=()=>{ $('postModal').hidden=false; $('postDl').hidden=DataSource.mode!=='live'; drawPost(); if(document.fonts) document.fonts.ready.then(drawPost); };
$('postClose').onclick=()=>{ $('postModal').hidden=true; };
$('postModal').addEventListener('click',e=>{ if(e.target===$('postModal')) $('postModal').hidden=true; });
['postRef','postNote'].forEach(id=>$(id).addEventListener('input',()=>{ if(id==='postRef') store.set('smc-post-ref',$('postRef').value); drawPost(); }));
$('postDl').onclick=()=>{ $('postCanvas').toBlob(b=>{ if(!b) return showToast('產生圖片失敗'); const a=document.createElement('a'); a.href=URL.createObjectURL(b); a.download=`${selected}-smc-${Date.now()}.png`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),5000); },'image/png'); };
$('postCopy').onclick=()=>{ $('postCanvas').toBlob(async b=>{ try{ await navigator.clipboard.write([new ClipboardItem({'image/png':b})]); showToast('圖片已複製，可以直接貼到 IG / Threads'); }catch(e){ showToast('這個瀏覽器不能直接複製圖片，請用「下載圖片」'); } },'image/png'); };


// ---- 市場情緒儀表（右側）：市場平均 RSI／恐懼貪婪指數／整體市場 ----
const Sent={i:+(store.get('smc-sent-i2')||0)||0, d:null};
const SENT=[
  {k:'rsi',t:'市場平均 RSI',help:'掃描中幣種的日線 RSI(14) 平均。低於 30 超賣、高於 70 超買；「昨日」是昨天日線收盤時的數值。',
   scale:[[30,'超賣','#2fbf9b'],[45,'偏弱','#9bd146'],[55,'中性','#e5c33a'],[70,'偏強','#ee9a3a'],[100,'超買','#ee6a6a']]},
  {k:'fng',t:'恐懼貪婪指數',help:'alternative.me 的加密貨幣恐懼貪婪指數（0–100），每天更新一次。極度恐懼常是情緒低點，極度貪婪要小心追高。',
   scale:[[25,'極度恐懼','#ee6a6a'],[46,'恐懼','#ee9a3a'],[54,'中性','#e5c33a'],[75,'貪婪','#9bd146'],[100,'極度貪婪','#2fbf9b']]},
  {k:'breadth',t:'整體市場',help:'BingX 全部 USDT 永續合約的 24 小時漲跌：漲超過 1% 算漲、跌超過 1% 算跌、其他算平。百分比＝上漲家數 ÷（上漲＋下跌），平盤不算；60% 以上偏多、40% 以下偏空。'},
  {k:'ls',t:'BTC 多空比',help:'BTC 永續合約：散戶＝做多帳戶數 ÷ 做空帳戶數；大戶＝前 20% 大戶的持倉多空比。散戶太偏多常是反指標，大戶跟散戶方向相反時要特別注意。資料每 10 分鐘更新，「昨日」是 24 小時前。'},
  {k:'oi',t:'BTC 未平倉量',help:'BTC 永續合約還沒平倉的合約總值（美元）。價格漲＋OI 增＝新資金推動；價格漲＋OI 減＝空單回補；OI 急增後常伴隨大波動。小圖是過去 24 小時。'},
  {k:'stable',t:'穩定幣',help:'DeFiLlama 的穩定幣（USDT、USDC…）總市值。增加＝有新資金換成 U 在場邊，之後可能進場買幣；減少＝資金離開幣圈。占比＝穩定幣 ÷ 加密總市值（CoinGecko），占比升高代表大家把幣賣成 U 避險。每 30 分鐘更新。'},
  {k:'funding',t:'資金費率',help:'永續合約每 8 小時多空互付的費率。正＝多方付給空方（做多的人多），太高代表多方過熱、容易被反殺；負＝空方付費。全市場平均是全部 USDT 永續的平均。'},
];
const polar=(a,r=80)=>[100+r*Math.cos(a),100-r*Math.sin(a)];
function arcPath(v0,v1,r=80){ const a0=Math.PI*(1-v0/100), a1=Math.PI*(1-v1/100), [x0,y0]=polar(a0,r), [x1,y1]=polar(a1,r); return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`; }
function gauge(v,scale){
  const segs=[]; let lo=0; for(const [hi,,col] of scale){ segs.push(`<path d="${arcPath(lo+0.6,hi-0.6)}" stroke="${col}" stroke-opacity=".28" stroke-width="16" fill="none" stroke-linecap="butt"/>`); lo=hi; }
  const cur=scale.find(x=>v<=x[0])||scale[scale.length-1], on=v==null?'':`<path d="${arcPath(0.5,Math.max(1,Math.min(99.5,v)))}" stroke="${cur[2]}" stroke-width="16" fill="none" stroke-linecap="round"/>`;
  const [nx,ny]=polar(Math.PI*(1-Math.max(0,Math.min(100,v??50))/100),66);
  return `<svg viewBox="0 0 200 112" aria-hidden="true">${segs.join('')}${on}<line x1="100" y1="100" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="var(--fg)" stroke-width="2.5" stroke-linecap="round"/><circle cx="100" cy="100" r="6" fill="var(--surface)" stroke="var(--fg)" stroke-width="2.5"/></svg>`;
}

const lsCol=p=> p>=60?'var(--short)':p>=52?'#ee9a3a':p>48?'var(--accent)':p>40?'#9bd146':'var(--long)';
const usd=v=> v>=1e9? `$${(v/1e9).toFixed(2)}B` : v>=1e6? `$${(v/1e6).toFixed(1)}M` : `$${Math.round(v)}`;
function derivHtml(k,x){
  if(k==='ls'){ const row=(n,o)=>`<div style="display:grid;gap:4px"><div style="display:flex;justify-content:space-between;font-size:12.5px"><b>${n}</b><span style="color:${lsCol(o.long)};font-weight:700">${o.label}｜比 ${o.ratio}</span></div>
      <div style="display:flex;height:10px;border-radius:5px;overflow:hidden"><i style="width:${o.long}%;background:var(--long)"></i><i style="flex:1;background:var(--short)"></i></div>
      <div style="display:flex;justify-content:space-between;font-size:12px"><span style="color:var(--long)">多 ${o.long}%</span><span class="muted">昨日多 ${o.yday}%（${o.long-o.yday>=0?'+':''}${(o.long-o.yday).toFixed(1)}）</span><span style="color:var(--short)">空 ${(100-o.long).toFixed(1)}%</span></div></div>`;
    return `<div class="big" style="color:${lsCol(x.global.long)};margin-top:6px">${x.global.ratio}</div><div class="lbl" style="color:${lsCol(x.global.long)}">散戶多空比｜${x.global.label}</div>
      <div style="display:grid;gap:12px;margin:12px 4px 2px">${row('散戶（帳戶數）',x.global)}${row('大戶（持倉）',x.top)}</div><div class="tot">資料：${x.src}</div>`; }
  if(k==='oi'){ const sr=x.series||[], lo=Math.min(...sr), hi=Math.max(...sr), up=(x.chg||0)>=0, col=up?'var(--long)':'var(--short)';
    const pts=sr.map((v,i)=>`${(10+i*(180/Math.max(1,sr.length-1))).toFixed(1)},${(70-(hi>lo?(v-lo)/(hi-lo):.5)*55).toFixed(1)}`).join(' ');
    return `<div class="big" style="margin-top:10px">${usd(x.now)}</div><div class="lbl" style="color:${col}">24h ${up?'+':''}${x.chg}%｜${up?'持倉增加':'持倉減少'}</div>
      <svg viewBox="0 0 200 80" aria-hidden="true" style="margin-top:8px"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/></svg><div class="tot">過去 24 小時｜資料：${x.src}</div>`; }
  const c=v=> v==null?'var(--muted)': v>0.03?'var(--short)': v>0?'#ee9a3a': v>-0.01?'var(--accent)':'var(--long)', f=v=> v==null?'—':`${v>0?'+':''}${v.toFixed(4)}%`, tot=Math.max(1,x.pos+x.neg);
  return `<div class="big" style="color:${c(x.btc)};margin-top:10px;font-size:34px">${f(x.btc)}</div><div class="lbl" style="color:${c(x.avg)}">BTC 資金費率｜全市場${x.label}</div>
    <div class="bars" style="margin-top:12px"><div class="bar" style="grid-template-columns:70px 1fr"><span class="muted">ETH</span><span class="n" style="color:${c(x.eth)}">${f(x.eth)}</span></div>
    <div class="bar" style="grid-template-columns:70px 1fr"><span class="muted">全市場平均</span><span class="n" style="color:${c(x.avg)}">${f(x.avg)}</span></div>
    <div style="display:flex;height:8px;border-radius:4px;overflow:hidden;margin-top:4px"><i style="width:${(x.pos/tot*100).toFixed(0)}%;background:#ee9a3a"></i><i style="flex:1;background:var(--long)"></i></div>
    <div style="display:flex;justify-content:space-between;font-size:12px"><span style="color:#ee9a3a">正費率 ${x.pos} 個</span><span style="color:var(--long)">負費率 ${x.neg} 個</span></div></div><div class="tot">資料：${x.src}</div>`;
}
function analystHtml(a){
  const col=a.dir>0?'var(--long)':a.dir<0?'var(--short)':'var(--accent)', m=Math.max(a.max,1), pos=((a.score+m)/(2*m)*100).toFixed(1), sg=v=>`${v>0?'+':''}${v}`;
  const ic=v=> v>0?`<b style="color:var(--long)">▲${v>1?v:''}</b>`: v<0?`<b style="color:var(--short)">▼${v<-1?-v:''}</b>`:'<b class="muted">－</b>';
  const grp=g=>a.factors.filter(x=>x.g===g).map(x=>`<li>${ic(x.s)}<span>${esc(x.txt)}</span></li>`).join('');
  return `<div class="an-top"><div class="an-verdict"><div class="v" style="color:${col}">${a.verdict}</div>
      <div class="s" style="color:${col}">總分 ${sg(a.score)}／滿分 ±${a.max}</div>
      <div class="an-meter"><i style="left:${pos}%"></i></div>
      <div style="display:flex;justify-content:space-between;font-size:11.5px" class="muted"><span>偏空</span><span>震盪</span><span>偏多</span></div>
      <div class="muted" style="font-size:12.5px;margin-top:6px">趨勢 ${sg(a.trend)}｜情緒 ${sg(a.mood)}</div></div>
    <div class="an-advice"><b>操作建議</b><br>${esc(a.advice).replace(/　/g,'<br>')}</div></div>
    <div class="an-cols"><div><h3>趨勢（順勢加減分）</h3><ul>${grp('趨勢')}</ul></div><div><h3>情緒（太極端時反向）</h3><ul>${grp('情緒')}</ul></div></div>
    <div class="an-foot">判斷方式：BTC 4H 均線 ±2，其他每項 ±1。總分 ≥4 偏多、2～3 略偏多、−1～1 震盪、−2～−3 略偏空、≤−4 偏空。資料：BingX、Binance／OKX、alternative.me、DeFiLlama、CoinGecko，每 15 分鐘隨掃描更新。只是大方向參考，不是投資建議。</div>`;
}
function renderAnalyst(){ const a=Sent.d&&Sent.d.analyst; updateHero(); if(!a) return;
  const b=$('anBadge'); b.hidden=false; b.textContent=a.verdict; b.style.background=a.dir>0?'var(--long)':a.dir<0?'var(--short)':'var(--accent)'; b.style.color='#0b0f17';
  if(!$('anView').hidden){ $('anBody').innerHTML=analystHtml(a); $('anAt').textContent=`更新 ${new Date(a.at).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',hour12:false})}`; } }
function stableHtml(x){
  const up=x.chg7>=0, col=x.chg7>0.5?'var(--long)':x.chg7<-0.5?'var(--short)':'var(--accent)', sr=x.series||[], lo=Math.min(...sr), hi=Math.max(...sr);
  const pts=sr.map((v,i)=>`${(10+i*(180/Math.max(1,sr.length-1))).toFixed(1)},${(70-(hi>lo?(v-lo)/(hi-lo):.5)*55).toFixed(1)}`).join(' ');
  const sd=x.share!=null&&x.share1!=null? +(x.share-x.share1).toFixed(2) : null;
  return `<div class="big" style="margin-top:10px">${usd(x.now)}</div><div class="lbl" style="color:${col}">7 天 ${up?'+':''}${x.chg7}%｜${x.label}</div>
    <div class="yd">24 小時 ${x.chg1>=0?'+':''}${x.chg1}%</div>
    <svg viewBox="0 0 200 80" aria-hidden="true" style="margin-top:6px"><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/></svg>
    ${x.share!=null?`<div class="bars"><div class="bar" style="grid-template-columns:90px 1fr"><span class="muted">占加密總市值</span><span class="n">${x.share}%${sd!=null?`<span class="muted" style="font-weight:400">（${sd>=0?'+':''}${sd}）</span>`:''}</span></div></div>`:''}
    <div class="tot">過去 30 天｜資料：DeFiLlama、CoinGecko</div>`;
}
function renderSent(){
  const d=Sent.d; if(!d) return; const S=SENT[Sent.i]; $('sentT').textContent=S.t; $('sentHelp').title=S.help;
  $('sentDots').innerHTML=SENT.map((x,i)=>`<button type="button" role="tab" aria-label="${x.t}" aria-current="${i===Sent.i}" data-i="${i}"></button>`).join('');
  if(S.k==='breadth'){ const b=d.breadth; if(!b){ $('sentBody').innerHTML='<p class="yd">資料準備中…</p>'; return; }
    const col=b.pct>=60?'var(--long)':b.pct<=40?'var(--short)':'var(--accent)', C=2*Math.PI*46, mx=Math.max(b.up,b.flat,b.down,1);
    $('sentBody').innerHTML=`<svg viewBox="0 0 200 120" aria-hidden="true"><circle cx="100" cy="60" r="46" fill="none" stroke="var(--raise)" stroke-width="12"/><circle cx="100" cy="60" r="46" fill="none" stroke="${col}" stroke-width="12" stroke-dasharray="${(C*b.pct/100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 100 60)"/>
      <text x="100" y="62" text-anchor="middle" font-size="26" font-weight="700" fill="${col}" font-family="var(--f-mono)">${b.pct}%</text><text x="100" y="82" text-anchor="middle" font-size="11" font-weight="700" fill="${col}">${b.label}</text></svg>
      <div class="bars">${[['漲',b.up,'var(--long)'],['平',b.flat,'var(--accent)'],['跌',b.down,'var(--short)']].map(([k,n,c])=>`<div class="bar"><span style="color:${c};font-weight:700">${k}</span><i><b style="width:${(n/mx*100).toFixed(0)}%;background:${c}"></b></i><span class="n" style="color:${c}">${n}</span></div>`).join('')}</div>
      <div class="tot">共 ${b.total} 個合約</div>`; return; }
  if(S.k==='stable'){ const x=d.stable; if(!x){ $('sentBody').innerHTML='<p class="yd">資料準備中…（下一輪掃描後出現）</p>'; return; } $('sentBody').innerHTML=stableHtml(x); return; }
  if(S.k==='ls'||S.k==='oi'||S.k==='funding'){ const x=d[S.k]; if(!x){ $('sentBody').innerHTML='<p class="yd">資料準備中…（合約數據每 10 分鐘更新）</p>'; return; } $('sentBody').innerHTML=derivHtml(S.k,x); return; }
  const x=d[S.k]; if(!x){ $('sentBody').innerHTML='<p class="yd">資料準備中…</p>'; return; }
  const cur=S.scale.find(z=>x.now<=z[0])||S.scale[S.scale.length-1], diff=x.yday!=null? x.now-x.yday : null;
  $('sentBody').innerHTML=`${gauge(x.now,S.scale)}<div class="big" style="color:${cur[2]}">${S.k==='rsi'?Math.round(x.now):x.now}</div>
    <div class="lbl" style="color:${cur[2]}">${S.k==='rsi'?'市場平均 RSI｜':''}${x.label}</div>
    <div class="yd">昨日 ${x.yday??'—'}${diff!=null?`（${diff>=0?'+':''}${S.k==='rsi'?diff.toFixed(1):diff}）`:''}</div>
    <div class="scale">${S.scale.map(z=>`<span class="${z===cur?'on':''}" style="color:${z[2]}">${z[1]}</span>`).join('')}</div>`;
}
const sentGo=i=>{ Sent.i=(i+SENT.length)%SENT.length; store.set('smc-sent-i2',Sent.i); renderSent(); };
$('sentPrev').onclick=()=>sentGo(Sent.i-1); $('sentNext').onclick=()=>sentGo(Sent.i+1);
$('sentDots').addEventListener('click',e=>{ const i=e.target.dataset&&e.target.dataset.i; if(i!=null) sentGo(+i); });
async function loadSent(){ try{ const r=await fetch('api/sentiment',{cache:'no-store'}); if(!r.ok) return; Sent.d=await r.json(); $('sentPane').hidden=false; renderSent(); renderAnalyst(); }catch(e){} }
// ---- 總覽：歡迎卡、分析師、持倉卡、右欄（情緒數字只放右下角的情緒卡）----
function updateHero(){
  const a=Sent.d&&Sent.d.analyst, v=$('hVerdict');
  if(a){ const col=a.dir>0?'var(--long)':a.dir<0?'var(--short)':'var(--accent)'; v.textContent=a.verdict; v.style.color=col;
    $('hScore').textContent=`總分 ${a.score>0?'+':''}${a.score}（趨勢 ${a.trend>0?'+':''}${a.trend}｜情緒 ${a.mood>0?'+':''}${a.mood}）`;
    $('hKnot').style.left=`${(a.score+a.max)/(2*a.max)*100}%`; }
  renderPositions(); renderDone(); if(typeof Globe!=='undefined') Globe.refresh(); alignSide(); if(window.__desk) window.__desk.render();
}
// 右欄的分析師卡片至少跟左邊數字卡一樣高，兩欄上緣對齊
function alignSide(){ const g=$('greetAn'), k=document.querySelector('.kpis'); if(!g||!k) return;
  if(innerWidth<1100 || !k.offsetParent){ g.style.minHeight=''; return; }
  g.style.minHeight=Math.max(0,k.getBoundingClientRect().bottom-k.getBoundingClientRect().top)+'px'; }
addEventListener('resize',alignSide);
// 🔍 其他幣觀察：前 60 名以外，趨勢策略剛觸發（4H 收盤 8 小時內，sigT＝收盤時間）或訊號策略剛翻向
function othersOf(j){
  const out=[], now=Date.now();
  for(const a of j.trend||[]) if(a.watchOnly&&a.sig&&now-a.sigT<8*3600e3) out.push({sym:a.sym,dir:a.sig,model:'trend',t:a.sigT});
  for(const a of j.signal||[]) if(a.watchOnly&&a.state==='trigger') out.push({sym:a.sym,dir:a.sig||a.trend,model:'signal',t:a.lastFlip||now});
  return out.sort((a,b)=>b.t-a.t);
}
function renderOthers(){
  const o=DataSource.others||[], n=DataSource.nOthers||0; if(!$('othRows')) return;
  $('bgO').textContent=n?`觀察 ${n} 個幣`:'';
  $('othRows').innerHTML=o.length? o.map(x=>`<button type="button" data-s="${esc(x.sym)}"><b>${esc(x.sym)}</b><span class="dir ${x.dir>0?'L':'S'}">${x.dir>0?'多':'空'}</span><span class="m">${x.model==='trend'?'📈 趨勢':'⚡ 訊號'}・${ago(x.t)}</span></button>`).join('')
    : `<span class="e">${n?'目前其他幣沒有剛成立的訊號。':'其他幣還沒掃完（第一次要幾分鐘）。'}</span>`;
}
document.addEventListener('click',e=>{ const b=e.target.closest('#othRows button[data-s]'); if(b) go('coin/'+b.dataset.s); });
// ⚡ 訊號策略看板（伺服器算好的 1H Supertrend 狀態：/api/market 的 signal）
var sigF="trigger", prevSig=null;
// 👀 值得觀察幣種＝訊號策略「4H 順勢、等 1H Supertrend 翻向」的幣（前 60 名），依離翻向的距離排序，多空各最多 6 個
function renderWatch(){
  const all0=DataSource.signal||[], w=all0.filter(a=>a.state==='watch'&&a.trend).sort((a,b)=>(a.dist??99)-(b.dist??99));
  const loading=!all0.length, nT=all0.filter(a=>a.trend).length, nRun=all0.filter(a=>a.state==='running').length;
  const empty=loading?'資料載入中…（網站剛更新或重啟時約 1～3 分鐘，好了會自動出現）':'目前沒有正在回檔／反彈的幣';
  const chg1h=sym=>{ const s=DataSource.series[sym]; if(!s||s.length<2) return null; const px=nowPx(sym)||s[s.length-1].c; return (px/s[s.length-2].c-1)*100; };
  const rdy=dist=>dist==null?0:Math.max(5,Math.min(100,Math.round(100-dist*22.5)));   // 0 ATR＝100%、4 ATR≈10%
  const row=(a,i)=>{ const n=rdy(a.dist), c=chg1h(a.sym), rk=i<3?`r${i+1}`:'rn';
    return `<button type="button" class="wl-it" data-sym="${esc(a.sym)}"><span class="coin-rk ${rk}">${i+1}</span><b>${esc(a.sym)}${a.watchOnly?' <span title="成交額前 60 名以外的冷門幣" style="font-size:11px">🧊</span>':''}</b><span class="px">${a.watchOnly?'—':fp(nowPx(a.sym))}</span>
      <span class="rdy ${n>=80?'hot':n>=50?'mid':''}" title="離 Supertrend 翻向 ${a.dist==null?'—':a.dist.toFixed(1)} ATR"><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" class="bg"/><circle cx="18" cy="18" r="15" class="fg" stroke-dasharray="${(n/100*94.2).toFixed(1)} 94.2"/></svg><span><em>${n}%</em><small>${n>=80?'快翻向':n>=50?'接近中':'還早'}</small></span></span>
      <span class="chg" style="color:${c==null?'var(--muted)':c>=0?'var(--long)':'var(--short)'}">${c==null?'—':(c>=0?'+':'')+c.toFixed(2)+'%'}</span></button>`; };
  const col=(d,c,t,sub)=>{ const all=w.filter(a=>a.trend===d), xs=all.slice(0,6);
    return `<div class="wl-col ${c}"><div class="wl-hd"><b>${t}</b><span>${all.length} 個在等</span></div><div class="wl-sub">${sub}</div>
      <div class="wl-th"><span></span><span>幣種</span><span>價格</span><span>就緒度</span><span>1H 漲跌</span></div>
      ${xs.length?xs.map(row).join(''):`<div class="wl-none">${empty}</div>`}</div>`; };
  $('watchN').textContent=w.length;
  $('watchList').innerHTML=col(1,'L','▲ 等做多','4H 多頭・正在回檔')+col(-1,'S','▼ 等做空','4H 空頭・正在反彈')
    +`<div class="wl-ft" style="grid-column:1/-1">${loading?'':`掃描 ${all0.length} 個幣：${nT} 個 4H 有趨勢，其中 ${nRun} 個已經順著趨勢在走（不用等）、${w.length} 個正在回檔／反彈・`}資料 ${DataSource.updatedAt?hhmm(new Date(DataSource.updatedAt)):'—'}・每 15 分鐘更新・點幣種看完整分析</div>`;
}
$('watchList').addEventListener('click',e=>{ const b=e.target.closest('.wl-it'); if(b) go('coin/'+b.dataset.sym); });
function renderSig(){
  renderOthers(); renderWatch();
  const all=DataSource.signal||[], pos=(DataSource.positions||[]).filter(p=>p.model==='signal'), posSyms=new Set(pos.map(p=>p.sym));
  const order={trigger:0,watch:1,running:2,idle:3};
  const view=all.filter(a=>a.state==='trigger'&&!posSyms.has(a.sym)).sort((a,b)=>a.sym.localeCompare(b.sym));
  $('bgS').textContent=`背景監控 ${all.length} 個・${all.filter(a=>a.state==='watch').length} 個在等翻向`;
  const trig=new Set(view.map(a=>a.sym)); if(prevSig){ [...trig].filter(x=>!prevSig.has(x)).forEach(x=>{ const a=view.find(y=>y.sym===x); showToast(`⚡ ${x} ${a.trend>0?'做多':'做空'}：1H Supertrend 翻向`); }); } prevSig=trig;
  $('sigRule').textContent=`止盈 1R（1:1）・不移保本・前 100 名推播（目前持倉 ${pos.length} 筆，成績單只算同時 5 筆）・不限持倉時間`;
  const Rtxt=v=>`<b style="color:${v>=0?'var(--long)':'var(--short)'}">${v>=0?'+':''}${v.toFixed(2)}R</b>`;
  $('sigRows').innerHTML=view.map(a=>{ const p=pos.find(x=>x.sym===a.sym), d=p?p.dir:a.trend, ser=DataSource.series[a.sym]||[], last=ser.length?ser[ser.length-1].c:a.close;
    const kind=p?'pos':a.state, cls={pos:'trigger',trigger:'trigger',watch:'watch',running:'',idle:'idle'}[kind];
    const stTxt={pos:'持倉中',trigger:'剛翻向',watch:'等翻向',running:'順勢中',idle:'無趨勢'}[kind];
    const dir=d?`<span class="dir ${d>0?'L':'S'}">${d>0?'多':'空'}</span>`:'<span class="muted" style="font-size:12px">盤整</span>';
    const chg=ser.length>24?(last/ser[ser.length-25].c-1)*100:null;
    const st={trend:!!a.trend, flip:!!a.trend&&a.stDir===a.trend};
    const stages=`<i class="${st.trend?'on':''}" title="4H 趨勢（EMA50 / EMA200）"></i><i class="${st.flip?'on':''}" title="1H Supertrend 翻到順勢方向"></i>`;
    const age=p?`<div class="age ${Date.now()-p.filledAt<3600e3?'fresh':''}" title="進場：${fullTime(p.filledAt)}"><span class="tf">H1</span>進場 <b>${ago(p.filledAt)}</b></div>`
      : a.lastFlip?`<div class="age ${kind==='trigger'?'fresh':''}" title="${fullTime(a.lastFlip)}"><span class="tf">H1</span>${kind==='trigger'?'收盤翻向':'上次訊號'} <b>${ago(a.lastFlip)}</b></div>`:'';
    let bottom;
    if(p){ const risk=Math.abs(p.entry-p.stop0)||1, r=p.dir*(last-p.entry)/risk;
      bottom=`<div class="kv"><div><span>進場</span><b>${fp(p.entry)}</b></div><div><span>目前</span>${Rtxt(r)}</div><div><span>${p.be?'保本':'止損'}</span><b>${fp(p.stop)}</b></div><div><span>止盈</span><b>${fp(p.tp)}</b></div></div>`; }
    else if(kind==='trigger'&&a.risk){ const e=a.close, dd=a.sig||a.trend;
      bottom=chase(dd,e,a.risk,nowPx(a.sym),e+dd*SIG_RR*a.risk)+sizeTxt(e,e-dd*a.risk)+`<div class="kv"><div><span>進場</span><b>${fp(e)}</b></div><div><span>止盈</span><b>${fp(e+dd*SIG_RR*a.risk)}</b></div><div><span>止損</span><b>${fp(e-dd*a.risk)}</b></div><div><span>保本</span><b>${fp(e+dd*1.8*a.risk)}</b></div></div>`; }
    else bottom=`<div class="miss">${kind==='watch'?`還差：1H Supertrend 翻${a.trend>0?'多':'空'}（差 ${(a.dist||0).toFixed(2)} ATR）`:kind==='running'?'已經順勢，等下一次回檔後再翻向':'4H 沒有明確趨勢（EMA50 / 200 不同向）'}</div>`;
    return `<div class="card ${cls}" data-s="${esc(a.sym)}" role="option" tabindex="0" aria-selected="${a.sym===selected}">
      <div class="hd"><b>${esc(a.sym)}</b>${dir}<span class="status ${cls}">${stTxt}</span></div>
      ${age}
      <div class="px"><span class="p">${fp(last)}</span><span class="d">${chg==null?'':`24h ${chg>0?'+':''}${chg.toFixed(1)}%`}</span></div>
      ${spark({ltf:ser,dir:d,entry:p?p.entry:null})}
      <div class="prog"><span class="stages">${stages}</span><span>${Object.values(st).filter(Boolean).length}/2</span></div>
      ${bottom}
    </div>`; }).join('');
  $('sigEmpty').hidden=!!view.length;
  $('sigEmptyTxt').textContent='目前沒有新訊號。等待中的幣在背景監控，1H 收盤 Supertrend 翻到 4H 趨勢方向時會直接跳出來，也會推到 Discord（持倉在上面的持倉卡）。';
}
$('sigRows').addEventListener('click',e=>{ const c=e.target.closest('.card[data-s]'); if(!c) return; selected=c.dataset.s; openDetail(); });
$('sigRows').addEventListener('keydown',e=>{ if(e.key!=='Enter') return; const c=e.target.closest('.card[data-s]'); if(!c) return; selected=c.dataset.s; openDetail(); });

// 結單區：止盈、保本、止損結束的單放 24 小時後自動拿掉（成績單裡的紀錄不會刪）
function renderDone(){
  const now=Date.now(), ds=(DataSource.mode==='live'?(DataSource.closed||[]):[]).filter(d=>now-d.closedAt<24*3600e3);
  $('doneSec').hidden=!ds.length; if(!ds.length) return;
  const sumR=ds.reduce((a,d)=>a+(d.R||0),0);
  $('doneN').textContent=`24 小時內 ${ds.length} 筆・合計 ${sumR>=0?'+':''}${sumR.toFixed(2)}R・結束滿 24 小時自動移除`;
  $('doneGrid').innerHTML=ds.map(d=>{ const left=Math.max(0,24*3600e3-(now-d.closedAt)), lh=Math.floor(left/3600e3), lm=Math.floor(left%3600e3/60e3);
    const res={win:['止盈','var(--long)'],loss:['止損','var(--short)'],be:['保本','var(--muted)']}[d.status]||['結束','var(--muted)'];
    if(d.model==='trend'&&d.status==='win') res[0]='TP2 出場';
    return `<button type="button" class="dcard ${d.status}" data-sym="${esc(d.sym)}"><span class="hd"><b>${esc(d.sym)}</b><span class="dir ${d.dir>0?'L':'S'}">${d.dir>0?'多':'空'}</span><span class="tag">${d.model==='signal'?'⚡訊號':'📈趨勢'}</span><span class="res" style="color:${res[1]}">${res[0]} ${d.R>0?'+':''}${(d.R||0).toFixed(2)}R</span></span>
      <span class="ft"><span>進場 ${fp(d.entry)}</span><span>出場 ${fp(d.exit)}</span></span>
      <span class="ft" style="font-family:var(--f-body)"><span>${ago(d.closedAt)}結單</span><span>${lh} 小時 ${lm} 分後移除</span></span></button>`; }).join('');
}
setInterval(()=>{ if(typeof DataSource!=='undefined' && DataSource.closed) renderDone(); },60000);
$('doneGrid').addEventListener('click',e=>{ const b=e.target.closest('.dcard'); if(!b) return; selected=b.dataset.sym; openDetail(); });

// 整體風險：全部打到止損會虧幾 R、多空各幾筆、同方向集中警示（加密貨幣跟 BTC 高度連動，同方向多筆≈一筆大單）
function renderRisk(ps){
  let atRisk=0, locked=0, L=0, S=0;
  for(const p of ps){ const r0=Math.abs(p.entry-p.stop0)||1, lockR=p.dir*(p.stop-p.entry)/r0; if(lockR<0) atRisk+=-lockR; else locked+=lockR; if(p.dir>0) L++; else S++; }
  const same=Math.max(L,S), side=L>S?'多':'空', lv=atRisk>=8||same>=8?'bad':atRisk>=5||same>=5?'warn':'ok';
  const msg={bad:`⚠ 風險偏高：${same>=8?`同時 ${same} 筆${side}單，幣圈跟 BTC 高度連動，等於押一筆大的${side}單`:''}${atRisk>=8?`${same>=8?'；':''}全部打到止損會虧 ${atRisk.toFixed(1)}R`:''}。新訊號建議縮小倉位或先不開。`,
    warn:`留意：${same>=5?`${same} 筆都是${side}單，方向集中`:''}${atRisk>=5?`${same>=5?'，':''}全部打到止損會虧 ${atRisk.toFixed(1)}R`:''}。`,
    ok:`風險分散正常（1R＝${Math.round(Sizer.R)}U）。`}[lv];
  $('riskBar').className='risk-bar'+(lv==='ok'?'':' '+lv);
  $('riskBar').innerHTML=`<div class="rk"><span>全部打到止損</span><b style="color:${atRisk>0?'var(--short)':'var(--fg)'}">−${atRisk.toFixed(1)}R</b><i>約 −${Math.round(atRisk*Sizer.R)}U（照你的倉位設定）</i></div>
    <div class="rk"><span>已鎖住利潤</span><b style="color:${locked>0?'var(--long)':'var(--fg)'}">+${locked.toFixed(1)}R</b><i>約 +${Math.round(locked*Sizer.R)}U，止損已過開倉價</i></div>
    <div class="rk"><span>多 ${L}／空 ${S}</span><b>${L===S?'中性':`偏${side} ${Math.abs(L-S)} 筆`}</b><span class="netbar"><i class="L" style="width:${ps.length?L/ps.length*100:0}%"></i><i class="S" style="width:${ps.length?S/ps.length*100:0}%"></i></span></div>
    <div class="rk"><span>同方向最多</span><b>${same} 筆</b><i>5 筆以上會提醒、8 筆以上警示</i></div>
    <p class="msg ${lv}">${msg}</p>`;
}
// 持倉卡（管理員「持倉與看板」看全部；交易室只放還能進場的單＝「現在可以做的單」）
const SIG_RR=1;   // 訊號策略止盈幾 R（跟 src/signal.js 的 P.rr 一致）
const posPx=p=>{ const s=DataSource.series[p.sym]; return s&&s.length?s[s.length-1].c:p.entry; };
function canEnter(p){ const risk=Math.abs(p.entry-p.stop0)||1, px=nowPx(p.sym)||posPx(p), d=p.dir*(px-p.entry)/risk, slR=p.dir*(p.stop-p.entry)/risk;
  return !p.be && slR<0 && d>-0.5 && d<=0.5; }
function pcardHTML(p){
  const P=r=>Math.max(0,Math.min(100,(r+1)/4*100));
  const px=posPx(p), risk=Math.abs(p.entry-p.stop0)||1, r=p.dir*(px-p.entry)/risk, slR=p.dir*(p.stop-p.entry)/risk, col=r>=0?'var(--long)':'var(--short)';
  const hrs=p.filledAt?Math.round((Date.now()-p.filledAt)/3600e3):null, age=hrs==null?'':hrs<24?`${hrs} 小時`:`${Math.floor(hrs/24)} 天 ${hrs%24} 小時`;
  return `<button type="button" class="pcard" data-sym="${esc(p.sym)}"><span class="hd"><span style="display:flex;gap:8px;align-items:center"><b class="mono" style="font-size:18px">${esc(p.sym)}</b><span class="dir ${p.dir>0?'L':'S'}">${p.dir>0?'多':'空'}</span><span class="tag ${p.model==='signal'?'sig':''}">${p.model==='signal'?'⚡訊號':'📈趨勢'}</span>${p.be?'<span class="chip" style="font-size:11px">已保本</span>':''}</span><span class="r" style="color:${col}">${r>=0?'+':''}${r.toFixed(2)}R</span></span>
      <span class="ptrack" aria-hidden="true"><i class="sl" style="left:${P(slR)}%"></i><i class="tp" style="left:${P(p.model==='signal'?3:1)}%"></i><i class="dot" style="left:${P(r)}%;border-color:${col}"></i></span>
      <span class="ft"><span>止損 ${fp(p.stop)}</span><span>進場 ${fp(p.entry)}</span><span style="color:var(--accent)">${p.model==='signal'?'止盈 '+fp(p.tp):'TP1 '+fp(p.tp1)}</span></span>
      <span class="ft" style="font-family:var(--f-body)"><span>現價 ${fp(px)}</span><span>${age?(view==='track'?'持倉 '+age:'跳出 '+age+'前'):''}</span></span>${sizeTxt(p.entry,p.stop0)}${p.be||slR>=0?'<div class="chase mute">止損已移到開倉價以上，錯過的人不建議新進</div>':chase(p.dir,p.entry,risk,nowPx(p.sym)||px,p.model==='signal'?p.tp:null)}</button>`;
}
const ageTxt=p=>{ const h=p.filledAt?Math.round((Date.now()-p.filledAt)/3600e3):null; return h==null?'':h<24?`${h} 小時`:`${Math.floor(h/24)} 天 ${h%24} 小時`; };
const enterD=p=>{ const risk=Math.abs(p.entry-p.stop0)||1; return p.dir*((nowPx(p.sym)||posPx(p))-p.entry)/risk; };
// 交易室精簡卡：幣、方向、狀態標籤＋進場／止損／止盈；倉位、邏輯等說明點進去看
function ocardHTML(p){
  const d=enterD(p), ok=d<=0.3, px=nowPx(p.sym)||posPx(p), tp=p.model==='signal'?p.tp:p.tp1, a=ageTxt(p);
  const ln=Math.max(...[p.entry,p.stop,tp].map(v=>String(fp(v)).length));   // 小數位很長的幣（0.007640）字縮小，不讓數字跑出卡片
  return `<button type="button" class="ocard ${p.dir>0?'L':'S'}" data-sym="${esc(p.sym)}"><span class="hd"><span style="display:flex;gap:8px;align-items:center"><b class="mono" style="font-size:18px">${esc(p.sym)}</b><span class="dir ${p.dir>0?'L':'S'}">${p.dir>0?'多':'空'}</span>${p.cold?'<span title="成交額前 60 名以外的冷門幣，回測表現較差、建議小倉" style="font-size:12px;color:var(--muted)">🧊 冷門</span>':''}</span><span class="ago">${a?a+'前':''}</span></span>
    <span class="sub"><span class="st ${ok?'ok':'sm'}">${ok?'可進場':'小倉／掛回踩'}</span><span class="muted mono">現價 ${fp(px)}・${d>=0?'+':''}${d.toFixed(2)}R</span></span>
    <span class="lv3 ${ln>9?'s':ln>7?'m':''}"><span><span class="k">進場</span><div class="v">${fp(p.entry)}</div></span><span class="s"><span class="k">止損</span><div class="v">${fp(p.stop)}</div></span><span class="t"><span class="k">${p.model==='signal'?'止盈':'TP1'}</span><div class="v">${fp(tp)}</div></span></span>
    <span class="more">查看詳情</span></button>`;
}
function renderPositions(){
  const ps=DataSource.mode==='live'?(DataSource.positions||[]):[], open=ps.filter(canEnter);
  $('nP').textContent=view==='track'?ps.length:open.length;
  $('openN').textContent=open.length?`${open.length} 筆可以做`:'';
  const ord=(a,b)=>((enterD(a)>0.3)-(enterD(b)>0.3))||((b.filledAt||0)-(a.filledAt||0));
  for(const [m,id,c,name] of [['signal','openSig','ocSig','訊號策略'],['trend','openTrend','ocTrend','趨勢策略']]){
    const xs=open.filter(p=>p.model===m).sort(ord); $(c).textContent=xs.length;
    $(id).innerHTML=xs.length? xs.map(ocardHTML).join('') : `<div class="open-empty">${name}目前沒有可以做的單。<br>有新單時會出現在這裡，也會推到 Discord。</div>`;
  }
  $('posSec').hidden=!ps.length; if(!ps.length) return; renderRisk(ps);
  $('posN').textContent=`${ps.length} 筆`;
  $('posGrid').innerHTML=ps.map(pcardHTML).join('');
}
$('openGrid').addEventListener('click',e=>{ const b=e.target.closest('.ocard'); if(!b) return; selected=b.dataset.sym; openDetail(); });
// ⚡訊號／📈趨勢 分頁：點趨勢整塊往右滑（實際是軌道往左移半格），記住上次選的
function setOTab(t){ if(!['sig','trend','watch'].includes(t)) t='sig'; const tr=$('otrack'); tr.classList.toggle('trend',t==='trend'); tr.classList.toggle('watch',t==='watch');
  for(const [id,k] of [['otabSig','sig'],['otabTrend','trend'],['otabWatch','watch']]) $(id).setAttribute('aria-selected',t===k); store.set('smc-otab',t); }
for(const b of [$('otabSig'),$('otabTrend'),$('otabWatch')]) b.addEventListener('click',()=>setOTab(b.dataset.t));
setOTab(store.get('smc-otab')||'sig');
$('posGrid').addEventListener('click',e=>{ const b=e.target.closest('.pcard'); if(!b) return; selected=b.dataset.sym; openDetail(); });
function renderToday(){
  const box=$('todayBox'); if(!Cal.ok){ box.innerHTML='<p class="muted">數據日曆暫時抓不到</p>'; return; }
  const now=Date.now(), list=Cal.events.filter(e=>e.ts>=now-3600e3 && e.ts<=now+36*3600e3 && e.rank>=2).slice(0,5);
  if(!list.length){ box.innerHTML='<p class="muted">接下來 36 小時沒有重要數據</p>'; return; }
  box.innerHTML=list.map(e=>{ const t=new Date(e.ts), day=t.toDateString()===new Date().toDateString()?'':'明天 ';
    return `<div class="box-row"><span>${day}${String(t.getHours()).padStart(2,'0')}:${String(t.getMinutes()).padStart(2,'0')} ${esc(e.countryZh||e.country)} ${esc(e.titleZh||e.title)}</span><span class="imp" style="color:${e.rank>=3?'var(--short)':'var(--accent)'}">${e.rank>=3?'高':'中'}</span></div>`; }).join('')
    +'<button type="button" class="link" id="todayMore" style="align-self:flex-start;border:0;background:none;color:var(--accent);padding:0;cursor:pointer;font:inherit">看完整日曆 →</button>';
  $('todayMore').onclick=()=>openDrawer('calPane');
}
function renderFeedBox(){
  const box=$('feedBox'), list=Feed.items.slice(0,4);
  if(!list.length){ box.innerHTML='<p class="muted">還沒有推播</p>'; return; }
  const ago=t=>{ const m=Math.max(0,Math.round((Date.now()-t)/60e3)); return m<60?`${m} 分鐘前`:m<1440?`${Math.round(m/60)} 小時前`:`${Math.round(m/1440)} 天前`; };
  box.innerHTML=list.map(i=>`<div style="display:flex;flex-direction:column;gap:2px"><b style="font-size:13px">${esc(String(i.title||'').replace(/<[^>]+>/g,'').replace(/\*/g,''))}</b><span class="muted" style="font-size:12px">${ago(i.t)}</span></div>`).join('')
    +'<button type="button" id="feedMore" style="align-self:flex-start;border:0;background:none;color:var(--accent);padding:0;cursor:pointer;font:inherit">打開提醒中心 →</button>';
  $('feedMore').onclick=()=>openDrawer('alertsPane');
}
$('greetAn').onclick=()=>go('analyst');

// ---- 資金流地球：獨立全螢幕頁，可以拖曳旋轉、滾輪縮放 ----
const Globe=(()=>{
  const c=$('globeCv'), pts=[], N=1800, ga=Math.PI*(3-Math.sqrt(5));
  for(let i=0;i<N;i++){ const y=1-(i/(N-1))*2, r=Math.sqrt(1-y*y), t=ga*i; pts.push([Math.cos(t)*r,y,Math.sin(t)*r]); }
  const cities=[[25,121],[35,139],[1,103],[22,114],[37,127],[51,0],[40,-74],[37,-122],[-33,151],[48,2],[25,55],[19,72],[-23,-46],[52,13],[55,37],[13,100],[-6,106],[43,-79]];
  const v=([la,lo])=>{ const a=la*Math.PI/180, b=lo*Math.PI/180; return [Math.cos(a)*Math.cos(b),Math.sin(a),Math.cos(a)*Math.sin(b)]; };
  let arcs=[], coins=[], rot=0, tilt=.38, zoom=1, raf=0, W=0, H=0, dpr=1, drag=null, idle=0, open=false;
  const legend=()=>{ const up=coins.filter(x=>x.chg>=0).length; $('globeLegend').innerHTML=`<span style="color:#2fbf9b">綠光 = 24h 上漲（${up} 個）</span><span style="color:#ee6a6a">紅光 = 24h 下跌（${coins.length-up} 個）</span><span>資料：BingX 掃描中的幣</span>`; };
  const pickCoins=()=>{ coins=(DataSource.list||[]).map(sym=>{ const s=DataSource.series[sym]; if(!s||s.length<25) return null; const a=s[s.length-25].c, b=s[s.length-1].c; return {sym,chg:(b/a-1)*100}; }).filter(Boolean);
    if(!coins.length) coins=['BTC','ETH','SOL','BNB','XRP','DOGE'].map(sym=>({sym,chg:(Math.random()-.5)*10})); };
  const add=()=>{ let a=Math.floor(Math.random()*cities.length), b; do{ b=Math.floor(Math.random()*cities.length); }while(b===a); const k=coins[Math.floor(Math.random()*coins.length)];
    arcs.push({a:v(cities[a]),b:v(cities[b]),t:0,sp:.003+Math.random()*.004,k,c:k.chg>=0?'#2fbf9b':'#ee6a6a'}); };
  const size=()=>{ dpr=Math.min(2,devicePixelRatio||1); W=c.clientWidth; H=c.clientHeight; c.width=W*dpr; c.height=H*dpr; };
  const draw=()=>{
    const g=c.getContext('2d'); g.setTransform(dpr,0,0,dpr,0,0); g.clearRect(0,0,W,H);
    const R=Math.min(W,H)*.36*zoom, cx=W/2, cy=H*.54;
    if(!drag){ idle++; if(idle>90) rot+=.0018; }
    const cr=Math.cos(rot), sr=Math.sin(rot), ct=Math.cos(tilt), st=Math.sin(tilt);
    const proj=p=>{ const x=p[0]*cr-p[2]*sr, z=p[0]*sr+p[2]*cr, y=p[1]; return [cx+x*R, cy-(y*ct-z*st)*R, y*st+z*ct]; };
    const glow=g.createRadialGradient(cx,cy,R*.9,cx,cy,R*1.25); glow.addColorStop(0,'rgba(80,140,255,.18)'); glow.addColorStop(1,'rgba(80,140,255,0)'); g.fillStyle=glow; g.fillRect(0,0,W,H);
    g.beginPath(); g.arc(cx,cy,R,0,Math.PI*2); g.fillStyle='rgba(10,22,44,.85)'; g.fill(); g.strokeStyle='rgba(110,198,255,.3)'; g.lineWidth=1.2; g.stroke();
    for(const p of pts){ const q=proj(p); if(q[2]<0) continue; g.fillStyle=`rgba(140,175,235,${.1+q[2]*.6})`; g.fillRect(q[0]-1.1,q[1]-1.1,2.2,2.2); }
    for(const cy2 of cities){ const q=proj(v(cy2)); if(q[2]>0){ g.beginPath(); g.arc(q[0],q[1],2.4,0,Math.PI*2); g.fillStyle='rgba(240,180,76,.8)'; g.fill(); } }
    g.font='700 12px "JetBrains Mono",monospace'; g.textBaseline='middle';
    for(const ar of arcs){
      ar.t+=ar.sp; const head=Math.min(1,ar.t*1.35), tail=Math.max(0,ar.t*1.35-.5);
      const pt=s=>{ const m=[0,1,2].map(k=>ar.a[k]*(1-s)+ar.b[k]*s), l=Math.hypot(...m), h=1+Math.sin(s*Math.PI)*.38; return proj(m.map(x=>x/l*h)); };
      g.beginPath(); for(let i=0;i<=48;i++){ const q=pt(tail+(head-tail)*i/48); i?g.lineTo(q[0],q[1]):g.moveTo(q[0],q[1]); }
      g.strokeStyle=ar.c; g.lineWidth=2; g.shadowColor=ar.c; g.shadowBlur=14; g.stroke(); g.shadowBlur=0;
      const hq=pt(head); if(hq[2]>-.2){ g.beginPath(); g.arc(hq[0],hq[1],3.2,0,Math.PI*2); g.fillStyle='#fff'; g.fill();
        if(ar.t<.78){ const txt=`${ar.k.sym} ${ar.k.chg>=0?'+':''}${ar.k.chg.toFixed(1)}%`, w=g.measureText(txt).width+12; g.fillStyle='rgba(6,10,19,.85)'; g.fillRect(hq[0]+8,hq[1]-10,w,20); g.fillStyle=ar.c; g.fillText(txt,hq[0]+14,hq[1]); } }
    }
    for(let i=arcs.length-1;i>=0;i--) if(arcs[i].t>1.05){ arcs.splice(i,1); add(); }
    raf=open?requestAnimationFrame(draw):0;
  };
  c.addEventListener('pointerdown',e=>{ drag={x:e.clientX,y:e.clientY,rot,tilt}; idle=0; c.setPointerCapture(e.pointerId); });
  c.addEventListener('pointermove',e=>{ if(!drag) return; rot=drag.rot-(e.clientX-drag.x)*.006; tilt=Math.max(-1.2,Math.min(1.2,drag.tilt+(e.clientY-drag.y)*.004)); });
  c.addEventListener('pointerup',()=>{ drag=null; idle=0; }); c.addEventListener('pointercancel',()=>{ drag=null; });
  c.addEventListener('wheel',e=>{ e.preventDefault(); zoom=Math.max(.6,Math.min(2.2,zoom*(e.deltaY>0?.92:1.08))); },{passive:false});
  addEventListener('resize',()=>{ if(open) size(); });
  return {
    show(){ open=true; size(); pickCoins(); arcs=[]; for(let i=0;i<12;i++){ add(); arcs[i].t=Math.random()*.9; }
      legend();
      if(!raf) raf=requestAnimationFrame(draw); },
    hide(){ open=false; },
    refresh(){ if(open && DataSource.list && DataSource.list.length){ pickCoins(); legend(); for(const a of arcs) if(!coins.includes(a.k)) a.k=coins[Math.floor(Math.random()*coins.length)]; } },
    get open(){ return open; }
  };
})();
// ---- 網站底色（總覽頁切換，存在這台瀏覽器） ----
const THEMES=[['auto','跟系統','linear-gradient(135deg,#10141d 50%,#f3f4f7 50%)'],['dark','深色','#10141d'],['midnight','午夜藍','#0a1122'],['black','純黑','#000'],['forest','墨綠','#0b1512'],['plum','深紫','#130f1c'],['light','淺色','#f3f4f7'],['cream','米白','#f6f1e7']];
function setTheme(t){ if(t==='auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme',t); store.set('smc-theme',t); renderThemes(); }
function renderThemes(){ const cur=store.get('smc-theme')||'auto'; $('themeSw').innerHTML=THEMES.map(([k,n,c])=>`<button type="button" data-t="${k}" aria-pressed="${cur===k}"><i style="background:${c}"></i>${n}</button>`).join(''); }
$('themeSw').addEventListener('click',e=>{ const b=e.target.closest('button'); if(b) setTheme(b.dataset.t); });
renderThemes();
go(location.hash.slice(1)||'home',false);   // 直接打開 #stats 這種網址也能到對的分頁
// ---- 滑鼠光暈：更新背景與卡片邊框的光點位置 ----
(function glow(){
  if(matchMedia('(hover: none)').matches) return;
  let mx=-999, my=-999, queued=false;
  const apply=()=>{ queued=false; const root=document.documentElement; root.style.setProperty('--mx',mx+'px'); root.style.setProperty('--my',my+'px');
    for(const el of document.querySelectorAll('.pane')){ if(!el.offsetParent) continue; const r=el.getBoundingClientRect();
      if(mx<r.left-260||mx>r.right+260||my<r.top-260||my>r.bottom+260){ el.style.setProperty('--px','-999px'); continue; }
      el.style.setProperty('--px',(mx-r.left)+'px'); el.style.setProperty('--py',(my-r.top)+'px'); } };
  addEventListener('pointermove',e=>{ mx=e.clientX; my=e.clientY; if(!queued){ queued=true; requestAnimationFrame(apply); } },{passive:true});
  addEventListener('scroll',()=>{ if(!queued){ queued=true; requestAnimationFrame(apply); } },{passive:true});
})();
// ---- 會員：右上角顯示 UID、登出；管理員多一個「會員審核」 ----
// 管理員功能（成績單、回測、持倉與看板、交易紀錄、會員管理）都在左側「管理員」區，只有管理者看得到
var meKnown=false;
function showAdmin(on){ for(const id of ['admSec','trackBtn','statsBtn','btBtn','journalBtn','adminLink']) $(id).hidden=!on;
  if(!on && ['bt','stats','track','journal'].includes(view)) go('room'); }
fetch('api/member/me',{cache:'no-store'}).then(async r=>{ const j=await r.json().catch(()=>null); if(!r.ok){ if(j&&j.gate===false){ showAdmin(true); $('adminLink').hidden=true; } return null; } return j; }).then(m=>{ meKnown=true; if(!m) return;
  const sup=m.uid==='admin';
  $('meBox').hidden=false; $('meName').textContent=sup?'管理員':`UID ${m.uid}${m.admin?'（管理者）':''}`; showAdmin(!!m.admin); { const h=new Date().getHours(), hi=h<5?'夜深了':h<11?'早安':h<18?'午安':'晚安'; $('heroHi').textContent=sup?`${hi}，管理員`:`${hi}${m.name?'，'+m.name:''}`; } }).catch(()=>{ meKnown=true; });
$('logoutBtn').onclick=async()=>{ await fetch('api/member/logout',{method:'POST'}).catch(()=>{}); location.replace('/login'); };
const c=store.get('smc-calc'); if(c){ $('equity').value=c.eq; $('riskPct').value=c.rp; $('margin').value=c.mg; }
(async()=>{
  await DataSource.init();
  if(DataSource.mode==='live'){
    if(DataSource.serverRules) rules={...DEFAULTS,...DataSource.serverRules};
    $('srcChip').classList.add('live'); $('srcTxt').textContent='BingX 即時資料';
    $('autoLbl').textContent='每分鐘自動更新'; $('pushRules').hidden=false;
    $('note').textContent='資料來自 BingX USDT 永續合約（已收盤的 1H / 4H K 棒），後端每 15 分鐘掃描一次。推薦幣種用策略①：4H EMA50 / EMA200 同向＋MACD 金叉＋爆量 1.5 倍，觸發後推到 Discord；止損 2 倍 ATR、1H 結構延續移保本、3 倍 ATR 移動止損。僅供個人投資記錄，非投資建議。';
    if(!DataSource.list.length){ $('note').textContent='伺服器第一次掃描中，完成後會自動顯示。';
      const wait=setInterval(async()=>{ await DataSource.refresh(); if(DataSource.list.length){ clearInterval(wait); scan(); } },8000); }
  }
  syncForm(); scan(); loadCal(); loadAlerts();
  if(DataSource.mode==='live'){ setInterval(()=>loadAlerts(true),60000); loadSent(); setInterval(loadSent,60000); }
})();

// ================= 交易座位模式（6 螢幕交易牆，一鍵切換） =================
const Desk=(()=>{
  let on=false, clockT=null, news={items:[],at:0}, perf=null, perfAt=0;
  // 即時價（Binance 合約公開 WebSocket，只用來讓畫面動；跟 BingX 價差超過 3% 就不用）
  let ws=null, live={}, wsSyms='', prevSig=null, hotT=null;
  const lpx=sym=>{ const l=live[sym], b=nowPx(sym); return l&&(!b||Math.abs(l.p/b-1)<0.03)? l.p : b; };
  function connect(){
    const syms=['BTC','ETH','SOL','XRP','DOGE','BNB',...(DataSource.positions||[]).map(p=>p.sym)].filter((x,i,a)=>a.indexOf(x)===i), key=syms.join(',');
    if(ws&&wsSyms===key&&ws.readyState<2) return; try{ if(ws){ ws.onclose=null; ws.close(); } }catch(e){}
    wsSyms=key;
    try{ ws=new WebSocket('wss://fstream.binance.com/stream?streams='+syms.map(x=>x.toLowerCase()+'usdt@miniTicker').join('/'));
      ws.onmessage=e=>{ try{ const d=JSON.parse(e.data).data; const sym=d.s.replace(/USDT$/,''), p=+d.c, o=+d.o, old=live[sym]; live[sym]={p,o,dir:old?(p>old.p?1:p<old.p?-1:old.dir):0,chg:old?p!==old.p:false}; }catch(_){} };
      const me=ws; ws.onclose=()=>{ if(on&&ws===me) setTimeout(()=>{ if(on&&ws===me){ wsSyms=''; connect(); } },5000); };
    }catch(e){} }
  const pad=n=>String(n).padStart(2,'0'), TW=t=>new Date(t+8*3600e3);
  const fit=()=>{ const s=Math.min(innerWidth/1440, innerHeight/900); $('dk').style.transform=`translate(-50%,-50%) scale(${s})`; };
  const chg24=sym=>{ const l=live[sym]; if(l&&l.o&&lpx(sym)===l.p) return (l.p/l.o-1)*100; const s=DataSource.series[sym]; if(!s||s.length<26) return null; return (lpx(sym)/s[s.length-25].c-1)*100; };
  const pctTxt=v=>v==null?'':`${v>=0?'+':''}${v.toFixed(1)}%`;
  async function loadNews(){ try{ const r=await fetch('api/news',{cache:'no-store'}); if(r.ok){ news=await r.json(); renderNews(); } }catch(e){} }
  async function loadPerf(){ if(Date.now()-perfAt<5*60e3) return; perfAt=Date.now(); try{ const r=await fetch('api/stats',{cache:'no-store'}); if(r.ok){ perf=(await r.json()).perf; renderSub(); } }catch(e){} }
  function renderSub(){ const a=perf&&perf.all, n=(DataSource.list||[]).length;
    $('dkSub').textContent=`背景監控 ${n} 個幣・2 個策略運作中${a&&a.n?`・實盤 ${a.net>=0?'+':''}${a.net}R（扣成本 ${a.n} 筆、勝率 ${Math.round((a.winRate||0)*100)}%）`:''}`; }
  function renderNews(){
    const it=(news.items||[]).slice(0,6);
    $('dkNewsAt').textContent=news.at?`${ago(news.at)}更新`:'';
    $('dkNews').innerHTML=it.length? it.map(n=>`<a class="dk-news" href="${esc(n.link)}" target="_blank" rel="noopener"><b>${esc(n.title)}</b><small>${esc(n.source)}・${n.t?ago(n.t):''}</small></a>`).join('') : '<div class="dk-empty">新聞載入中…（每 15 分鐘從動區動趨、鏈新聞、區塊客更新）</div>';
  }
  function renderTicker(){
    const syms=['BTC','ETH','SOL','XRP','DOGE','BNB',...(DataSource.positions||[]).map(p=>p.sym)].filter((x,i,a)=>a.indexOf(x)===i && DataSource.series[x]);
    const parts=syms.map(s=>{ const l=live[s], c=chg24(s); return `${esc(s)} <b class="${l&&l.dir>0?'dk-up':l&&l.dir<0?'dk-dn':''} ${l&&l.chg?'dk-fl':''}">${fp(lpx(s))}</b> <small style="color:${c>=0?'#2fbf9b':'#ee6a6a'}">${pctTxt(c)}</small>`; });
    (Feed.items||[]).slice(0,3).forEach(f=>parts.push(esc(f.title)));
    const txt=parts.join('　　');
    $('dkTick').innerHTML=`<span>${txt}</span><span>${txt}</span>`; for(const k in live) live[k].chg=false;
  }
  function renderWeather(){
    const d=Sent.d||{}, a=d.analyst, btc=results.find(r=>r.sym==='BTC'), n=results.length, tr=results.filter(r=>r.trend).length;
    const col=v=>v>0?'#2fbf9b':v<0?'#ee6a6a':'#e5a13a';
    $('dkVerdict').textContent=a?a.verdict:'—'; $('dkVerdict').style.color=a?col(a.score):'#e8edf7';
    $('dkScore').textContent=a?`分析師 ${a.score>0?'+':''}${a.score} 分`:'';
    $('dkNeedle').style.left=a?`${Math.max(2,Math.min(98,50+a.score/(a.max||10)*50))}%`:'50%';
    const pt=n?tr/n:0; $('dkRegime').textContent=n?(pt>=0.4?'趨勢盤':pt<0.25?'盤整盤':'轉換中'):'';
    const k=(l,v,c)=>`<div><span>${l}</span><b style="color:${c||'#e8edf7'}">${v??'—'}</b></div>`;
    $('dkWeather').innerHTML=k('恐懼貪婪',d.fng&&d.fng.now,d.fng&&(d.fng.now<46?'#ee6a6a':d.fng.now>54?'#2fbf9b':'#e5a13a'))+k('BTC 多空比',d.ls&&d.ls.global.ratio)+k('資金費率',d.funding&&d.funding.avg!=null?`${d.funding.avg>=0?'+':''}${d.funding.avg.toFixed(3)}%`:null,'#e5a13a')
      +k('有 4H 趨勢',n?Math.round(pt*100)+'%':null)+k('BTC 4H',btc?(btc.trend>0?'多頭':btc.trend<0?'空頭':'盤整'):null,btc&&col(btc.trend))+k('穩定幣 7 天',d.stable?`${d.stable.chg7>=0?'+':''}${d.stable.chg7}%`:null,d.stable&&col(d.stable.chg7));
  }
  function renderChart(){
    const h=(DataSource.htf&&DataSource.htf('BTC'))||[], c=$('dkChart'), g=c.getContext('2d'), W=808, H=400; g.clearRect(0,0,W,H);
    const px=lpx('BTC'), ch=chg24('BTC'); $('dkBtc').innerHTML=px?`${fp(px)} <b style="color:${ch>=0?'#2fbf9b':'#ee6a6a'}">${pctTxt(ch)}</b>`:'';
    if(h.length<30){ g.fillStyle='#7f8fb0'; g.font='24px sans-serif'; g.fillText('K 線載入中…',20,60); return; }
    const all=h.map(b=>[b.o,b.h,b.l,b.c]), cs=all.slice(-70); if(px){ const l=cs[cs.length-1]; cs[cs.length-1]=[l[0],Math.max(l[1],px),Math.min(l[2],px),px]; }
    const lo=Math.min(...cs.map(x=>x[2])), hi=Math.max(...cs.map(x=>x[1])), Y=v=>12+(hi-v)/(hi-lo||1)*(H-40), bw=W/cs.length;
    g.strokeStyle='rgba(60,80,120,.25)'; g.lineWidth=1; for(let k=0;k<5;k++){ const y=12+k*(H-40)/4; g.beginPath(); g.moveTo(0,y); g.lineTo(W,y); g.stroke(); }
    let e=all[Math.max(0,all.length-90)][3]; const k2=2/21; for(let i=Math.max(0,all.length-90);i<all.length-70;i++) e=all[i][3]*k2+e*(1-k2);
    g.strokeStyle='rgba(229,161,58,.8)'; g.lineWidth=2.5; g.beginPath(); cs.forEach((x,i)=>{ e=x[3]*k2+e*(1-k2); const xx=i*bw+bw/2; i?g.lineTo(xx,Y(e)):g.moveTo(xx,Y(e)); }); g.stroke();
    cs.forEach((x,i)=>{ const up=x[3]>=x[0], col=up?'#2fbf9b':'#ee6a6a', xx=i*bw+bw/2; g.strokeStyle=col; g.lineWidth=2; g.beginPath(); g.moveTo(xx,Y(x[1])); g.lineTo(xx,Y(x[2])); g.stroke(); g.fillStyle=col; g.fillRect(xx-bw*.32,Math.min(Y(x[0]),Y(x[3])),bw*.64,Math.max(2,Math.abs(Y(x[0])-Y(x[3])))); });
    const last=cs[cs.length-1][3], ly=Y(last); g.setLineDash([6,6]); g.strokeStyle='rgba(255,255,255,.4)'; g.beginPath(); g.moveTo(0,ly); g.lineTo(W,ly); g.stroke(); g.setLineDash([]);
    const pu=$('dkPulse'); if(pu){ pu.style.top=(ly/2)+'px'; pu.style.left=((cs.length-0.5)*bw/2)+'px'; pu.style.background=last>=cs[cs.length-1][0]?'#2fbf9b':'#ee6a6a'; }
    g.fillStyle=last>=cs[cs.length-1][0]?'#2fbf9b':'#ee6a6a'; g.fillRect(W-140,ly-16,140,32); g.fillStyle='#fff'; g.font='700 22px "JetBrains Mono",monospace'; g.textAlign='right'; g.fillText(fp(last),W-10,ly+8);
    g.fillStyle='rgba(229,161,58,.9)'; g.font='700 20px "JetBrains Mono",monospace'; g.textAlign='left'; g.fillText('EMA 20',10,H-8);
  }
  function renderSignals(){
    const tag=(txt,c)=>`<span class="dk-tg" style="color:${c};border-color:${c}">${txt}</span>`, D=d=>`<span style="font-size:11.5px;font-weight:700;color:${d>0?'#2fbf9b':'#ee6a6a'}">${d>0?'多':'空'}</span>`;
    const rows=[];
    for(const r of results.filter(r=>r.kind==='sig')) rows.push([r.sym,r.dir,'📈 趨勢',tag('剛觸發','#e5a13a')]);
    for(const a of (DataSource.signal||[]).filter(a=>a.state==='trigger')) if(!(DataSource.positions||[]).some(p=>p.sym===a.sym&&p.model==='signal')) rows.push([a.sym,a.trend,'⚡ 訊號',tag('剛觸發','#e5a13a')]);
    for(const p of (DataSource.positions||[])){ const risk=Math.abs(p.entry-p.stop0)||1, r=p.dir*(lpx(p.sym)-p.entry)/risk; rows.push([p.sym,p.dir,p.model==='signal'?'⚡ 訊號':'📈 趨勢',p.be?tag('已保本','#9fb2d9'):tag(`${r>=0?'+':''}${r.toFixed(2)}R`,r>=0?'#2fbf9b':'#ee6a6a')]); }
    for(const d of (DataSource.closed||[])) rows.push([d.sym,d.dir,d.model==='signal'?'⚡ 訊號':'📈 趨勢',tag(`${{win:'止盈',loss:'止損',be:'保本'}[d.status]||'結束'} ${d.R>0?'+':''}${(d.R||0).toFixed(1)}R`,d.R>0?'#2fbf9b':d.R<0?'#ee6a6a':'#9fb2d9')]);
    const keyOf=r=>r[0]+r[2], cur=new Set(rows.filter(r=>/剛觸發/.test(r[3])).map(keyOf)), fresh=prevSig?[...cur].filter(k=>!prevSig.has(k)):[];
    if(fresh.length){ const m=$('dkSigMon'); m.classList.remove('hot'); void m.offsetWidth; m.classList.add('hot'); clearTimeout(hotT); hotT=setTimeout(()=>m.classList.remove('hot'),4000);
      const r=rows.find(x=>keyOf(x)===fresh[0]), pop=$('dkPop'); pop.innerHTML=`<b style="font-size:10px;opacity:.85">Discord・聚寶盆</b><b>${r[2]}｜${esc(r[0])}USDT　${r[1]>0?'多':'空'}</b><span style="opacity:.9">訊號成立</span>`; pop.style.animation='none'; void pop.offsetWidth; pop.style.animation=''; }
    prevSig=cur;
    $('dkSig').innerHTML=rows.length? rows.slice(0,8).map(([s,d,st,t])=>`<div class="dk-r ${fresh.includes(s+st)?'dk-new':''}"><b class="mono">${esc(s)}</b>${D(d)}<span class="s">${st}</span>${t}</div>`).join('') : '<div class="dk-empty">目前沒有訊號和持倉，背景監控中。條件滿足時會出現在這裡並推到 Discord。</div>';
  }
  function renderPos(){
    const ps=(DataSource.positions||[]).slice(0,3), P=r=>Math.max(2,Math.min(98,(r+1)/4*100));
    let atRisk=0; for(const p of (DataSource.positions||[])){ const r0=Math.abs(p.entry-p.stop0)||1, l=p.dir*(p.stop-p.entry)/r0; if(l<0) atRisk+=-l; }
    $('dkRisk').textContent=(DataSource.positions||[]).length?`全部打到止損 −${atRisk.toFixed(1)}R（約 −${Math.round(atRisk*Sizer.R)}U）`:'';
    const sig=ps.map(p=>p.sym+p.model+p.stop).join('|'); if(sig===posSig&&$('dkPos').children.length){ updatePos(); return; } posSig=sig;
    $('dkPos').innerHTML=ps.length? ps.map((p,i)=>{ const risk=Math.abs(p.entry-p.stop0)||1, r=p.dir*(lpx(p.sym)-p.entry)/risk, c=r>=0?'#2fbf9b':'#ee6a6a';
      return `<div style="margin-bottom:6px"><div style="display:flex;justify-content:space-between;font-size:12.5px"><span><b class="mono">${esc(p.sym)}</b> <span style="font-size:11.5px;font-weight:700;color:${p.dir>0?'#2fbf9b':'#ee6a6a'}">${p.dir>0?'多':'空'}</span> <span style="font-size:10.5px;color:#7f8fb0">${p.model==='signal'?'⚡ 訊號':'📈 趨勢'}${p.be?'・已保本':''}</span></span><b class="mono" id="dkPR${i}" style="color:${c}">${r>=0?'+':''}${r.toFixed(2)}R</b></div>
        <div class="dk-trk"><b id="dkPD${i}" style="left:${P(r)}%;border-color:${c};color:${c}"></b></div><div class="mono" style="display:flex;justify-content:space-between;font-size:10.5px;color:#7f8fb0"><span>止損 ${fp(p.stop)}</span><span>進場 ${fp(p.entry)}</span><span style="color:#e5a13a">${p.model==='signal'?'止盈 '+fp(p.tp):'TP1 '+fp(p.tp1)}</span></div></div>`; }).join('')
      + ((DataSource.positions||[]).length>3?`<div class="dk-empty">還有 ${(DataSource.positions||[]).length-3} 筆，切回一般模式看全部</div>`:'')
      : '<div class="dk-empty">目前沒有持倉。</div>';
  }
  let posSig='';
  function updatePos(){ const P=r=>Math.max(2,Math.min(98,(r+1)/4*100));
    (DataSource.positions||[]).slice(0,3).forEach((p,i)=>{ const risk=Math.abs(p.entry-p.stop0)||1, r=p.dir*(lpx(p.sym)-p.entry)/risk, c=r>=0?'#2fbf9b':'#ee6a6a', t=$('dkPR'+i), d=$('dkPD'+i); if(!t||!d) return;
      const txt=`${r>=0?'+':''}${r.toFixed(2)}R`; if(t.textContent!==txt){ t.textContent=txt; t.style.color=c; t.classList.remove('dk-fl'); void t.offsetWidth; t.classList.add('dk-fl'); } d.style.left=P(r)+'%'; d.style.borderColor=c; d.style.color=c; }); }
  function liveTick(){ if(!on) return; renderTicker(); renderChart(); updatePos(); }
  function renderFeed(){
    const it=(Feed.items||[]).slice(0,4); const t=x=>{ const d=TW(x); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
    $('dkFeed').innerHTML=it.length? it.map(f=>`<div class="dk-line"><span>${t(f.t)}</span> ${esc(f.title)}</div>`).join('') : '<div class="dk-empty">還沒有推播紀錄。</div>';
    const f=it[0]; $('dkPop').innerHTML=f?`<b style="font-size:10px;opacity:.85">Discord・聚寶盆</b><b>${esc(f.title)}</b><span style="opacity:.9">${esc((f.body||'').split('\n')[0]||'')}</span>`:'<b style="font-size:10px;opacity:.85">Discord・聚寶盆</b><b>訊號會推到這裡</b>';
  }
  function renderClock(){
    const t=Date.now(), d=TW(t), H1=3600e3, H4=4*H1, left=ms=>{ const s=Math.floor(ms/1000); return `${pad(Math.floor(s/3600))}:${pad(Math.floor(s%3600/60))}:${pad(s%60)}`; };
    $('dkClock').textContent=`${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; $('dkHm').textContent=`${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    $('dkH1').textContent=left(Math.ceil(t/H1)*H1-t); $('dkH4').textContent=left(Math.ceil(t/H4)*H4-t);
  }
  function render(){ if(!on) return; fit(); renderTicker(); renderWeather(); renderChart(); renderNews(); renderSignals(); renderPos(); renderFeed(); renderClock(); renderSub(); }
  function open(){ on=true; $('deskView').hidden=false; document.body.style.overflow='hidden'; store.set('smc-desk',1); const dk=$('dk'); dk.classList.remove('boot'); void dk.offsetWidth; dk.classList.add('boot'); setTimeout(()=>dk.classList.remove('boot'),2600); render(); loadNews(); loadPerf(); connect(); clearInterval(clockT); let k=0; clockT=setInterval(()=>{ renderClock(); if(++k%2===0) liveTick(); if(k%30===0) connect(); if(Date.now()-(news.fetched||0)>5*60e3){ news.fetched=Date.now(); loadNews(); } },1000); }
  function close(){ on=false; $('deskView').hidden=true; document.body.style.overflow=''; store.set('smc-desk',0); clearInterval(clockT); try{ if(ws){ ws.onclose=null; ws.close(); } }catch(e){} ws=null; wsSyms=''; }
  $('deskBtn').onclick=open; $('dkExit').onclick=close;
  addEventListener('keydown',e=>{ if(on&&e.key==='Escape') close(); });
  addEventListener('resize',()=>{ if(on) fit(); });
  if(store.get('smc-desk') && innerWidth>=1000) setTimeout(open,0);
  const api={ render, open, close, get on(){ return on; } }; window.__desk=api; return api;
})();

// ================= 幣種搜尋＋分析頁（BingX 所有 USDT 永續） =================
const Coin=(()=>{
  let list=[], listAt=0, sym=null, sel=0, matches=[];
  async function loadList(){ if(Date.now()-listAt<5*60e3&&list.length) return; try{ const r=await fetch('api/symbols',{cache:'no-store'}); if(r.ok){ list=(await r.json()).list||[]; listAt=Date.now(); } }catch(e){} }
  const norm=q=>q.toUpperCase().replace(/[-_/ ]?USDT$/,'').replace(/[^A-Z0-9]/g,'');
  const keyOf=x=>(x.name||x.sym).replace(/[^A-Z0-9]/g,'');   // App 上的名字（NVDA、EDEN），沒有就用代號
  function find(q){ q=norm(q); if(!q) return list.filter(x=>!x.stock).slice(0,8); const hit=(x,f)=>f(keyOf(x))||f(x.sym);
    const a=list.filter(x=>hit(x,k=>k===q)), b=list.filter(x=>!a.includes(x)&&hit(x,k=>k.startsWith(q))), c=list.filter(x=>!a.includes(x)&&!b.includes(x)&&hit(x,k=>k.includes(q))); return [...a,...b,...c].slice(0,8); }
  function showList(){ const q=$('coinQ').value; matches=find(q); sel=0; const box=$('coinList'); box.hidden=false;
    box.innerHTML=!list.length?'<div class="empty">幣種清單載入中…</div>':matches.length? matches.map((x,i)=>`<button type="button" role="option" data-s="${esc(keyOf(x))}" aria-selected="${i===sel}"><span><b>${esc(x.name||x.sym)}</b>${x.stock?'<span class="tagc" style="background:var(--raise);color:var(--muted)">美股／商品</span>':x.scanned?'<span class="tagc">推播名單</span>':''}</span><span class="px">${fp(x.price)}</span><span class="px" style="color:${x.chg>=0?'var(--long)':'var(--short)'}">${x.chg>=0?'+':''}${(+x.chg).toFixed(2)}%</span></button>`).join('') : `<div class="empty">BingX 找不到「${esc(norm(q))}」</div>`; }
  function hl(){ $('coinList').querySelectorAll('button').forEach((b,i)=>b.setAttribute('aria-selected',i===sel)); }
  function open(s){ $('coinList').hidden=true; $('coinQ').value=''; $('coinQ').blur(); sym=norm(s); go('coin/'+sym); }
  $('coinQ').addEventListener('focus',async()=>{ showList(); await loadList(); if(document.activeElement===$('coinQ')) showList(); });
  $('coinQ').addEventListener('input',showList);
  $('coinQ').addEventListener('keydown',e=>{ if(e.key==='ArrowDown'){ sel=Math.min(sel+1,matches.length-1); hl(); e.preventDefault(); } else if(e.key==='ArrowUp'){ sel=Math.max(sel-1,0); hl(); e.preventDefault(); } else if(e.key==='Enter'){ const q=norm($('coinQ').value); const m=matches[sel]; if(m) open(keyOf(m)); else if(q) open(q); } else if(e.key==='Escape'){ $('coinList').hidden=true; $('coinQ').blur(); } });
  $('coinList').addEventListener('mousedown',e=>{ const b=e.target.closest('button[data-s]'); if(!b) return; e.preventDefault(); open(b.dataset.s); });
  $('coinQ').addEventListener('blur',()=>setTimeout(()=>$('coinList').hidden=true,150));
  $('cvBack').onclick=()=>go('room');
  const sg=v=>v>0?'+':'', col=v=>v>0?'var(--long)':v<0?'var(--short)':'var(--muted)';
  const money=v=>v==null?'—':v>=1e9?(v/1e9).toFixed(2)+'B':v>=1e6?(v/1e6).toFixed(1)+'M':v>=1e3?(v/1e3).toFixed(0)+'K':Math.round(v);
  function drawChart(a){
    const c=$('cvChart'); if(!c) return; const W=c.clientWidth*2||1600, H=600; c.width=W; c.height=H; const g=c.getContext('2d'), d=a.chart; if(!d.length) return;
    const css=getComputedStyle(document.documentElement), C=k=>css.getPropertyValue(k).trim()||'#888';
    const lo=Math.min(...d.map(b=>b.l),a.ind.sup||Infinity), hi=Math.max(...d.map(b=>b.h),a.ind.res||-Infinity), pad=(hi-lo)*0.05, Y=v=>20+(hi+pad-v)/((hi-lo)+2*pad)*(H-50), bw=W/d.length;
    g.strokeStyle=C('--line'); g.lineWidth=1; for(let k=0;k<5;k++){ const y=20+k*(H-50)/4; g.beginPath(); g.moveTo(0,y); g.lineTo(W,y); g.stroke(); }
    for(const [lv,txt,cc] of [[a.ind.res,'壓力',C('--short')],[a.ind.sup,'支撐',C('--long')]]){ if(!lv) continue; g.setLineDash([10,8]); g.strokeStyle=cc; g.lineWidth=2; g.beginPath(); g.moveTo(0,Y(lv)); g.lineTo(W,Y(lv)); g.stroke(); g.setLineDash([]); g.fillStyle=cc; g.font='600 22px sans-serif'; g.textAlign='left'; g.fillText(`${txt} ${fp(lv)}`,10,Y(lv)-8); }
    for(const [k,cc] of [['e50','#e5a13a'],['e200','#6f8fd6']]){ g.strokeStyle=cc; g.lineWidth=3; g.beginPath(); d.forEach((b,i)=>{ const x=i*bw+bw/2; i?g.lineTo(x,Y(b[k])):g.moveTo(x,Y(b[k])); }); g.stroke(); }
    d.forEach((b,i)=>{ const up=b.c>=b.o, cc=up?C('--long'):C('--short'), x=i*bw+bw/2; g.strokeStyle=cc; g.lineWidth=2; g.beginPath(); g.moveTo(x,Y(b.h)); g.lineTo(x,Y(b.l)); g.stroke(); g.fillStyle=cc; g.fillRect(x-bw*.32,Math.min(Y(b.o),Y(b.c)),bw*.64,Math.max(2,Math.abs(Y(b.o)-Y(b.c)))); });
    g.font='600 22px sans-serif'; g.textAlign='right'; g.fillStyle='#e5a13a'; g.fillText('EMA50',W-110,H-8); g.fillStyle='#6f8fd6'; g.fillText('EMA200',W-10,H-8);
  }
  function render(a){
    const v=a.verdict, b=a.basic, I=a.ind, vc=v.score>=2?'var(--long)':v.score<=-2?'var(--short)':'var(--accent)';
    const icon=s=>s>0?'<span style="color:var(--long)">▲</span>':s<0?'<span style="color:var(--short)">▼</span>':'<span class="muted">●</span>';
    const kv=(l,val,c)=>`<div><span>${l}</span><b style="color:${c||'var(--fg)'}">${val??'—'}</b></div>`;
    const tr=t=>t>0?'多頭':t<0?'空頭':'盤整';
    const rsiTxt=r=>r>70?'超買':r<30?'超賣':r>=55?'偏強':r<=45?'偏弱':'中性';
    const row=(n,val,txt)=>`<tr><td>${n}</td><td class="v">${val}</td><td>${txt}</td></tr>`;
    const st=a.strategies;
    $('cvT').textContent=`${a.name||a.sym} 分析`; $('cvAt').textContent=`${ago(a.at)}更新・規則打分，不是投資建議`;
    $('cvBody').innerHTML=`
      <div class="cv-head"><h2>${esc(a.name||a.sym)}<span class="muted" style="font-size:15px;font-weight:500">／USDT 永續${a.stock?'・美股／商品代幣':''}</span></h2><span class="p">${fp(a.price)}</span>
        <span style="color:${col(b.chg24)};font-family:var(--f-mono);font-weight:700">${b.chg24==null?'':sg(b.chg24)+(+b.chg24).toFixed(2)+'%（24h）'}</span>
        <span class="chip">${a.stock?'美股／商品：只看分析、不推播':a.scanned?'✓ 在策略掃描名單':'前 60 名以外：只觀察、不推播'}</span></div>
      ${a.stock?`<p class="cv-note">ℹ️ 這是 BingX 的美股／商品／外匯代幣，只提供技術分析，不在策略掃描和推播範圍（策略只用加密貨幣回測過）。美股休市時沒有成交，K 線會有平盤或跳空，指標參考性比較低。</p>`:''}${a.short?`<p class="cv-note">⚠ ${esc(a.short)}</p>`:''}
      <div class="cv-grid">
        <div class="cv-card"><h3>綜合判斷</h3>
          <div class="cv-verdict"><b style="color:${vc}">${v.verdict}</b><span class="mono muted">${sg(v.score)}${v.score} 分（滿分 ±${v.max}）</span></div>
          <div class="cv-gauge"><i style="left:${Math.max(2,Math.min(98,50+v.score/(v.max||1)*50))}%"></i></div>
          <p style="margin:8px 0 0;font-size:13.5px;line-height:1.6">${esc(v.advice)}</p>
          <ul class="cv-f">${v.factors.map(f=>`<li>${icon(f.s)}<span class="g">${esc(f.g)}</span><span>${esc(f.txt)}</span></li>`).join('')}</ul>
        </div>
        <div class="cv-card"><h3>4H K 線（近 20 天）</h3><canvas id="cvChart" height="600" aria-label="${esc(a.sym)} 4H K 線"></canvas></div>
      </div>
      <div class="cv-card"><h3>基本資料</h3><div class="cv-kv">
        ${kv('24h 漲跌',b.chg24==null?null:sg(b.chg24)+(+b.chg24).toFixed(2)+'%',col(b.chg24))}${kv('7 天漲跌',b.chg7==null?null:sg(b.chg7)+b.chg7.toFixed(1)+'%',col(b.chg7))}${kv('24h 成交額',money(b.vol24)+' U')}${kv('成交額排名',b.rank?'#'+b.rank:null)}
        ${kv('資金費率',b.funding==null?null:(b.funding*100).toFixed(4)+'%',b.funding>0.0005?'var(--short)':b.funding<-0.0003?'var(--long)':null)}${kv('4H 波動（ATR）',b.atrPct.toFixed(2)+'%')}${kv('30 天最高',fp(b.high30))}${kv('30 天最低',fp(b.low30))}
        ${kv('上方壓力',fp(I.res),'var(--short)')}${kv('下方支撐',fp(I.sup),'var(--long)')}${kv('離壓力',((I.res/a.price-1)*100).toFixed(2)+'%')}${kv('離支撐',((1-I.sup/a.price)*100).toFixed(2)+'%')}
      </div></div>
      <div class="cv-grid">
        <div class="cv-card"><h3>指標判讀</h3><table class="cv-ind"><tbody>
          ${row('4H 趨勢',tr(I.trend4),`EMA50 ${fp(I.e50)}／EMA200 ${fp(I.e200)}，${I.trend4>0?'多頭排列':I.trend4<0?'空頭排列':'均線糾結，沒有方向'}`)}
          ${row('日線方向',tr(I.trendD),I.trendD>0?'收盤在日線 EMA50 上方':I.trendD<0?'收盤在日線 EMA50 下方':'資料不足')}
          ${row('1H Supertrend',I.stDir>0?'多方':'空方',`線在 ${fp(I.stLine)}，${I.stDir>0?'跌破這條線就翻空':'站上這條線就翻多'}`)}
          ${row('4H MACD',`${sg(I.macd)}${(+I.macd).toPrecision(3)}`,`柱${I.macd>0?'在零軸上':'在零軸下'}，${I.macdUp?'變長中':'縮短中'}${I.crossAgo!=null?`，${I.crossAgo} 根 4H 前交叉`:''}`)}
          ${row('RSI(14)',`4H ${I.rsi4.toFixed(0)}／1H ${I.rsi1.toFixed(0)}`,`4H ${rsiTxt(I.rsi4)}、1H ${rsiTxt(I.rsi1)}（70 以上超買、30 以下超賣）`)}
          ${row('布林位置 %B',(I.pctB*100).toFixed(0)+'%',I.pctB>1?'突破上軌，強勢但容易拉回':I.pctB<0?'跌破下軌，弱勢但容易反彈':I.pctB>0.8?'靠近上軌':I.pctB<0.2?'靠近下軌':'在通道中間')}
          ${row('成交量',I.volR==null?'—':I.volR.toFixed(1)+' 倍',I.volR>1.5?'最近一根 4H 明顯放量':'沒有特別放量（1.5 倍以上才算）')}
        </tbody></table></div>
        <div class="cv-card"><h3>策略狀態</h3><div class="cv-st">
          <div class="${st.trend.sig?'on':''}"><b>📈 趨勢策略</b><br>${esc(st.trend.txt)}${st.trend.miss&&st.trend.miss.length?`<br><span class="muted">還差：${esc(st.trend.miss.join('、'))}</span>`:''}</div>
          <div class="${st.signal.state==='trigger'?'on':''}"><b>⚡ 訊號策略</b><br>${esc(st.signal.txt)}</div>
        </div>
        ${a.positions.length?`<h3 style="margin-top:14px">目前持倉</h3>${a.positions.map(p=>`<div style="font-size:13px;padding:6px 0;border-bottom:1px solid var(--line)">${p.model==='signal'?'⚡ 訊號':'📈 趨勢'}・<b style="color:${p.dir>0?'var(--long)':'var(--short)'}">${p.dir>0?'多':'空'}</b>・進場 ${fp(p.entry)}・止損 ${fp(p.stop)}${p.be?'（已保本）':''}・${p.model==='signal'?'止盈':'TP1'} ${fp(p.tp)}</div>`).join('')}`:''}
        ${a.scanned||a.stock?'':'<p class="cv-note" style="margin-top:12px">這支幣在成交額前 60 名以外。回測顯示冷門幣讓兩個策略都變差（滑價大、容易插針），所以條件成立也不會建單或推播，上面的狀態只供參考。</p>'}
        </div>
      </div>
      <p class="cv-note">⚠️ 以上是用固定規則整理指標，並不構成任何投資建議。分數只代表目前各指標的方向，不代表接下來一定會漲或跌。</p>`;
    requestAnimationFrame(()=>drawChart(a));
  }
  async function load(){
    if(!sym){ $('cvBody').innerHTML='<p class="cv-note">在交易室上方的搜尋框輸入幣種。</p>'; return; }
    $('cvT').textContent=`${sym} 分析`; $('cvBody').innerHTML='<p class="cv-note">分析中…（不在掃描名單的幣要當場抓 K 線，約幾秒）</p>';
    const want=sym;   // 用名字查（NVDA、EDEN）時伺服器回的是 BingX 代號（NCSKNVDA2USD），所以比對的是「還停在同一個查詢」而不是代號
    try{ const r=await fetch('api/coin?sym='+encodeURIComponent(want),{cache:'no-store'}); const j=await r.json(); if(!r.ok) throw new Error(j.error||('HTTP '+r.status)); if(sym===want) render(j); }
    catch(e){ if(sym===want) $('cvBody').innerHTML=`<p class="cv-note">${esc(e.message)}</p>`; }
  }
  addEventListener('resize',()=>{ if(view==='coin'&&document.getElementById('cvChart')) load(); });
  const api={ set:s=>{ sym=norm(s); }, load, open, get sym(){ return sym; } }; window.__coin=api;
  if(location.hash.startsWith('#coin/')) go(location.hash.slice(1),false);   // 直接打開 #coin/SOL 網址
  return api;
})();
})();
