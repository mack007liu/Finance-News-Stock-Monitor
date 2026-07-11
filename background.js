// MV3 service worker：行情轮询 + 阈值通知（不依赖新标签页常开）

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

function toYahooSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase().replace(/\./g, '-');
}

function parseYahooQuote(data) {
  try {
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    if (!meta) return null;
    const priceCandidates = [
      meta.regularMarketPrice,
      meta.postMarketPrice,
      meta.preMarketPrice,
      meta.previousClose,
      meta.chartPreviousClose
    ];
    let price = null;
    for (const p of priceCandidates) {
      if (p && !isNaN(p) && Number(p) > 0) {
        price = Number(p);
        break;
      }
    }
    if (!price) return null;
    const previousClose = Number(meta.chartPreviousClose || meta.previousClose) || null;
    let dayChangePct = null;
    if (previousClose > 0) {
      dayChangePct = ((price - previousClose) / previousClose) * 100;
    } else if (meta.regularMarketChangePercent != null && !isNaN(meta.regularMarketChangePercent)) {
      dayChangePct = Number(meta.regularMarketChangePercent);
    }
    return { price, previousClose: previousClose > 0 ? previousClose : null, dayChangePct };
  } catch (e) {
    return null;
  }
}

function parseYahooPrice(data) {
  const q = parseYahooQuote(data);
  return q ? q.price : null;
}

async function fetchJsonQuiet(url) {
  const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function fetchStooqPrice(symbol) {
  const s = `${toYahooSymbol(symbol).toLowerCase()}.us`;
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(s)}&f=sd2t2ohlcv&h&e=csv`;
  const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!resp.ok) return null;
  const text = await resp.text();
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const close = Number(lines[1].split(',')[6]);
  return close > 0 && !isNaN(close) ? { price: close, previousClose: null, dayChangePct: null } : null;
}

async function fetchQuoteInSw(symbol) {
  const yahooSym = toYahooSymbol(symbol);
  const chartPath = `/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`;
  const urls = [
    `https://query1.finance.yahoo.com${chartPath}`,
    `https://query2.finance.yahoo.com${chartPath}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://query1.finance.yahoo.com${chartPath}`)}`
  ];
  for (const url of urls) {
    try {
      const data = await fetchJsonQuiet(url);
      const quote = parseYahooQuote(data);
      if (quote && quote.price) return quote;
    } catch (e) {
      // try next
    }
  }
  try {
    return await fetchStooqPrice(symbol);
  } catch (e) {
    return null;
  }
}

async function fetchPriceInSw(symbol) {
  const q = await fetchQuoteInSw(symbol);
  return q && q.price ? q.price : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function appendDisciplinePriceAlert(record) {
  const data = await storageGet(['disciplineAlerts'], 'local');
  const list = Array.isArray(data.disciplineAlerts) ? data.disciplineAlerts.slice() : [];
  list.unshift(record);
  await storageSet({ disciplineAlerts: list.slice(0, 200) }, 'local');
}

function buildPriceMonitorAlert(stock, kind, pct, threshold) {
  const sym = String(stock.symbol || '').trim().toUpperCase();
  const abs = Math.abs(Number(pct) || 0);
  const isUp = Number(pct) >= 0;
  const level = abs >= Number(threshold) * 1.5 ? 'critical' : 'warning';
  const isDaily = kind === 'dayUp' || kind === 'dayDn';
  const isCost = kind === 'costUp' || kind === 'costDn';
  let title = '';
  let ruleId = '';
  let message = '';

  if (kind === 'dayUp') {
    ruleId = 'dailyMoveUp';
    title = `${sym} 当日波动触及上涨阈值`;
    message = `${sym} 相对昨收约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。请复盘是否减仓/止盈，勿情绪化加仓。`;
  } else if (kind === 'dayDn') {
    ruleId = 'dailyMoveDown';
    title = `${sym} 当日波动触及下跌阈值`;
    message = `${sym} 相对昨收约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。请复盘是否止损/减仓或按计划持有，勿报复性交易。`;
  } else if (kind === 'costUp') {
    ruleId = 'priceUpperBreach';
    title = `${sym} 相对成本触及上涨阈值`;
    message = `${sym} 相对成本约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。建议复盘是否调整持仓或落账止盈。`;
  } else {
    ruleId = 'priceLowerBreach';
    title = `${sym} 相对成本触及下跌阈值`;
    message = `${sym} 相对成本约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。建议复盘是否调整持仓或落账止损。`;
  }

  return {
    id: `da_${Date.now()}_pm_${Math.random().toString(36).slice(2, 8)}`,
    level,
    title,
    message,
    ruleId,
    priority: level === 'critical' ? 5 : 8,
    symbol: sym,
    tradeId: null,
    timestamp: Date.now(),
    read: false,
    source: 'priceMonitor',
    kind,
    pct: Number(pct),
    threshold: Number(threshold),
    costPrice: Number(stock.costPrice) || null,
    currentPrice: Number(stock.currentPrice) || null,
    previousClose: Number(stock.previousClose) || null,
    dayChangePct: stock.dayChangePct != null ? Number(stock.dayChangePct) : null,
    reviewHint: true,
    aiSuggest: true,
    isDaily,
    isCost,
    direction: isUp ? 'up' : 'down'
  };
}

async function emitPriceThresholdEvent(alert) {
  await appendDisciplinePriceAlert(alert);
  const toast = `${alert.title}：请打开「告警」复盘是否调仓；可点 AI 建议。`;
  notifySafe(toast);
  try {
    chrome.runtime.sendMessage({ type: 'priceThresholdBreach', alert });
  } catch (e) { /* no open page */ }
}

async function refreshMonitoredPricesInBackground() {
  const list = await getMonitoredListForBackground();
  if (!list.length) return;

  let changed = false;
  for (let i = 0; i < list.length; i++) {
    const stock = list[i];
    const sym = String(stock.symbol || '').trim().toUpperCase();
    const quote = await fetchQuoteInSw(sym);
    if (!quote || !(quote.price > 0)) {
      await sleep(200);
      continue;
    }
    if (stock.currentPrice !== quote.price) {
      stock.currentPrice = quote.price;
      changed = true;
    }
    if (quote.previousClose > 0 && stock.previousClose !== quote.previousClose) {
      stock.previousClose = quote.previousClose;
      changed = true;
    }
    if (quote.dayChangePct != null && stock.dayChangePct !== quote.dayChangePct) {
      stock.dayChangePct = quote.dayChangePct;
      changed = true;
    }
    stock.lastPriceUpdate = Date.now();
    if (i < list.length - 1) await sleep(350);
  }
  if (changed) {
    await storageSet({ monitoredStocks: list }, 'sync');
    try {
      chrome.runtime.sendMessage({ type: 'updateRealTimePrices' });
    } catch (e) { /* no open page */ }
  }
  // 价格刷新后立刻做阈值检查（不必等 5 分钟闹钟）
  try {
    await checkThresholdsInBackground();
  } catch (e) { /* ignore */ }
}

async function checkThresholdsInBackground() {
  const list = await getMonitoredListForBackground();
  const alertState = (await storageGet(['bgAlertSent'], 'local')).bgAlertSent || {};
  const COOLDOWN = 6 * 60 * 60 * 1000;

  for (const stock of list) {
    const sym = String(stock.symbol || '').trim().toUpperCase();
    const cost = Number(stock.costPrice);
    const price = Number(stock.currentPrice);
    const upper = Number(stock.upperThreshold);
    const lower = Number(stock.lowerThreshold);
    if (!(price > 0) || !(upper > 0) || !(lower > 0)) continue;

    // 1) 当日波动（相对昨收）— 优先
    let dayPct = stock.dayChangePct != null ? Number(stock.dayChangePct) : null;
    if ((dayPct == null || isNaN(dayPct)) && Number(stock.previousClose) > 0) {
      dayPct = ((price - Number(stock.previousClose)) / Number(stock.previousClose)) * 100;
    }
    if (dayPct != null && !isNaN(dayPct)) {
      if (dayPct >= upper) {
        const key = `${sym}|dayUp|${upper}`;
        if (!alertState[key] || Date.now() - alertState[key] > COOLDOWN) {
          await emitPriceThresholdEvent(buildPriceMonitorAlert(stock, 'dayUp', dayPct, upper));
          alertState[key] = Date.now();
        }
      } else if (dayPct <= -lower) {
        const key = `${sym}|dayDn|${lower}`;
        if (!alertState[key] || Date.now() - alertState[key] > COOLDOWN) {
          await emitPriceThresholdEvent(buildPriceMonitorAlert(stock, 'dayDn', dayPct, lower));
          alertState[key] = Date.now();
        }
      }
    }

    // 2) 相对成本盈亏
    if (cost > 0) {
      const pnl = ((price - cost) / cost) * 100;
      if (pnl >= upper) {
        const key = `${sym}|costUp|${upper}`;
        if (!alertState[key] || Date.now() - alertState[key] > COOLDOWN) {
          await emitPriceThresholdEvent(buildPriceMonitorAlert(stock, 'costUp', pnl, upper));
          alertState[key] = Date.now();
        }
      } else if (pnl <= -lower) {
        const key = `${sym}|costDn|${lower}`;
        if (!alertState[key] || Date.now() - alertState[key] > COOLDOWN) {
          await emitPriceThresholdEvent(buildPriceMonitorAlert(stock, 'costDn', pnl, lower));
          alertState[key] = Date.now();
        }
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
  if (request && request.type === 'fetchStockPrice' && request.symbol) {
    fetchPriceInSw(request.symbol).then((price) => sendResponse({ ok: price != null, price }));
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
