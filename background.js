// MV3 service worker：行情轮询 + 阈值通知（不依赖新标签页常开）

const YAHOO_URLS = [
  (sym) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}`,
  (sym) => `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}`
];

const BG_LICENSE_SECRET = 'dx-discipline-executor-v1-manual-2026';
const BG_FREE_MONITOR_LIMIT = 3;

function ensureAlarms() {
  chrome.alarms.create('realtimeStockUpdate', { periodInMinutes: 1 });
  chrome.alarms.create('stockThresholdCheck', { periodInMinutes: 5 });
  chrome.alarms.create('keepAlive', { periodInMinutes: 4 });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarms();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarms();
});

function storageGet(keys, area) {
  const store = area === 'local' ? chrome.storage.local : chrome.storage.sync;
  return new Promise((resolve) => store.get(keys, resolve));
}

function storageSet(obj, area) {
  const store = area === 'local' ? chrome.storage.local : chrome.storage.sync;
  return new Promise((resolve) => store.set(obj, resolve));
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function isProInBackground() {
  const data = await storageGet(['appLicense'], 'local');
  const rec = data.appLicense;
  if (!rec || rec.plan !== 'pro' || !(Number(rec.expiresAt) > Date.now()) || !rec.sig) {
    return false;
  }
  const material = `${BG_LICENSE_SECRET}|entitlement|${rec.plan}|${Number(rec.expiresAt) || 0}|${Number(rec.activatedAt) || 0}|${rec.codeFingerprint || ''}`;
  const expect = (await sha256Hex(material)).slice(0, 32);
  return expect === String(rec.sig);
}

/** Free：后台只服务前 N 只；超限时落库裁剪，与页面轮询一致 */
async function getMonitoredListForBackground() {
  const data = await storageGet(['monitoredStocks'], 'sync');
  let list = Array.isArray(data.monitoredStocks) ? data.monitoredStocks : [];
  list = list.filter((s) => /^[A-Z0-9.^]{1,12}$/.test(String(s.symbol || '').trim().toUpperCase()));
  const pro = await isProInBackground();
  if (!pro && list.length > BG_FREE_MONITOR_LIMIT) {
    list = list.slice(0, BG_FREE_MONITOR_LIMIT);
    await storageSet({ monitoredStocks: list }, 'sync');
  }
  return list;
}

function parseYahooPrice(data) {
  try {
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    const price = meta && meta.regularMarketPrice;
    if (price && !isNaN(price) && price > 0) return Number(price);
  } catch (e) { /* ignore */ }
  return null;
}

async function fetchPriceInSw(symbol) {
  for (const build of YAHOO_URLS) {
    try {
      const resp = await fetch(build(symbol), { credentials: 'omit' });
      if (!resp.ok) continue;
      const data = await resp.json();
      const price = parseYahooPrice(data);
      if (price) return price;
    } catch (e) {
      // try next
    }
  }
  return null;
}

async function refreshMonitoredPricesInBackground() {
  const list = await getMonitoredListForBackground();
  if (!list.length) return;

  let changed = false;
  for (const stock of list) {
    const sym = String(stock.symbol || '').trim().toUpperCase();
    const price = await fetchPriceInSw(sym);
    if (price == null) continue;
    if (stock.currentPrice !== price) {
      stock.currentPrice = price;
      stock.lastPriceUpdate = Date.now();
      changed = true;
    }
  }
  if (changed) {
    await storageSet({ monitoredStocks: list }, 'sync');
    try {
      chrome.runtime.sendMessage({ type: 'updateRealTimePrices' });
    } catch (e) { /* no open page */ }
  }
}

async function checkThresholdsInBackground() {
  const list = await getMonitoredListForBackground();
  const alertState = (await storageGet(['bgAlertSent'], 'local')).bgAlertSent || {};

  for (const stock of list) {
    const cost = Number(stock.costPrice);
    const price = Number(stock.currentPrice);
    if (!(cost > 0) || !(price > 0)) continue;
    const pnl = ((price - cost) / cost) * 100;
    const keyUp = `${stock.symbol}|up|${stock.upperThreshold}`;
    const keyDn = `${stock.symbol}|dn|${stock.lowerThreshold}`;
    if (pnl >= Number(stock.upperThreshold)) {
      if (!alertState[keyUp] || Date.now() - alertState[keyUp] > 6 * 60 * 60 * 1000) {
        notifySafe(`${stock.symbol} 上涨 ${pnl.toFixed(1)}%（阈值 ${stock.upperThreshold}%）`);
        alertState[keyUp] = Date.now();
      }
    } else if (pnl <= -Number(stock.lowerThreshold)) {
      if (!alertState[keyDn] || Date.now() - alertState[keyDn] > 6 * 60 * 60 * 1000) {
        notifySafe(`${stock.symbol} 下跌 ${Math.abs(pnl).toFixed(1)}%（阈值 ${stock.lowerThreshold}%）`);
        alertState[keyDn] = Date.now();
      }
    }
  }
  await storageSet({ bgAlertSent: alertState }, 'local');
}

function notifySafe(message) {
  const text = String(message || '').slice(0, 180).replace(/[<>]/g, '');
  if (!text) return;
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icon128.png',
    title: '价格监控',
    message: text
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'forbidden' });
    return false;
  }
  if (request && request.type === 'stockAlert') {
    notifySafe(request.message);
    sendResponse({ ok: true });
    return false;
  }
  if (request && request.type === 'refreshPricesNow') {
    refreshMonitoredPricesInBackground().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'keepAlive') {
    chrome.runtime.getPlatformInfo(() => {});
    return;
  }
  if (alarm.name === 'realtimeStockUpdate') {
    refreshMonitoredPricesInBackground();
    return;
  }
  if (alarm.name === 'stockThresholdCheck') {
    checkThresholdsInBackground();
  }
});

ensureAlarms();
