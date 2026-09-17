// 纪律执行器 — 新标签页：价格监控（纪律模块见 discipline.js；市场切换见 DisciplineMarket）

const STOCK_SYMBOL_RE = /^[A-Z0-9.^]{1,12}$/;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAppMarketApi() {
  return window.DisciplineMarket || null;
}

function getActiveAppMarket() {
  const m = getAppMarketApi();
  return m ? m.getActiveMarketSync() : 'us';
}

function getActiveAppPack() {
  const m = getAppMarketApi();
  return m ? m.getPack(getActiveAppMarket()) : {
    id: 'us',
    label: '美股',
    currency: '$',
    title: '美股纪律执行器',
    subtitle: '先计划 → 预检门禁 → 再落账。',
    monitorPlaceholder: '代码，如 AAPL / VOO',
    costPlaceholder: '成本价 ($)',
    coreHint: '长期/定投核心仓（下跌达阈值 → 定投提醒）',
    statusOpen: '美东盘中 · 价格刷新中',
    statusClosed: '美东休市 · 价格低频刷新',
    features: { stooqFallback: true }
  };
}

/** 兼容旧调用名 */
function getActiveAppMarketPack() {
  return getActiveAppPack();
}

/** 任意市场合法代码（报价用，不受当前页签限制） */
function isFetchableStockSymbol(symbol) {
  const m = getAppMarketApi();
  if (m && m.isValidSymbol) return m.isValidSymbol(symbol);
  return STOCK_SYMBOL_RE.test(String(symbol || ''));
}

function normalizeStockSymbol(raw) {
  const m = getAppMarketApi();
  if (m && m.normalizeSymbol) return m.normalizeSymbol(raw);
  return String(raw || '').trim().toUpperCase();
}

/** 当前市场下是否可添加该代码（严格分市场） */
function isValidStockSymbol(symbol) {
  const m = getAppMarketApi();
  if (m && m.isValidSymbolForMarket) {
    return m.isValidSymbolForMarket(symbol, getActiveAppMarket());
  }
  return STOCK_SYMBOL_RE.test(String(symbol || ''));
}

function resolveMonitorMarket(stockOrSymbol) {
  const m = getAppMarketApi();
  if (m && m.resolveRecordMarket) return m.resolveRecordMarket(stockOrSymbol);
  return 'us';
}

function monitorMatchesActiveMarket(stock) {
  const m = getAppMarketApi();
  if (m && m.matchesMarket) return m.matchesMarket(stock, getActiveAppMarket());
  return true;
}

function currencyForSymbol(symbol) {
  const m = getAppMarketApi();
  if (m && m.currencySymbol) return m.currencySymbol(symbol);
  return getActiveAppPack().currency || '$';
}

function safeCostPrice(cost) {
  const n = Number(cost);
  return n > 0 ? n : null;
}

function roundAppPrice(n) {
  const m = getAppMarketApi();
  if (m && m.roundPrice) return m.roundPrice(n);
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * 1000) / 1000;
}

function formatAppPrice(n) {
  const m = getAppMarketApi();
  if (m && m.formatPrice) return m.formatPrice(n);
  const v = roundAppPrice(n);
  if (v == null) return '';
  return v.toFixed(3);
}

function calcPnlPct(currentPrice, costPrice) {
  const cost = safeCostPrice(costPrice);
  if (!cost || !(currentPrice > 0)) return null;
  return ((currentPrice - cost) / cost) * 100;
}

let _disciplineContextCache = null;
let _disciplineContextCacheAt = 0;

async function loadDisciplineContextForMonitor() {
  const now = Date.now();
  if (_disciplineContextCache && now - _disciplineContextCacheAt < 5000) {
    return _disciplineContextCache;
  }
  const data = await new Promise((resolve) => {
    chrome.storage.local.get(
      ['disciplinePlans', 'disciplineRules', 'disciplinePositions'],
      resolve
    );
  });
  _disciplineContextCache = {
    plans: data.disciplinePlans || [],
    rules: data.disciplineRules || {},
    positions: data.disciplinePositions || {}
  };
  _disciplineContextCacheAt = now;
  return _disciplineContextCache;
}

const MONITOR_DEFAULT_UPPER_PCT = 5;
const MONITOR_DEFAULT_LOWER_ACTIVE_PCT = 5;
/** 长期/定投核心仓：下跌/定投提醒默认更敏感（日跌约 3%） */
const MONITOR_DEFAULT_LOWER_CORE_PCT = 3;

function defaultMonitorLowerPct(holdMode) {
  return normalizeHoldMode(holdMode) === 'core'
    ? MONITOR_DEFAULT_LOWER_CORE_PCT
    : MONITOR_DEFAULT_LOWER_ACTIVE_PCT;
}

function resolveMonitorHoldMode(stock) {
  if (stock.holdMode === 'core' || stock.holdMode === 'active') {
    return normalizeHoldMode(stock.holdMode);
  }
  return isLikelyCoreEtf(stock.symbol) ? 'core' : 'active';
}

function pickMonitorForkTrigger(stock, currentPrice, context) {
  if (!(currentPrice > 0)) return null;
  const holdMode = resolveMonitorHoldMode(stock);
  const upper = Number(stock.upperThreshold) || MONITOR_DEFAULT_UPPER_PCT;
  const lower = Number(stock.lowerThreshold) > 0
    ? Number(stock.lowerThreshold)
    : defaultMonitorLowerPct(holdMode);

  let dayPct = stock.dayChangePct != null ? Number(stock.dayChangePct) : null;
  if ((dayPct == null || isNaN(dayPct)) && Number(stock.previousClose) > 0) {
    dayPct = ((currentPrice - Number(stock.previousClose)) / Number(stock.previousClose)) * 100;
  }
  if (dayPct != null && !isNaN(dayPct)) {
    if (dayPct >= upper) return { kind: 'dayUp', pct: dayPct, threshold: upper };
    if (dayPct <= -lower) {
      if (holdMode === 'core') {
        return { kind: 'dcaRemind', pct: dayPct, threshold: lower };
      }
      return { kind: 'dayDn', pct: dayPct, threshold: lower };
    }
  }

  if (holdMode === 'core') {
    const pnlCore = calcPnlPct(currentPrice, stock.costPrice);
    if (pnlCore != null && pnlCore <= -lower) {
      return { kind: 'dcaRemind', pct: pnlCore, threshold: lower };
    }
    return null;
  }

  const pnl = calcPnlPct(currentPrice, stock.costPrice);
  if (pnl == null) return null;
  if (pnl >= upper) return { kind: 'costUp', pct: pnl, threshold: upper };
  if (pnl <= -lower) return { kind: 'costDn', pct: pnl, threshold: lower };

  const engine = window.DisciplineEngine;
  if (engine && typeof engine.getMergedRules === 'function') {
    const rules = engine.getMergedRules((context && context.rules) || {});
    const stop = Number(rules.stopLossPct);
    const tp = Number(rules.takeProfitPct);
    if (Number.isFinite(stop) && pnl <= stop) {
      return { kind: 'costDn', pct: pnl, threshold: Math.abs(stop) };
    }
    if (Number.isFinite(tp) && pnl >= tp) {
      return { kind: 'costUp', pct: pnl, threshold: tp };
    }
  }
  return null;
}

function analyzeMonitorFork(stock, currentPrice, context) {
  const engine = window.DisciplineEngine;
  if (!engine || typeof engine.analyzePriceDecisionFork !== 'function') return null;
  const trigger = pickMonitorForkTrigger(stock, currentPrice, context);
  if (!trigger) return null;

  if (trigger.kind === 'dcaRemind') {
    return {
      label: '定投提醒',
      recommendation: 'dipBuy',
      preferredDirection: 'buy',
      preferredMotive: 'dip',
      reasons: [
        `现价相对参考约 ${Number(trigger.pct).toFixed(1)}%（阈值 ${trigger.threshold}%）`,
        '长期/定投核心仓：按计划定额，勿情绪加倍',
        '非自动下单，需预检后落账'
      ]
    };
  }

  const sym = normalizeStockSymbol(stock.symbol);
  const pos = context && context.positions ? context.positions[sym] : null;
  const avgCost = (pos && pos.avgCost != null)
    ? Number(pos.avgCost)
    : safeCostPrice(stock.costPrice);

  return engine.analyzePriceDecisionFork({
    symbol: sym,
    kind: trigger.kind,
    pct: trigger.pct,
    currentPrice,
    avgCost,
    costPrice: stock.costPrice,
    plans: (context && context.plans) || [],
    rules: (context && context.rules) || {}
  });
}

function renderMonitorForkHtml(sym, fork) {
  if (!fork || !fork.label) return '';
  const symEsc = escapeHtml(sym);
  const reasons = (fork.reasons || [])
    .slice(0, 2)
    .map((r) => `<li>${escapeHtml(r)}</li>`)
    .join('');
  let cta = '';
  if (fork.preferredDirection === 'sell') {
    cta = `<button type="button" class="monitor-fork-btn primary" data-monitor-action="fork-sell" data-symbol="${symEsc}" data-motive="${escapeHtml(fork.preferredMotive || 'stopLoss')}">减仓/止损落账</button>`;
  } else if (fork.preferredDirection === 'buy') {
    const buyLabel = fork.label && String(fork.label).indexOf('定投') >= 0
      ? '定投/逢低落账'
      : '计划内逢低';
    cta = `<button type="button" class="monitor-fork-btn primary" data-monitor-action="fork-buy" data-symbol="${symEsc}" data-motive="${escapeHtml(fork.preferredMotive || 'dip')}">${buyLabel}</button>`;
  }
  return `<div class="monitor-fork-analysis">
    <strong>${escapeHtml(fork.label)}</strong>
    ${reasons ? `<ul>${reasons}</ul>` : ''}
    <div class="monitor-fork-actions">
      ${cta}
      <button type="button" class="monitor-fork-btn" data-monitor-action="plan" data-symbol="${symEsc}">看计划</button>
      <button type="button" class="monitor-fork-btn" data-monitor-action="alerts" data-symbol="${symEsc}">告警</button>
    </div>
  </div>`;
}

async function paintMonitorForkHint(sym, stock, currentPrice) {
  const el = document.getElementById(`monitor-fork-${sym}`);
  if (!el) return;
  if (!(currentPrice > 0)) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const context = await loadDisciplineContextForMonitor();
  const fork = analyzeMonitorFork(stock, currentPrice, context);
  if (!fork) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.innerHTML = renderMonitorForkHtml(sym, fork);
}

function handleMonitorForkAction(action, symbol, motive) {
  const sym = normalizeStockSymbol(symbol);
  if (!isValidStockSymbol(sym)) return;
  if (action === 'alerts' && typeof window.switchDisciplineTab === 'function') {
    window.switchDisciplineTab('alerts');
    return;
  }
  if (typeof window.handlePriceMonitorAlertAction === 'function') {
    window.handlePriceMonitorAlertAction(action, sym, null, { motive: motive || '' });
  }
}

function isLikelyCoreEtf(symbol) {
  const m = getAppMarketApi();
  if (m && m.isLikelyCoreEtf) return m.isLikelyCoreEtf(symbol, getActiveAppMarket());
  return false;
}

function normalizeHoldMode(mode) {
  return mode === 'core' ? 'core' : 'active';
}

function isMarketOpen() {
  const market = getActiveAppMarket();
  const DT = window.DisciplineTime;
  if (DT && typeof DT.getTimeApiForMarket === 'function') {
    const api = DT.getTimeApiForMarket(market);
    if (api && api.detectMarketSession) {
      return api.detectMarketSession(Date.now()) === 'regular';
    }
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const map = {};
    parts.forEach((p) => {
      if (p.type !== 'literal') map[p.type] = p.value;
    });
    if (map.weekday === 'Sat' || map.weekday === 'Sun') return false;
    let hour = parseInt(map.hour, 10);
    if (hour === 24) hour = 0;
    const mins = hour * 60 + parseInt(map.minute, 10);
    return mins >= 9 * 60 + 30 && mins < 16 * 60;
  } catch (e) {
    return false;
  }
}

function updateMarketStatus() {
  const pack = getActiveAppMarketPack();
  const open = isMarketOpen();
  const statusColor = open ? '#27ae60' : '#e74c3c';
  const statusText = open
    ? (pack.statusOpen || '盘中 · 价格刷新中')
    : (pack.statusClosed || '休市 · 价格低频刷新');

  let statusElement = document.getElementById('market-status');
  if (!statusElement) {
    statusElement = document.createElement('div');
    statusElement.id = 'market-status';
    statusElement.style.cssText = `
      position: fixed;
      top: 10px;
      right: 10px;
      padding: 8px 12px;
      background-color: ${statusColor};
      color: white;
      border-radius: 5px;
      font-size: 12px;
      font-weight: 600;
      z-index: 1000;
      box-shadow: 0 2px 5px rgba(0,0,0,0.2);
    `;
    document.body.appendChild(statusElement);
  }

  statusElement.style.backgroundColor = statusColor;
  statusElement.textContent = statusText;
}

/**
 * 顶栏文案 + 监控占位符随市场切换
 */
function applyAppMarketChrome() {
  const pack = getActiveAppMarketPack();
  const market = getActiveAppMarket();
  const title = document.getElementById('app-title');
  if (title) title.textContent = pack.title || '纪律执行器';
  const subtitle = document.getElementById('app-subtitle');
  if (subtitle) subtitle.textContent = pack.subtitle || subtitle.textContent;
  document.title = pack.title || '纪律执行器';
  const content = document.getElementById('content');
  if (content) content.setAttribute('data-active-market', market);
  document.querySelectorAll('.market-switch-btn').forEach((btn) => {
    const on = btn.getAttribute('data-market') === market;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const symInput = document.getElementById('stock-symbol');
  if (symInput) symInput.placeholder = pack.monitorPlaceholder || symInput.placeholder;
  const costInput = document.getElementById('cost-price');
  if (costInput) costInput.placeholder = pack.costPlaceholder || costInput.placeholder;
  const coreHint = document.getElementById('monitor-core-hint-text');
  if (coreHint) coreHint.textContent = pack.coreHint || coreHint.textContent;
  updateMarketStatus();
}

async function switchAppMarket(market) {
  const api = getAppMarketApi();
  if (!api) return;
  const next = api.normalizeMarketId(market);
  if (next === getActiveAppMarket()) {
    applyAppMarketChrome();
    return;
  }
  await api.setActiveMarket(next);
  applyAppMarketChrome();
  if (typeof window.remountDisciplineForMarket === 'function') {
    await window.remountDisciplineForMarket();
  }
  updateMonitoredStocksList();
  if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
}

function parseYahooPrice(data) {
  try {
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    if (!meta) return null;
    const candidates = [
      meta.regularMarketPrice,
      meta.postMarketPrice,
      meta.preMarketPrice,
      meta.previousClose,
      meta.chartPreviousClose
    ];
    for (const p of candidates) {
      if (p && !isNaN(p) && Number(p) > 0) return Number(p);
    }
  } catch (e) { /* ignore */ }
  return null;
}

/** Yahoo 用 BRK-B；沪深 ETF 用 510300.SS / 159915.SZ */
function toYahooSymbol(symbol) {
  const m = getAppMarketApi();
  if (m && m.toYahooQuoteSymbol) return m.toYahooQuoteSymbol(symbol);
  return String(symbol || '').trim().toUpperCase().replace(/\./g, '-');
}

function toStooqSymbol(symbol) {
  const yahoo = toYahooSymbol(symbol).toLowerCase().replace(/\.ss$|\.sz$/i, '');
  return `${yahoo}.us`;
}

function shouldUseStooqFallback(symbol) {
  const m = getAppMarketApi();
  if (!m) return true;
  const pack = m.getPack(m.detectMarket(symbol));
  return !!(pack && pack.features && pack.features.stooqFallback);
}

async function fetchJsonQuiet(url) {
  const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!response.ok) {
    const err = new Error(`HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function fetchStooqPrice(symbol) {
  const s = toStooqSymbol(symbol);
  const url = `https://stooq.com/q/l/?s=${encodeURIComponent(s)}&f=sd2t2ohlcv&h&e=csv`;
  const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
  if (!response.ok) return null;
  const text = await response.text();
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return null;
  const cols = lines[1].split(',');
  // Symbol,Date,Time,Open,High,Low,Close,Volume
  const close = Number(cols[6]);
  if (close > 0 && !isNaN(close)) return close;
  return null;
}

/**
 * 返回「当前市场」监控列表。Free 配额按市场计；prune 时只裁当前市场，保留另一市场数据。
 */
async function getEffectiveMonitoredStocks(options) {
  const prune = !!(options && options.prune);
  const api = getAppMarketApi();
  const data = await new Promise((resolve) => {
    chrome.storage.sync.get('monitoredStocks', resolve);
  });
  let full = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];
  let taggedDirty = false;
  full = full.map((s) => {
    const sym = normalizeStockSymbol(s.symbol);
    const row = Object.assign({}, s, { symbol: sym });
    if (!row.market && api) {
      row.market = api.detectMarket(sym);
      taggedDirty = true;
    }
    return row;
  }).filter((s) => isFetchableStockSymbol(s.symbol));

  const inMarket = full.filter((s) => monitorMatchesActiveMarket(s));
  const other = full.filter((s) => !monitorMatchesActiveMarket(s));

  let isPro = false;
  let limit = typeof LICENSE_FREE_MONITOR_LIMIT === 'number' ? LICENSE_FREE_MONITOR_LIMIT : 3;
  if (typeof getLicenseStatus === 'function') {
    try {
      const status = await getLicenseStatus();
      isPro = !!status.isPro;
      if (!isPro) {
        const n = Number(status.monitorLimit);
        if (Number.isFinite(n) && n > 0) limit = n;
      }
    } catch (e) { /* ignore */ }
  }

  if (isPro || inMarket.length <= limit) {
    if (prune && taggedDirty) {
      await new Promise((resolve) => {
        chrome.storage.sync.set({ monitoredStocks: full }, resolve);
      });
    }
    return { list: inMarket, truncated: false, isPro, limit };
  }

  const cappedMarket = inMarket.slice(0, limit);
  if (prune) {
    await new Promise((resolve) => {
      chrome.storage.sync.set({ monitoredStocks: other.concat(cappedMarket) }, resolve);
    });
  }
  return { list: cappedMarket, truncated: true, isPro, limit };
}

async function fetchCnMainlandQuote(symbol) {
  const m = getAppMarketApi();
  if (!m || m.detectMarket(symbol) !== 'cn') return null;

  // 1) 腾讯（文本，稳定）
  try {
    const code = m.toTencentQuoteCode && m.toTencentQuoteCode(symbol);
    if (code) {
      const url = `https://qt.gtimg.cn/q=${encodeURIComponent(code)}`;
      const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
      if (resp.ok) {
        const text = await resp.text();
        const q = m.parseTencentQuoteText(text);
        if (q && q.price > 0) return q.price;
      }
    }
  } catch (e) { /* try eastmoney */ }

  // 2) 东财 push2
  try {
    const secid = m.toEastmoneySecId && m.toEastmoneySecId(symbol);
    if (secid) {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f60,f170,f57,f58`;
      const data = await fetchJsonQuiet(url);
      const q = m.parseEastmoneyPushQuote(data);
      if (q && q.price > 0) return q.price;
    }
  } catch (e) { /* ignore */ }

  return null;
}

/** 获取现价；失败返回 null（不再使用 mock） */
async function fetchStockPrice(symbol) {
  const sym = normalizeStockSymbol(symbol);
  if (!isFetchableStockSymbol(sym)) return null;

  const m = getAppMarketApi();
  const isCn = m && m.detectMarket(sym) === 'cn';

  // 沪深：优先腾讯 / 东财（大陆更稳），再 Yahoo
  if (isCn) {
    try {
      const cn = await fetchCnMainlandQuote(sym);
      if (cn) return cn;
    } catch (e) { /* fall through to Yahoo */ }
  }

  const yahooSym = toYahooSymbol(sym);
  const chartPath = `/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`;

  const urls = [
    `https://query1.finance.yahoo.com${chartPath}`,
    `https://query2.finance.yahoo.com${chartPath}`,
    // Yahoo 常对扩展直连返回 403；经公开代理回退（仅行情 JSON）
    `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://query1.finance.yahoo.com${chartPath}`)}`
  ];

  for (const url of urls) {
    try {
      const data = await fetchJsonQuiet(url);
      const price = parseYahooPrice(data);
      if (price) return price;
    } catch (e) {
      // try next
    }
  }

  if (!isCn) {
    try {
      const cn = await fetchCnMainlandQuote(sym);
      if (cn) return cn;
    } catch (e) { /* ignore */ }
  }

  if (shouldUseStooqFallback(sym)) {
    try {
      const stooq = await fetchStooqPrice(sym);
      if (stooq) return stooq;
    } catch (e) { /* ignore */ }
  }

  return null;
}

const LAST_GOOD_PRICE_KEY = 'monitoredLastGoodPrices';
let _priceUpdateRunning = false;
let _priceUpdateGen = 0;
/** @type {Record<string, { price: number, at: number }>} */
let _lastGoodPrices = {};

async function loadLastGoodPrices() {
  try {
    const data = await new Promise((resolve) => {
      chrome.storage.local.get([LAST_GOOD_PRICE_KEY], resolve);
    });
    _lastGoodPrices = data[LAST_GOOD_PRICE_KEY] || {};
  } catch (e) {
    _lastGoodPrices = {};
  }
}

async function rememberGoodPrice(symbol, price) {
  if (!(price > 0)) return;
  const sym = normalizeStockSymbol(symbol);
  _lastGoodPrices[sym] = { price: Number(price), at: Date.now() };
  try {
    await new Promise((resolve) => {
      chrome.storage.local.set({ [LAST_GOOD_PRICE_KEY]: _lastGoodPrices }, resolve);
    });
  } catch (e) { /* ignore */ }
}

function getCachedPrice(stock) {
  const sym = normalizeStockSymbol(stock.symbol);
  const fromRow = Number(stock.currentPrice);
  if (fromRow > 0) {
    return {
      price: fromRow,
      at: Number(stock.lastPriceUpdate) || 0,
      source: 'storage'
    };
  }
  const mem = _lastGoodPrices[sym];
  if (mem && mem.price > 0) {
    return { price: Number(mem.price), at: Number(mem.at) || 0, source: 'cache' };
  }
  return null;
}

function formatPriceUpdatedAt(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString();
  } catch (e) {
    return '';
  }
}

function paintStockPriceRow(sym, stock, currentPrice, meta) {
  const priceElement = document.getElementById(`current-price-${sym}`);
  const profitLossElement = document.getElementById(`profit-loss-${sym}`);
  const stockItem = document.getElementById(`stock-${sym}`);
  if (!(currentPrice > 0)) {
    if (priceElement) {
      priceElement.innerHTML =
        '<span style="color: #e74c3c;">行情暂不可用</span>' +
        '<small style="display:block;color:#7f8c8d;font-size:0.8em;">暂无可用缓存，稍后点「刷新价格」</small>';
    }
    if (profitLossElement) {
      profitLossElement.textContent = '盈亏: —';
      profitLossElement.style.color = '#7f8c8d';
    }
    return;
  }

  const stale = !!(meta && meta.stale);
  const pnl = calcPnlPct(currentPrice, stock.costPrice);
  const profitLossColor = pnl == null ? '#7f8c8d' : pnl >= 0 ? '#27ae60' : '#e74c3c';
  const profitLossSymbol = pnl == null ? '' : pnl >= 0 ? '↗' : '↘';
  const profitLossText =
    pnl == null ? 'N/A' : pnl >= 0 ? `+${pnl.toFixed(2)}%` : `${pnl.toFixed(2)}%`;
  const when = formatPriceUpdatedAt(meta && meta.at) || new Date().toLocaleTimeString();
  const note = stale
    ? `缓存价 · ${when}（实时源波动，保留上次有效价）`
    : `更新: ${when}`;

  const cur = currencyForSymbol(sym);
  if (priceElement) {
    priceElement.innerHTML = `
      现价: ${cur}${formatAppPrice(currentPrice)}
      <span style="color: ${profitLossColor}; font-size: 0.9em;">
        ${profitLossSymbol} ${profitLossText}
      </span>
      <small style="display: block; color: ${stale ? '#b45309' : '#7f8c8d'}; font-size: 0.8em;">
        ${note}
      </small>
    `;
  }

  if (profitLossElement) {
    if (pnl == null) {
      profitLossElement.textContent = '盈亏: 成本价无效';
      profitLossElement.style.color = '#7f8c8d';
    } else {
      const cost = safeCostPrice(stock.costPrice);
      const amount = currentPrice - cost;
      const amountText = amount >= 0 ? `+${cur}${formatAppPrice(amount)}` : `-${cur}${formatAppPrice(Math.abs(amount))}`;
      profitLossElement.textContent = `盈亏: ${amountText} (${profitLossText})`;
      profitLossElement.style.color = profitLossColor;
    }
  }

  if (stockItem) {
    stockItem.classList.remove('profit-positive', 'profit-negative', 'profit-neutral');
    if (pnl == null) stockItem.classList.add('profit-neutral');
    else if (pnl > 0) stockItem.classList.add('profit-positive');
    else if (pnl < 0) stockItem.classList.add('profit-negative');
    else stockItem.classList.add('profit-neutral');
  }

  paintMonitorForkHint(sym, stock, currentPrice);
}

/** 仅用 storage/缓存画 UI，不打网络（避免 SW 回调与页面轮询打架） */
async function paintMonitoredPricesFromStorage() {
  await loadLastGoodPrices();
  const { list } = await getEffectiveMonitoredStocks({ prune: false });
  for (const stock of list) {
    const sym = normalizeStockSymbol(stock.symbol);
    if (!isValidStockSymbol(sym)) continue;
    const cached = getCachedPrice(stock);
    if (cached) {
      paintStockPriceRow(sym, stock, cached.price, {
        stale: true,
        at: cached.at || Date.now()
      });
    }
  }
}

async function persistLivePrices(updates) {
  if (!updates || !updates.length) return;
  const data = await new Promise((resolve) => {
    chrome.storage.sync.get('monitoredStocks', resolve);
  });
  const list = Array.isArray(data.monitoredStocks) ? data.monitoredStocks : [];
  let changed = false;
  for (const u of updates) {
    const row = list.find((s) => normalizeStockSymbol(s.symbol) === u.symbol);
    if (!row) continue;
    if (row.currentPrice !== u.price) {
      row.currentPrice = u.price;
      row.lastPriceUpdate = u.at;
      changed = true;
    }
  }
  if (changed) {
    await new Promise((resolve) => {
      chrome.storage.sync.set({ monitoredStocks: list }, resolve);
    });
  }
}

async function updateRealTimeStockPrices(options) {
  const force = !!(options && options.force);
  if (_priceUpdateRunning && !force) return;
  const gen = ++_priceUpdateGen;
  _priceUpdateRunning = true;

  try {
    await loadLastGoodPrices();
    const { list: monitoredStocks } = await getEffectiveMonitoredStocks({ prune: true });
    if (!monitoredStocks.length) return;

    // 先立刻画出缓存，避免闪「暂不可用」
    for (const stock of monitoredStocks) {
      if (gen !== _priceUpdateGen) return;
      const sym = normalizeStockSymbol(stock.symbol);
      const cached = getCachedPrice(stock);
      if (cached) {
        paintStockPriceRow(sym, stock, cached.price, { stale: true, at: cached.at });
      }
    }

    const liveUpdates = [];
    for (let i = 0; i < monitoredStocks.length; i++) {
      if (gen !== _priceUpdateGen) return;
      const stock = monitoredStocks[i];
      const sym = normalizeStockSymbol(stock.symbol);
      if (!isValidStockSymbol(sym)) continue;

      try {
        let currentPrice = await fetchStockPrice(sym);
        if (!(currentPrice > 0)) {
          try {
            const resp = await chrome.runtime.sendMessage({ type: 'fetchStockPrice', symbol: sym });
            if (resp && resp.ok && resp.price > 0) currentPrice = resp.price;
          } catch (e) { /* ignore */ }
        }

        if (currentPrice > 0) {
          const at = Date.now();
          await rememberGoodPrice(sym, currentPrice);
          liveUpdates.push({ symbol: sym, price: currentPrice, at });
          paintStockPriceRow(sym, stock, currentPrice, { stale: false, at });
        } else {
          // 失败：保留缓存价，绝不覆盖成空白错误（除非完全无缓存）
          const cached = getCachedPrice(stock) || (_lastGoodPrices[sym]
            ? { price: _lastGoodPrices[sym].price, at: _lastGoodPrices[sym].at }
            : null);
          if (cached && cached.price > 0) {
            paintStockPriceRow(sym, stock, cached.price, { stale: true, at: cached.at || Date.now() });
          } else {
            paintStockPriceRow(sym, stock, null, { stale: true });
          }
        }
      } catch (error) {
        console.error(`Failed to update price for ${sym}:`, error);
        const cached = getCachedPrice(stock);
        if (cached && cached.price > 0) {
          paintStockPriceRow(sym, stock, cached.price, { stale: true, at: cached.at });
        }
      }

      if (i < monitoredStocks.length - 1) {
        await new Promise((r) => setTimeout(r, 450));
      }
    }

    if (gen === _priceUpdateGen && liveUpdates.length) {
      await persistLivePrices(liveUpdates);
    }
  } finally {
    if (gen === _priceUpdateGen) _priceUpdateRunning = false;
  }
}

function monitorStocks() {
  // 阈值通知由 background service worker 负责；页面侧仅刷新展示
  updateRealTimeStockPrices();
}

function sendNotification(message) {
  chrome.runtime.sendMessage({ type: 'stockAlert', message: message });
}

/**
 * 纪律落账成功后自动加入价格监控
 * Free 仍受 3 只总上限；已存在则更新成本。先落库再异步拉行情。
 * @param {{ symbol: string, price?: number|null, direction?: string }} trade
 */
async function ensureStockMonitoredFromDiscipline(trade) {
  const symbol = normalizeStockSymbol(trade.symbol);
  if (!isValidStockSymbol(symbol)) return { added: false, reason: 'invalid_symbol' };

  const costFromTrade =
    trade.price != null && trade.price !== '' && !isNaN(Number(trade.price))
      ? Number(trade.price)
      : null;

  function revealMonitorPanel() {
    const fold = document.getElementById('stock-monitor');
    if (fold) fold.open = true;
    if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
    if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
  }

  function saveMonitored(list) {
    return new Promise((resolve, reject) => {
      chrome.storage.sync.set({ monitoredStocks: list }, () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      });
    });
  }

  async function assertMonitorQuota(currentCount) {
    if (typeof canAddMonitoredStock === 'function') {
      return canAddMonitoredStock(currentCount);
    }
    const limit = typeof LICENSE_FREE_MONITOR_LIMIT === 'number' ? LICENSE_FREE_MONITOR_LIMIT : 3;
    if (currentCount >= limit) {
      return {
        ok: false,
        reason: 'quota',
        message: `Free 版最多监控 ${limit} 只股票。升级 Pro 可解除上限。`
      };
    }
    return { ok: true };
  }

  try {
    const { list: inMarket } = await getEffectiveMonitoredStocks({ prune: false });
    const data = await new Promise((resolve) => {
      chrome.storage.sync.get('monitoredStocks', resolve);
    });
    const monitoredStocks = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];
    const existing = monitoredStocks.find((s) => normalizeStockSymbol(s.symbol) === symbol);

    if (existing) {
      if (!existing.market) {
        existing.market = resolveMonitorMarket(existing);
      }
      if (trade.direction === 'buy' && costFromTrade != null && costFromTrade > 0) {
        existing.costPrice = costFromTrade;
        await saveMonitored(monitoredStocks);
        revealMonitorPanel();
        if (typeof updateRealTimeStockPrices === 'function') updateRealTimeStockPrices();
        return { added: false, updated: true, reason: 'exists' };
      }
      revealMonitorPanel();
      return { added: false, updated: false, reason: 'exists' };
    }

    if (trade.direction === 'sell') {
      return { added: false, reason: 'skip_sell' };
    }

    const gate = await assertMonitorQuota(inMarket.length);
    if (!gate.ok) {
      return { added: false, reason: 'quota', message: gate.message };
    }

    const costPrice = costFromTrade != null && costFromTrade > 0 ? costFromTrade : null;
    const market = (trade && trade.market) || resolveMonitorMarket(symbol);
    const holdMode = isLikelyCoreEtf(symbol) ? 'core' : 'active';
    monitoredStocks.push({
      symbol,
      market,
      costPrice: costPrice != null ? costPrice : 0,
      upperThreshold: MONITOR_DEFAULT_UPPER_PCT,
      lowerThreshold: defaultMonitorLowerPct(holdMode),
      currentPrice: costPrice != null ? costPrice : 0,
      holdMode,
      addedDate: new Date().toISOString(),
      source: 'discipline'
    });
    await saveMonitored(monitoredStocks);
    revealMonitorPanel();

    Promise.resolve().then(async () => {
      try {
        const fetched = await fetchStockPrice(symbol);
        if (!fetched || fetched <= 0) return;
        chrome.storage.sync.get('monitoredStocks', (d) => {
          const list = d.monitoredStocks || [];
          const row = list.find((s) => normalizeStockSymbol(s.symbol) === symbol);
          if (!row) return;
          row.currentPrice = fetched;
          if (!safeCostPrice(row.costPrice)) {
            row.costPrice = costFromTrade != null && costFromTrade > 0 ? costFromTrade : fetched;
          }
          chrome.storage.sync.set({ monitoredStocks: list }, () => {
            if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
            if (typeof updateRealTimeStockPrices === 'function') updateRealTimeStockPrices();
          });
        });
      } catch (e) {
        console.warn('auto-monitor price backfill failed', e);
      }
    });

    return { added: true, reason: 'ok' };
  } catch (err) {
    console.error('ensureStockMonitoredFromDiscipline failed', err);
    return { added: false, reason: 'error', message: String((err && err.message) || err) };
  }
}

if (typeof window !== 'undefined') {
  window.ensureStockMonitoredFromDiscipline = ensureStockMonitoredFromDiscipline;
  window.syncMonitorAfterDisciplineFlat = syncMonitorAfterDisciplineFlat;
}

/**
 * 模拟持仓清零后：若该标的是落账自动加入的监控，则移除，避免「无持仓仍告警」。
 * 用户手动添加的监控保留。
 * @param {string} symbol
 * @param {object} nextPositions - 落账后的持仓表
 * @returns {Promise<{ removed: boolean, reason: string }>}
 */
async function syncMonitorAfterDisciplineFlat(symbol, nextPositions) {
  const sym = normalizeStockSymbol(symbol);
  if (!isValidStockSymbol(sym)) return { removed: false, reason: 'invalid' };
  const pos = nextPositions && nextPositions[sym];
  if (pos && Number(pos.positionPct) > 0) {
    return { removed: false, reason: 'still_holding' };
  }
  const data = await new Promise((resolve) => {
    chrome.storage.sync.get('monitoredStocks', resolve);
  });
  const list = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];
  const idx = list.findIndex((s) => normalizeStockSymbol(s.symbol) === sym);
  if (idx < 0) return { removed: false, reason: 'not_monitored' };
  const row = list[idx];
  // 仅移除纪律落账自动加入的；手动监控留给用户自己删
  if (row.source !== 'discipline') {
    return { removed: false, reason: 'manual_monitor' };
  }
  list.splice(idx, 1);
  await new Promise((resolve, reject) => {
    chrome.storage.sync.set({ monitoredStocks: list }, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
  if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
  return { removed: true, reason: 'flat_cleared' };
}

async function addStockMonitor() {
  const symbol = normalizeStockSymbol(document.getElementById('stock-symbol').value);
  const costPrice = parseFloat(document.getElementById('cost-price').value);
  const upperThreshold = parseFloat(document.getElementById('upper-threshold').value);
  const lowerThreshold = parseFloat(document.getElementById('lower-threshold').value);
  const holdCoreEl = document.getElementById('monitor-hold-core');
  const holdMode = holdCoreEl && holdCoreEl.checked ? 'core' : 'active';
  const pack = getActiveAppPack();
  const cur = pack.currency || '$';

  if (!isValidStockSymbol(symbol)) {
    const hint = getActiveAppMarket() === 'cn'
      ? '请输入有效沪深 ETF 代码（如 510300 / 159915）'
      : '请输入有效美股代码（1–12 位字母/数字，可含 . ^）';
    alert(hint);
    return;
  }

  if (isNaN(costPrice) || costPrice <= 0) {
    alert('请输入有效成本价');
    return;
  }

  if (isNaN(upperThreshold) || isNaN(lowerThreshold)) {
    alert('请输入有效的涨跌提醒百分比');
    return;
  }

  if (upperThreshold <= 0 || lowerThreshold <= 0) {
    alert('涨跌提醒百分比须为正数');
    return;
  }

  const addButton = document.getElementById('add-stock');
  const originalText = addButton.textContent;
  addButton.textContent = '添加中…';
  addButton.disabled = true;

  try {
    const { list: inMarket, limit } = await getEffectiveMonitoredStocks({ prune: false });
    const data = await new Promise((resolve) => {
      chrome.storage.sync.get('monitoredStocks', resolve);
    });
    const monitoredStocks = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];

    const existingStock = monitoredStocks.find(
      (stock) => normalizeStockSymbol(stock.symbol) === symbol
    );
    if (existingStock) {
      alert(`${symbol} 已在监控列表中`);
      return;
    }

    let gate = null;
    if (typeof canAddMonitoredStock === 'function') {
      gate = await canAddMonitoredStock(inMarket.length);
    } else {
      gate =
        inMarket.length >= limit
          ? { ok: false, message: `Free 版当前市场最多监控 ${limit} 只。升级 Pro 可解除上限。` }
          : { ok: true };
    }
    if (!gate.ok) {
      alert(gate.message);
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({ reason: 'monitorQuota' });
      }
      return;
    }

    const currentPrice = await fetchStockPrice(symbol);

    if (currentPrice && currentPrice > 0) {
      monitoredStocks.push({
        symbol,
        market: getActiveAppMarket(),
        costPrice: roundAppPrice(costPrice) || costPrice,
        upperThreshold,
        lowerThreshold,
        currentPrice: roundAppPrice(currentPrice) || currentPrice,
        holdMode,
        addedDate: new Date().toISOString()
      });

      await new Promise((resolve) => {
        chrome.storage.sync.set({ monitoredStocks }, resolve);
      });
      updateMonitoredStocksList();
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      const profitLoss = ((currentPrice - costPrice) / costPrice) * 100;
      const profitLossText =
        profitLoss >= 0 ? `+${profitLoss.toFixed(2)}%` : `${profitLoss.toFixed(2)}%`;
      const modeHint = holdMode === 'core'
        ? '\n模式：长期核心仓（下跌达阈值 → 定投提醒）'
        : '\n模式：主动盯仓（相对成本穿越触发）';
      alert(
        `已添加 ${symbol}\n成本 ${cur}${formatAppPrice(costPrice)} · 现价 ${cur}${formatAppPrice(currentPrice)} · ${profitLossText}${modeHint}`
      );

      document.getElementById('stock-symbol').value = '';
      document.getElementById('cost-price').value = '';
      document.getElementById('upper-threshold').value = String(MONITOR_DEFAULT_UPPER_PCT);
      document.getElementById('lower-threshold').value = String(MONITOR_DEFAULT_LOWER_ACTIVE_PCT);
      if (holdCoreEl) holdCoreEl.checked = false;
    } else {
      alert(`无法获取 ${symbol} 现价，请检查代码后重试`);
    }
  } catch (error) {
    console.error('Error adding stock monitor:', error);
    alert('添加失败，请重试');
  } finally {
    addButton.textContent = originalText;
    addButton.disabled = false;
  }
}

function updateMonitoredStocksList() {
  (async () => {
    await loadLastGoodPrices();
    const { list: monitoredStocks, truncated, limit } = await getEffectiveMonitoredStocks({ prune: true });
    const ul = document.getElementById('monitored-stocks');
    if (!ul) return;

    ul.innerHTML = '';

    if (truncated) {
      const note = document.createElement('li');
      note.className = 'monitor-quota-note';
      note.textContent = `Free 最多监控 ${limit} 只，已自动保留列表前 ${limit} 只。升级 Pro 可解除上限。`;
      note.style.fontStyle = 'italic';
      note.style.color = '#b45309';
      note.style.marginBottom = '8px';
      ul.appendChild(note);
    }

    if (monitoredStocks.length === 0) {
      const li = document.createElement('li');
      li.textContent = '暂无监控。可手动添加，或执行落账后自动加入。';
      li.style.fontStyle = 'italic';
      li.style.color = '#666';
      ul.appendChild(li);
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      return;
    }

    let posMap = {};
    try {
      const ctx = await loadDisciplineContextForMonitor();
      posMap = (ctx && ctx.positions) || {};
    } catch (e) { /* ignore */ }

    monitoredStocks.forEach((stock) => {
      const sym = normalizeStockSymbol(stock.symbol);
      if (!isValidStockSymbol(sym)) return;

      const li = document.createElement('li');
      li.id = `stock-${sym}`;
      li.className = 'stock-item';
      li.style.marginBottom = '8px';
      li.style.padding = '8px';
      li.style.border = '1px solid #ddd';
      li.style.borderRadius = '4px';
      li.style.backgroundColor = '#f9f9f9';

      const cur = currencyForSymbol(sym);
      const costText = safeCostPrice(stock.costPrice)
        ? `${cur}${formatAppPrice(stock.costPrice)}`
        : 'N/A';
      const upper = Number(stock.upperThreshold);
      const lower = Number(stock.lowerThreshold);
      const added = stock.addedDate ? new Date(stock.addedDate).toLocaleDateString() : 'Unknown';
      const held = !!(posMap[sym] && Number(posMap[sym].positionPct) > 0);

      const cached = getCachedPrice(stock);
      const initialPriceHtml = cached
        ? `现价: ${cur}${formatAppPrice(cached.price)}<small style="display:block;color:#b45309;font-size:0.8em;">缓存价，刷新中…</small>`
        : 'Loading...';
      const initialPnl = cached
        ? (() => {
          const pnl = calcPnlPct(cached.price, stock.costPrice);
          if (pnl == null) return '盈亏: 成本价无效';
          const amount = cached.price - safeCostPrice(stock.costPrice);
          const amountText = amount >= 0 ? `+${cur}${formatAppPrice(amount)}` : `-${cur}${formatAppPrice(Math.abs(amount))}`;
          const pct = pnl >= 0 ? `+${pnl.toFixed(2)}%` : `${pnl.toFixed(2)}%`;
          return `盈亏: ${amountText} (${pct})`;
        })()
        : '盈亏: Calculating...';

      const holdMode = normalizeHoldMode(stock.holdMode);
      const stockInfo = document.createElement('div');
      stockInfo.innerHTML = `
        <strong>${escapeHtml(sym)}</strong> · 成本 ${escapeHtml(costText)}
        <span class="monitor-hold-badge ${holdMode === 'core' ? 'core' : 'active'}">${holdMode === 'core' ? '长期核心' : '主动盯仓'}</span>${
          held ? '' : ' <span class="monitor-hold-badge" style="background:#fef3c7;color:#92400e;">未在模拟持仓</span>'
        }<br>
        <span id="current-price-${escapeHtml(sym)}" style="font-weight: bold; color: #2c3e50;">${initialPriceHtml}</span><br>
        <span id="profit-loss-${escapeHtml(sym)}" style="font-weight: bold;">${escapeHtml(initialPnl)}</span><br>
        上涨 ${escapeHtml(String(upper))}% | 下跌 ${escapeHtml(String(lower))}%${
          stock.dayChangePct != null && !isNaN(Number(stock.dayChangePct))
            ? ` · 当日 ${Number(stock.dayChangePct) >= 0 ? '+' : ''}${Number(stock.dayChangePct).toFixed(2)}%`
            : ''
        }<br>
        <small>添加: ${escapeHtml(added)}${holdMode === 'core' ? ' · 定投提醒：下跌达阈值（每日至多一次）' : ' · 成本告警：穿越触发'}${
          stock.source === 'discipline' ? ' · 来源：纪律落账' : ''
        }</small>
        <div id="monitor-fork-${escapeHtml(sym)}" class="monitor-fork-slot" hidden></div>
      `;

      const modeButton = document.createElement('button');
      modeButton.type = 'button';
      modeButton.className = 'monitor-hold-toggle';
      modeButton.textContent = holdMode === 'core' ? '改为主动盯仓' : '标为长期核心';
      modeButton.addEventListener('click', () => toggleMonitorHoldMode(sym));

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.textContent = 'Remove';
      removeButton.style.marginLeft = '10px';
      removeButton.style.padding = '4px 8px';
      removeButton.style.fontSize = '12px';
      removeButton.style.backgroundColor = '#ff4444';
      removeButton.style.color = 'white';
      removeButton.style.border = 'none';
      removeButton.style.borderRadius = '3px';
      removeButton.style.cursor = 'pointer';
      removeButton.addEventListener('click', () => removeStockMonitor(sym));

      li.appendChild(stockInfo);
      li.appendChild(modeButton);
      li.appendChild(removeButton);
      ul.appendChild(li);
    });

    setTimeout(() => {
      updateRealTimeStockPrices();
    }, 100);
    if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
  })().catch((err) => console.error('updateMonitoredStocksList failed', err));
}

const MONITOR_IO_VERSION = 2;
const MONITOR_IO_MAX_ROWS = 500;

function sanitizeMonitorImportRow(raw, activeMarket) {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = normalizeStockSymbol(raw.symbol || raw.code || raw.ticker);
  if (!isFetchableStockSymbol(symbol)) return null;
  if (!isValidStockSymbol(symbol)) return null;
  const market = resolveMonitorMarket({ symbol, market: raw.market || activeMarket });
  if (market !== activeMarket) return null;

  let holdMode = normalizeHoldMode(raw.holdMode);
  if (raw.holdMode == null && isLikelyCoreEtf(symbol)) holdMode = 'core';
  const cost = Number(raw.costPrice != null ? raw.costPrice : raw.cost);
  const upper = Number(raw.upperThreshold != null ? raw.upperThreshold : raw.upper);
  const lower = Number(raw.lowerThreshold != null ? raw.lowerThreshold : raw.lower);
  const costPrice = cost > 0 ? (roundAppPrice(cost) || cost) : 0;
  const upperThreshold = upper > 0 ? upper : MONITOR_DEFAULT_UPPER_PCT;
  const lowerThreshold = lower > 0 ? lower : defaultMonitorLowerPct(holdMode);
  const currentRaw = Number(raw.currentPrice);
  const currentPrice = currentRaw > 0
    ? (roundAppPrice(currentRaw) || currentRaw)
    : costPrice;

  return {
    symbol,
    market: activeMarket,
    costPrice,
    upperThreshold,
    lowerThreshold,
    currentPrice,
    holdMode,
    addedDate: raw.addedDate ? String(raw.addedDate).slice(0, 40) : new Date().toISOString(),
    source: raw.source === 'discipline' ? 'discipline' : 'import'
  };
}

/** 账本全局导入：按行自带/推断市场校验，不强制当前顶栏市场 */
function sanitizeMonitorImportRowAny(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const symbol = normalizeStockSymbol(raw.symbol || raw.code || raw.ticker);
  if (!isFetchableStockSymbol(symbol)) return null;
  const api = getAppMarketApi();
  let market = raw.market === 'cn' || raw.market === 'us' ? raw.market : null;
  if (!market && api && api.detectMarket) market = api.detectMarket(symbol);
  if (!market) market = getActiveAppMarket();
  if (api && api.isValidSymbolForMarket && !api.isValidSymbolForMarket(symbol, market)) {
    return null;
  }
  let holdMode = normalizeHoldMode(raw.holdMode);
  if (raw.holdMode == null && isLikelyCoreEtf(symbol)) holdMode = 'core';
  const cost = Number(raw.costPrice != null ? raw.costPrice : raw.cost);
  const upper = Number(raw.upperThreshold != null ? raw.upperThreshold : raw.upper);
  const lower = Number(raw.lowerThreshold != null ? raw.lowerThreshold : raw.lower);
  const costPrice = cost > 0 ? (roundAppPrice(cost) || cost) : 0;
  const upperThreshold = upper > 0 ? upper : MONITOR_DEFAULT_UPPER_PCT;
  const lowerThreshold = lower > 0 ? lower : defaultMonitorLowerPct(holdMode);
  const currentRaw = Number(raw.currentPrice);
  const currentPrice = currentRaw > 0
    ? (roundAppPrice(currentRaw) || currentRaw)
    : costPrice;
  return {
    symbol,
    market,
    costPrice,
    upperThreshold,
    lowerThreshold,
    currentPrice,
    holdMode,
    addedDate: raw.addedDate ? String(raw.addedDate).slice(0, 40) : new Date().toISOString(),
    source: raw.source === 'discipline' ? 'discipline' : 'import'
  };
}

function parseMonitorCsvText(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
  if (!lines.length) return [];

  const rows = [];
  let start = 0;
  const header = lines[0].toLowerCase();
  const hasHeader = /symbol|code|ticker|代码/.test(header) && /[,|\t]/.test(lines[0]);
  if (hasHeader) start = 1;

  for (let i = start; i < lines.length && rows.length < MONITOR_IO_MAX_ROWS; i++) {
    const parts = lines[i].split(/[,|\t]/).map((p) => p.trim().replace(/^["']|["']$/g, ''));
    if (!parts[0]) continue;
    rows.push({
      symbol: parts[0],
      costPrice: parts[1],
      upperThreshold: parts[2],
      lowerThreshold: parts[3],
      holdMode: parts[4]
    });
  }
  return rows;
}

function parseMonitorImportPayload(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { ok: false, error: '内容为空' };

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch (e) {
      return { ok: false, error: 'JSON 无效' };
    }
    if (Array.isArray(data)) {
      return {
        ok: true,
        market: null,
        scope: 'active',
        stocks: data.slice(0, MONITOR_IO_MAX_ROWS),
        plans: []
      };
    }
    if (data && typeof data === 'object') {
      const stocks = Array.isArray(data.stocks)
        ? data.stocks
        : (Array.isArray(data.monitoredStocks) ? data.monitoredStocks : []);
      const plans = Array.isArray(data.plans) ? data.plans : [];
      if (!stocks.length && !plans.length) {
        return { ok: false, error: 'JSON 需含 stocks/monitoredStocks 或 plans' };
      }
      const market = data.market === 'cn' || data.market === 'us' ? data.market : null;
      const scope = (data.scope === 'all' || data.type === 'discipline-ledger') ? 'all' : 'active';
      return {
        ok: true,
        market,
        scope,
        stocks: stocks.slice(0, MONITOR_IO_MAX_ROWS),
        plans: plans.slice(0, 500)
      };
    }
    return { ok: false, error: '无法识别的 JSON 结构' };
  }

  return {
    ok: true,
    market: null,
    scope: 'active',
    stocks: parseMonitorCsvText(trimmed),
    plans: []
  };
}

async function loadActiveMarketPlansForExport() {
  if (typeof loadDisciplineState !== 'function') return [];
  try {
    const state = await loadDisciplineState();
    const market = getActiveAppMarket();
    const api = getAppMarketApi();
    const plans = Array.isArray(state.plans) ? state.plans : [];
    return plans
      .filter((p) => {
        if (!p || !p.symbol) return false;
        if (api && api.matchesMarket) return api.matchesMarket(p, market);
        return true;
      })
      .map((p) => ({
        id: p.id,
        symbol: normalizeStockSymbol(p.symbol),
        market: p.market || market,
        direction: p.direction || 'buy',
        maxPositionPct: Number(p.maxPositionPct) || 10,
        maxEmotion: Number(p.maxEmotion) || 3,
        allowedMotives: Array.isArray(p.allowedMotives) ? p.allowedMotives : undefined,
        note: p.note || '',
        status: p.status === 'closed' ? 'closed' : 'open',
        createdAt: p.createdAt,
        closedAt: p.closedAt,
        lastFilledTradeId: p.lastFilledTradeId,
        lastFilledAt: p.lastFilledAt
      }));
  } catch (e) {
    return [];
  }
}

async function exportMonitoredStocksForActiveMarket() {
  const market = getActiveAppMarket();
  const { list } = await getEffectiveMonitoredStocks({ prune: false });
  const stocks = list.map((s) => ({
    symbol: normalizeStockSymbol(s.symbol),
    market: s.market || market,
    costPrice: Number(s.costPrice) || 0,
    upperThreshold: Number(s.upperThreshold) > 0 ? Number(s.upperThreshold) : MONITOR_DEFAULT_UPPER_PCT,
    lowerThreshold: Number(s.lowerThreshold) > 0
      ? Number(s.lowerThreshold)
      : defaultMonitorLowerPct(s.holdMode),
    holdMode: normalizeHoldMode(s.holdMode),
    currentPrice: Number(s.currentPrice) > 0 ? Number(s.currentPrice) : undefined,
    addedDate: s.addedDate || undefined,
    source: s.source || undefined
  }));
  const plans = await loadActiveMarketPlansForExport();
  const blob = {
    version: MONITOR_IO_VERSION,
    type: 'plans-and-monitors',
    market,
    scope: 'active',
    exportedAt: new Date().toISOString(),
    product: '纪律执行器',
    stocks,
    monitoredStocks: stocks,
    plans
  };
  const text = JSON.stringify(blob, null, 2);
  const file = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `plans-monitors-${market}-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return blob;
}

function applyMonitorQuotaPerMarket(rows, isPro, limit) {
  if (isPro) return { list: rows, skippedQuota: 0 };
  const buckets = { us: [], cn: [] };
  let skippedQuota = 0;
  rows.forEach((row) => {
    const m = row.market === 'cn' ? 'cn' : 'us';
    if (buckets[m].length >= limit) {
      skippedQuota += 1;
      return;
    }
    buckets[m].push(row);
  });
  return { list: buckets.us.concat(buckets.cn), skippedQuota };
}

/**
 * @param {string} text
 * @param {'merge'|'replace'} mode
 * @param {{ scope?: 'active'|'all' }} options
 */
async function importMonitoredStocksPayload(text, mode, options) {
  const parsed = parseMonitorImportPayload(text);
  if (!parsed.ok) return parsed;

  const scope = (options && options.scope) || parsed.scope || 'active';
  const activeMarket = getActiveAppMarket();
  if (scope !== 'all' && parsed.market && parsed.market !== activeMarket) {
    return {
      ok: false,
      error: `文件市场为「${parsed.market === 'cn' ? '沪深' : '美股'}」，请先切换到对应市场再导入（美股/沪深分市场，不混用）。`
    };
  }

  let added = 0;
  let updated = 0;
  let skippedQuota = 0;
  let skippedMarket = 0;
  let plansImported = 0;

  if (parsed.stocks && parsed.stocks.length) {
    const sanitized = [];
    for (const raw of parsed.stocks) {
      const row = scope === 'all'
        ? sanitizeMonitorImportRowAny(raw)
        : sanitizeMonitorImportRow(raw, activeMarket);
      if (!row) {
        skippedMarket += 1;
        continue;
      }
      sanitized.push(row);
    }

    if (!sanitized.length && !(parsed.plans && parsed.plans.length)) {
      return { ok: false, error: '没有可导入的有效代码（请确认代码属于目标市场）' };
    }

    if (sanitized.length) {
      let isPro = false;
      let limit = typeof LICENSE_FREE_MONITOR_LIMIT === 'number' ? LICENSE_FREE_MONITOR_LIMIT : 3;
      if (typeof getLicenseStatus === 'function') {
        try {
          const status = await getLicenseStatus();
          isPro = !!status.isPro;
          if (!isPro) {
            const n = Number(status.monitorLimit);
            if (Number.isFinite(n) && n > 0) limit = n;
          }
        } catch (e) { /* ignore */ }
      }

      const data = await new Promise((resolve) => {
        chrome.storage.sync.get('monitoredStocks', resolve);
      });
      const full = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];

      if (scope === 'all') {
        const bySym = new Map();
        if (mode !== 'replace') {
          full.forEach((s) => {
            const sym = normalizeStockSymbol(s.symbol);
            if (sym) bySym.set(sym, Object.assign({}, s));
          });
        }
        sanitized.forEach((row) => {
          const existing = bySym.get(row.symbol);
          if (existing) {
            existing.costPrice = row.costPrice > 0 ? row.costPrice : existing.costPrice;
            existing.upperThreshold = row.upperThreshold;
            existing.lowerThreshold = row.lowerThreshold;
            existing.holdMode = row.holdMode;
            existing.market = row.market;
            if (row.currentPrice > 0) existing.currentPrice = row.currentPrice;
            bySym.set(row.symbol, existing);
            updated += 1;
          } else {
            bySym.set(row.symbol, row);
            added += 1;
          }
        });
        const capped = applyMonitorQuotaPerMarket(Array.from(bySym.values()), isPro, limit);
        skippedQuota += capped.skippedQuota;
        await new Promise((resolve, reject) => {
          chrome.storage.sync.set({ monitoredStocks: capped.list }, () => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            resolve();
          });
        });
      } else {
        const other = full.filter((s) => !monitorMatchesActiveMarket(s));
        let inMarket = full.filter((s) => monitorMatchesActiveMarket(s));
        if (mode === 'replace') inMarket = [];
        const bySym = new Map();
        inMarket.forEach((s) => {
          bySym.set(normalizeStockSymbol(s.symbol), Object.assign({}, s));
        });
        for (const row of sanitized) {
          const existing = bySym.get(row.symbol);
          if (existing) {
            existing.costPrice = row.costPrice > 0 ? row.costPrice : existing.costPrice;
            existing.upperThreshold = row.upperThreshold;
            existing.lowerThreshold = row.lowerThreshold;
            existing.holdMode = row.holdMode;
            if (row.currentPrice > 0) existing.currentPrice = row.currentPrice;
            existing.market = activeMarket;
            bySym.set(row.symbol, existing);
            updated += 1;
            continue;
          }
          if (!isPro && bySym.size >= limit) {
            skippedQuota += 1;
            continue;
          }
          bySym.set(row.symbol, row);
          added += 1;
        }
        let nextMarket = Array.from(bySym.values());
        if (!isPro && nextMarket.length > limit) {
          skippedQuota += nextMarket.length - limit;
          nextMarket = nextMarket.slice(0, limit);
        }
        await new Promise((resolve, reject) => {
          chrome.storage.sync.set({ monitoredStocks: other.concat(nextMarket) }, () => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            resolve();
          });
        });
      }
    }
  }

  if (parsed.plans && parsed.plans.length && typeof importDisciplinePlansSnapshot === 'function') {
    const planRes = await importDisciplinePlansSnapshot(parsed.plans, mode, {
      scope: scope === 'all' ? 'all' : 'active',
      market: activeMarket
    });
    if (planRes && planRes.ok) plansImported = planRes.imported || 0;
    if (typeof refreshDisciplineUI === 'function') {
      try { await refreshDisciplineUI(); } catch (e) { /* ignore */ }
    }
  }

  if (!added && !updated && !plansImported && skippedMarket) {
    return { ok: false, error: '没有可导入的有效计划或监控代码' };
  }

  updateMonitoredStocksList();
  if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
  setTimeout(() => {
    updateRealTimeStockPrices({ force: true });
    try {
      chrome.runtime.sendMessage({ type: 'refreshPricesNow' });
    } catch (e) { /* ignore */ }
  }, 300);

  return {
    ok: true,
    added,
    updated,
    skippedQuota,
    skippedMarket,
    plansImported
  };
}

function promptMonitorImportMode() {
  const raw = prompt(
    '导入方式（输入英文）：\nmerge = 合并（监控+计划同步）\nreplace = 覆盖当前市场监控与计划\ncancel = 取消',
    'merge'
  );
  if (raw == null) return null;
  const mode = String(raw).trim().toLowerCase();
  if (mode === 'cancel' || mode === '') return null;
  if (mode === 'merge' || mode === 'replace') return mode;
  alert('请输入 merge / replace / cancel');
  return null;
}

function formatMonitorImportResult(result) {
  if (!result || !result.ok) return result && result.error ? result.error : '导入失败';
  const bits = [
    `监控新增 ${result.added || 0}`,
    `监控更新 ${result.updated || 0}`
  ];
  if (result.plansImported) bits.push(`计划 ${result.plansImported}`);
  if (result.skippedQuota) bits.push(`超额跳过 ${result.skippedQuota}`);
  if (result.skippedMarket) bits.push(`非本市场/无效 ${result.skippedMarket}`);
  return `导入完成：${bits.join(' · ')}`;
}

function bindMonitorImportExport() {
  const exportBtn = document.getElementById('monitor-export-btn');
  if (exportBtn && exportBtn.dataset.bound !== '1') {
    exportBtn.dataset.bound = '1';
    exportBtn.addEventListener('click', async () => {
      try {
        const blob = await exportMonitoredStocksForActiveMarket();
        const n = (blob.stocks && blob.stocks.length) || 0;
        const p = (blob.plans && blob.plans.length) || 0;
        exportBtn.textContent = `已导出 ${n}监控/${p}计划`;
        setTimeout(() => { exportBtn.textContent = '导出计划+监控'; }, 1800);
      } catch (e) {
        alert('导出失败：' + (e && e.message ? e.message : e));
      }
    });
  }

  const fileInput = document.getElementById('monitor-import-file');
  if (fileInput && fileInput.dataset.bound !== '1') {
    fileInput.dataset.bound = '1';
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      const mode = promptMonitorImportMode();
      if (!mode) return;
      if (mode === 'replace') {
        const ok = confirm('覆盖将清空「当前市场」的监控与计划，并替换为文件内容（另一市场不受影响）。\n建议先导出备份。\n\n继续？');
        if (!ok) return;
      }
      try {
        const text = await file.text();
        const result = await importMonitoredStocksPayload(text, mode);
        alert(formatMonitorImportResult(result));
      } catch (e) {
        alert('导入失败：' + (e && e.message ? e.message : e));
      }
    });
  }

  const pasteBtn = document.getElementById('monitor-import-paste-btn');
  if (pasteBtn && pasteBtn.dataset.bound !== '1') {
    pasteBtn.dataset.bound = '1';
    pasteBtn.addEventListener('click', async () => {
      const sample = getActiveAppMarket() === 'cn'
        ? '示例（可改）：\n510300,4.2,5,3,core\n159915,2.1,5,3,core'
        : '示例（可改）：\nVOO,500,5,3,core\nAAPL,180,5,5,active';
      const text = prompt(
        `粘贴监控列表（JSON 可含 plans；或 CSV：代码,成本,上涨%,下跌%,模式）\n${sample}`,
        ''
      );
      if (text == null || !String(text).trim()) return;
      const mode = promptMonitorImportMode();
      if (!mode) return;
      if (mode === 'replace') {
        const ok = confirm('覆盖将清空「当前市场」监控与计划。建议先导出备份。\n\n继续？');
        if (!ok) return;
      }
      try {
        const result = await importMonitoredStocksPayload(text, mode);
        alert(formatMonitorImportResult(result));
      } catch (e) {
        alert('导入失败：' + (e && e.message ? e.message : e));
      }
    });
  }
}

window.importMonitoredStocksPayload = importMonitoredStocksPayload;
window.exportMonitoredStocksForActiveMarket = exportMonitoredStocksForActiveMarket;

/** 按 symbol 删除，避免列表刷新后 index 错位 */
function removeStockMonitor(symbol) {
  const sym = normalizeStockSymbol(symbol);
  if (!isValidStockSymbol(sym)) return;

  chrome.storage.sync.get('monitoredStocks', (data) => {
    const monitoredStocks = data.monitoredStocks || [];
    const idx = monitoredStocks.findIndex((s) => normalizeStockSymbol(s.symbol) === sym);
    if (idx < 0) return;

    if (!confirm(`确定移除监控 ${sym}？`)) return;

    monitoredStocks.splice(idx, 1);
    chrome.storage.sync.set({ monitoredStocks }, () => {
      updateMonitoredStocksList();
    });
  });
}

function toggleMonitorHoldMode(symbol) {
  const sym = normalizeStockSymbol(symbol);
  if (!isValidStockSymbol(sym)) return;
  chrome.storage.sync.get('monitoredStocks', (data) => {
    const monitoredStocks = data.monitoredStocks || [];
    const row = monitoredStocks.find((s) => normalizeStockSymbol(s.symbol) === sym);
    if (!row) return;
    const next = normalizeHoldMode(row.holdMode) === 'core' ? 'active' : 'core';
    row.holdMode = next;
    const lower = Number(row.lowerThreshold);
    if (next === 'core' && (!(lower > 0) || lower === MONITOR_DEFAULT_LOWER_ACTIVE_PCT)) {
      row.lowerThreshold = MONITOR_DEFAULT_LOWER_CORE_PCT;
    } else if (next === 'active' && (!(lower > 0) || lower === MONITOR_DEFAULT_LOWER_CORE_PCT)) {
      row.lowerThreshold = MONITOR_DEFAULT_LOWER_ACTIVE_PCT;
    }
    chrome.storage.sync.set({ monitoredStocks }, () => {
      updateMonitoredStocksList();
    });
  });
}

function syncHoldCoreCheckboxFromSymbol() {
  const input = document.getElementById('stock-symbol');
  const box = document.getElementById('monitor-hold-core');
  if (!input || !box) return;
  const sym = normalizeStockSymbol(input.value);
  if (isValidStockSymbol(sym) && isLikelyCoreEtf(sym)) {
    box.checked = true;
    syncMonitorLowerDefaultForHoldMode(true);
  }
}

/**
 * 切换核心仓勾选时：若下跌阈值仍是「另一模式的默认值」，则改成当前模式默认。
 * 用户已手改过的阈值不覆盖。
 */
function syncMonitorLowerDefaultForHoldMode(isCore) {
  const lowerEl = document.getElementById('lower-threshold');
  if (!lowerEl) return;
  const cur = parseFloat(lowerEl.value);
  const coreDef = MONITOR_DEFAULT_LOWER_CORE_PCT;
  const activeDef = MONITOR_DEFAULT_LOWER_ACTIVE_PCT;
  if (isCore) {
    if (!Number.isFinite(cur) || cur === activeDef) {
      lowerEl.value = String(coreDef);
    }
  } else if (!Number.isFinite(cur) || cur === coreDef) {
    lowerEl.value = String(activeDef);
  }
}

function bindMonitorHoldCoreThresholdSync() {
  const box = document.getElementById('monitor-hold-core');
  if (!box || box.dataset.boundLowerSync === '1') return;
  box.dataset.boundLowerSync = '1';
  box.addEventListener('change', () => {
    syncMonitorLowerDefaultForHoldMode(!!box.checked);
  });
}

let _monitorQuoteFetchSeq = 0;

/**
 * 监控表单：输入代码后自动拉现价，填入成本价（空或上次自动填入时可覆盖）。
 */
async function prefetchMonitorQuoteFromSymbol() {
  syncHoldCoreCheckboxFromSymbol();
  const input = document.getElementById('stock-symbol');
  const costInput = document.getElementById('cost-price');
  if (!input || !costInput) return;

  const sym = normalizeStockSymbol(input.value);
  if (!isValidStockSymbol(sym)) return;

  const seq = ++_monitorQuoteFetchSeq;
  const prevPlaceholder = costInput.placeholder;
  const pack = getActiveAppPack();
  costInput.placeholder = '拉取现价…';

  let price = null;
  try {
    price = await fetchStockPrice(sym);
    if (!(price > 0) && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'fetchStockPrice', symbol: sym });
        if (resp && resp.ok && resp.price > 0) price = Number(resp.price);
      } catch (e) { /* ignore */ }
    }
  } catch (e) {
    price = null;
  }

  if (seq !== _monitorQuoteFetchSeq) return;

  costInput.placeholder = pack.costPlaceholder || prevPlaceholder || '成本价';

  if (!(price > 0)) {
    costInput.title = '未能获取现价，请稍后重试或手动填写';
    return;
  }

  const rounded = roundAppPrice(price);
  if (!(rounded > 0)) {
    costInput.title = '未能获取现价，请稍后重试或手动填写';
    return;
  }
  const curVal = String(costInput.value || '').trim();
  const wasAuto = costInput.dataset.autoQuote === '1';
  const empty = !curVal || !Number.isFinite(parseFloat(curVal));
  if (empty || wasAuto) {
    costInput.value = formatAppPrice(rounded);
    costInput.dataset.autoQuote = '1';
  }
  costInput.title = `最新市场价约 ${pack.currency || ''}${formatAppPrice(rounded)}（可改）`;
}

function bindMonitorCostManualEdit() {
  const costInput = document.getElementById('cost-price');
  if (!costInput || costInput.dataset.boundManual === '1') return;
  costInput.dataset.boundManual = '1';
  costInput.addEventListener('input', () => {
    // 用户手改后不再被自动现价覆盖
    if (costInput.dataset.autoQuote === '1') {
      costInput.dataset.autoQuote = '0';
    }
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender && sender.id && sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false });
    return false;
  }
  if (request && request.type === 'updateRealTimePrices') {
    // SW 已写入 storage：只重绘，避免再打一轮网络把 UI 打回「暂不可用」
    paintMonitoredPricesFromStorage();
    sendResponse({ ok: true });
  } else if (request && request.type === 'priceThresholdBreach') {
    const fold = document.getElementById('stock-monitor');
    if (fold) fold.open = true;
    if (typeof window.refreshDisciplineUI === 'function') window.refreshDisciplineUI();
    if (typeof window.switchDisciplineTab === 'function') window.switchDisciplineTab('alerts');
    sendResponse({ ok: true });
  } else if (request && request.type === 'updateMarketStatus') {
    updateMarketStatus();
    sendResponse({ ok: true });
  }
  return false;
});

document.addEventListener('DOMContentLoaded', async () => {
  const api = getAppMarketApi();
  if (api) {
    await api.loadActiveMarket();
    try {
      await api.loadCnEtfMeta();
    } catch (e) {
      console.warn('cnEtfMeta load failed', e);
    }
  }
  applyAppMarketChrome();

  document.querySelectorAll('.market-switch-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const market = btn.getAttribute('data-market');
      if (market) switchAppMarket(market);
    });
  });

  if (typeof initLicenseUi === 'function') initLicenseUi();
  updateMonitoredStocksList();
  updateMarketStatus();

  setTimeout(() => {
    updateRealTimeStockPrices({ force: true });
    try {
      chrome.runtime.sendMessage({ type: 'refreshPricesNow' });
    } catch (e) { /* sw may be asleep */ }
  }, 1000);

  const addBtn = document.getElementById('add-stock');
  if (addBtn) addBtn.addEventListener('click', addStockMonitor);

  const symbolInput = document.getElementById('stock-symbol');
  if (symbolInput) {
    bindMonitorCostManualEdit();
    bindMonitorHoldCoreThresholdSync();
    const runPrefetch = () => {
      prefetchMonitorQuoteFromSymbol().catch((e) => console.warn('prefetch quote failed', e));
    };
    symbolInput.addEventListener('change', runPrefetch);
    symbolInput.addEventListener('blur', runPrefetch);
  }
  bindMonitorImportExport();

  const refreshBtn = document.getElementById('refresh-prices');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      updateRealTimeStockPrices({ force: true });
      try {
        chrome.runtime.sendMessage({ type: 'refreshPricesNow' });
      } catch (e) { /* ignore */ }
    });
  }

  const monitorList = document.getElementById('monitored-stocks');
  if (monitorList) {
    monitorList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-monitor-action]');
      if (!btn) return;
      handleMonitorForkAction(
        btn.getAttribute('data-monitor-action'),
        btn.getAttribute('data-symbol'),
        btn.getAttribute('data-motive')
      );
    });
  }

  document.querySelectorAll('a[href="community.html"]').forEach((a) => {
    a.addEventListener('click', () => {
      if (typeof logCommunityEvent === 'function') {
        const market = typeof getActiveDisciplineMarket === 'function'
          ? getActiveDisciplineMarket()
          : '';
        const kind = a.id === 'community-entry-header'
          ? 'header'
          : (a.id === 'community-entry-banner' ? 'banner' : (a.classList.contains('community-entry-btn--footer') ? 'footer' : 'inline'));
        logCommunityEvent('open_community_link', { region: '', kind, market });
      }
    });
  });

  const copyWorkbenchBtn = document.getElementById('copy-workbench-url');
  if (copyWorkbenchBtn) {
    copyWorkbenchBtn.addEventListener('click', async () => {
      const url = chrome.runtime.getURL('newtab.html');
      const original = copyWorkbenchBtn.textContent;
      try {
        await navigator.clipboard.writeText(url);
        copyWorkbenchBtn.textContent = '已复制 · 可设为启动页';
      } catch (e) {
        window.prompt('复制工作台地址（可贴到 Chrome 启动页）：', url);
        copyWorkbenchBtn.textContent = '请手动复制上方地址';
      }
      setTimeout(() => {
        copyWorkbenchBtn.textContent = original;
      }, 2200);
    });
  }
});

// 页面轮询降频；主要靠 SW。失败时保留缓存价，不再闪错。
setInterval(() => {
  updateRealTimeStockPrices();
}, 60000);

setInterval(() => {
  updateMarketStatus();
}, 60000);
