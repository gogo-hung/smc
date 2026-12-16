// 讀取 .env（不需要額外套件）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if (/^["']/.test(v)) v = v.replace(/^(["'])(.*)\1.*$/, '$2');   // 有引號：取引號內
    else v = v.replace(/(^|\s+)#.*$/, '').trim();                      // 沒引號：去掉行尾註解
    process.env[m[1]] = v;
  }
}

const list = v => (v || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
const num = (v, d) => (v === undefined || v === '' || isNaN(+v) ? d : +v);

module.exports = {
  ROOT,
  DATA_DIR: path.join(ROOT, 'data'),
  PORT: num(process.env.PORT, 8787),
  BINGX_BASE: process.env.BINGX_BASE || 'https://open-api.bingx.com',

  // 掃描範圍：24h 成交額前 N 名 + 自選清單，排除清單裡的幣
  TOP_N: num(process.env.TOP_N, 60),
  PUSH_N: num(process.env.PUSH_N, 100),   // 推播／建單只到成交額前 100 名（61～100 名標 🧊 冷門、不算成績）
  WATCHLIST: list(process.env.WATCHLIST),        // 例：BTC,ETH,SOL
  EXCLUDE: list(process.env.EXCLUDE),            // 例：USDC,FDUSD
  INCLUDE_TRADFI: /^(1|true|yes)$/i.test(process.env.INCLUDE_TRADFI || ''), // 是否掃 BingX 的美股、指數、商品（NC 開頭）
  MIN_QUOTE_VOLUME: num(process.env.MIN_QUOTE_VOLUME, 5_000_000), // 24h 成交額下限（USDT）
  // 其他幣（成交額前 N 名以外）也掃，但只顯示、不建單不推播（回測：冷門幣讓兩個策略都變差）。SCAN_ALL=off 關掉
  SCAN_ALL: !/^(0|false|no|off)$/i.test(process.env.SCAN_ALL || ''),
  ALL_CONCURRENCY: num(process.env.ALL_CONCURRENCY, 2),

  LTF_INTERVAL: '1h',                            // 找 OB、吞沒、EMA50 的時框
  LTF_LIMIT: num(process.env.LTF_LIMIT, 300),    // 1H 根數（約 12 天）
  M15_LIMIT: num(process.env.M15_LIMIT, 300),    // 15M 根數（MTF 模型用，約 3 天）
  HTF_LIMIT: num(process.env.HTF_LIMIT, 500),    // 4H 根數（約 83 天，也拿來合成日線）
  CONCURRENCY: num(process.env.CONCURRENCY, 4),
  REQUEST_GAP_MS: num(process.env.REQUEST_GAP_MS, 120),
  SCAN_DELAY_SEC: num(process.env.SCAN_DELAY_SEC, 15), // 15M 收盤後等幾秒再抓
  ALERT_MAX_AGE_BARS: num(process.env.ALERT_MAX_AGE_BARS, 2), // 吞沒 K 在最近幾根 1H 內才推播（0 = 不限）

  // 財經日曆提醒
  CAL_ENABLED: !/^(0|false|no)$/i.test(process.env.CAL_ENABLED || ''),
  CAL_COUNTRIES: list(process.env.CAL_COUNTRIES || 'USD'),          // 要提醒的國家，例：USD,CNY
  CAL_MIN_IMPACT: process.env.CAL_MIN_IMPACT || 'High',               // High / Medium / Low
  CAL_ALERT_LEADS: (process.env.CAL_ALERT_LEADS || '30,5').split(',').map(Number).filter(n => n > 0), // 公布前幾分鐘提醒
  EARNINGS_TICKERS: list(process.env.EARNINGS_TICKERS || 'NVDA,TSLA,AAPL,MSFT,AMZN,META,GOOGL,COIN,MSTR'), // 財報會推播的美股（日曆另外顯示 BingX 全部美股）
  HISTORY_PAGE: num(process.env.HISTORY_PAGE, 500),                  // 回測抓歷史時每段幾根（保守一點，避免撞到單次上限）
  EXTRA_MAX: num(process.env.EXTRA_MAX, 20),                         // 搜尋加入的幣最多幾個

  DISCORD_WEBHOOK_URL: process.env.DISCORD_WEBHOOK_URL || '',  // Discord 頻道的 Webhook 網址
  DISCORD_WEBHOOK_SIGNAL: process.env.DISCORD_WEBHOOK_SIGNAL || '',  // 選填：訊號策略（⚡）另外推到這個頻道；沒設就跟其他推播同一個頻道
  TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID || '',
  PUBLIC_URL: process.env.PUBLIC_URL || '',      // 有填的話，推播會附上看板連結
};
