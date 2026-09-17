// MV3 service worker：行情轮询 + 阈值通知（不依赖新标签页常开）
try {
  importScripts('disciplineTime.js', 'disciplineMarket.js', 'disciplineEngine.js');
} catch (e) {
  console.warn('BG: failed to load discipline engine', e);
}

const BG_LICENSE_SECRET = 'dx-discipline-executor-v1-manual-2026';
const BG_FREE_MONITOR_LIMIT = 3;

function bgMarketApi() {
  return (typeof self !== 'undefined' && self.DisciplineMarket) || null;
}

function bgNormalizeSymbol(raw) {
  const m = bgMarketApi();
  if (m && m.normalizeSymbol) return m.normalizeSymbol(raw);
  return String(raw || '').trim().toUpperCase();
}

function bgIsFetchable(symbol) {
  const m = bgMarketApi();
  if (m && m.isValidSymbol) return m.isValidSymbol(symbol);
  return /^[A-Z0-9.^]{1,12}$/.test(String(symbol || ''));
}

function bgDetectMarket(symbol) {
  const m = bgMarketApi();
  if (m && m.detectMarket) return m.detectMarket(symbol);
  return 'us';
}

function bgShouldStooq(symbol) {
  const m = bgMarketApi();
  if (!m || !m.getPack) return true;
  const pack = m.getPack(m.detectMarket(symbol));
  return !!(pack && pack.features && pack.features.stooqFallback);
}

function ensureAlarms() {
  chrome.alarms.create('realtimeStockUpdate', { periodInMinutes: 1 });
  chrome.alarms.create('stockThresholdCheck', { periodInMinutes: 5 });
  chrome.alarms.create('keepAlive', { periodInMinutes: 4 });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarms();
  cleanCorruptDisciplineAlerts();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarms();
  cleanCorruptDisciplineAlerts();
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

/** Free：后台只服务前 N 只（按市场分别计）；超限时落库裁剪，与页面轮询一致 */
async function getMonitoredListForBackground() {
  const data = await storageGet(['monitoredStocks'], 'sync');
  let list = Array.isArray(data.monitoredStocks) ? data.monitoredStocks : [];
  let dirty = false;
  list = list.map((s) => {
    const sym = bgNormalizeSymbol(s.symbol);
    const row = Object.assign({}, s, { symbol: sym });
    if (!row.market) {
      row.market = bgDetectMarket(sym);
      dirty = true;
    }
    return row;
  }).filter((s) => bgIsFetchable(s.symbol));

  const pro = await isProInBackground();
  if (!pro) {
    const byMarket = { us: [], cn: [] };
    list.forEach((s) => {
      const m = s.market === 'cn' ? 'cn' : 'us';
      byMarket[m].push(s);
    });
    const capped = [];
    ['us', 'cn'].forEach((m) => {
      if (byMarket[m].length > BG_FREE_MONITOR_LIMIT) {
        dirty = true;
        capped.push.apply(capped, byMarket[m].slice(0, BG_FREE_MONITOR_LIMIT));
      } else {
        capped.push.apply(capped, byMarket[m]);
      }
    });
    list = capped;
  }
  if (dirty) {
    await storageSet({ monitoredStocks: list }, 'sync');
  }
  return list;
}

function toYahooSymbol(symbol) {
  const m = bgMarketApi();
  if (m && m.toYahooQuoteSymbol) return m.toYahooQuoteSymbol(symbol);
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

async function fetchCnMainlandQuoteInSw(symbol) {
  const m = bgMarketApi();
  if (!m || m.detectMarket(symbol) !== 'cn') return null;

  try {
    const code = m.toTencentQuoteCode && m.toTencentQuoteCode(symbol);
    if (code) {
      const url = `https://qt.gtimg.cn/q=${encodeURIComponent(code)}`;
      const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
      if (resp.ok) {
        const text = await resp.text();
        const q = m.parseTencentQuoteText(text);
        if (q && q.price > 0) return q;
      }
    }
  } catch (e) { /* try eastmoney */ }

  try {
    const secid = m.toEastmoneySecId && m.toEastmoneySecId(symbol);
    if (secid) {
      const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f60,f170,f57,f58`;
      const data = await fetchJsonQuiet(url);
      const q = m.parseEastmoneyPushQuote(data);
      if (q && q.price > 0) return q;
    }
  } catch (e) { /* ignore */ }

  return null;
}

async function fetchQuoteInSw(symbol) {
  const m = bgMarketApi();
  const isCn = m && m.detectMarket(symbol) === 'cn';

  if (isCn) {
    try {
      const cn = await fetchCnMainlandQuoteInSw(symbol);
      if (cn && cn.price > 0) return cn;
    } catch (e) { /* fall through */ }
  }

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

  if (!isCn) {
    try {
      const cn = await fetchCnMainlandQuoteInSw(symbol);
      if (cn && cn.price > 0) return cn;
    } catch (e) { /* ignore */ }
  }

  if (!bgShouldStooq(symbol)) return null;
  try {
    return await fetchStooqPrice(symbol);
  } catch (e) {
    return null;
  }
}

function stripHtmlLite(s) {
  return String(s || '')
    .replace(/<\/?em>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItemTitles(xml, limit) {
  const max = Math.max(1, Number(limit) || 8);
  const items = [];
  const re = /<item[\s\S]*?<\/item>/gi;
  const blocks = String(xml || '').match(re) || [];
  for (const block of blocks) {
    if (items.length >= max) break;
    const titleM = block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>|<title>([\s\S]*?)<\/title>/i);
    const linkM = block.match(/<link>([\s\S]*?)<\/link>/i);
    const pubM = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const title = stripHtmlLite((titleM && (titleM[1] || titleM[2])) || '');
    if (!title) continue;
    items.push({
      title,
      link: stripHtmlLite((linkM && linkM[1]) || ''),
      published: stripHtmlLite((pubM && pubM[1]) || ''),
      source: 'rss'
    });
  }
  return items;
}

async function fetchEastmoneyNews(keyword, limit) {
  const max = Math.max(1, Math.min(12, Number(limit) || 8));
  const param = {
    uid: '',
    keyword: String(keyword || '').trim(),
    type: ['cmsArticleWebOld'],
    client: 'web',
    clientType: 'web',
    clientVersion: 'curr',
    param: {
      cmsArticleWebOld: {
        searchScope: 'default',
        sort: 'default',
        pageIndex: 1,
        pageSize: max
      }
    }
  };
  if (!param.keyword) return [];
  const url = `https://search-api-web.eastmoney.com/search/jsonp?cb=jQuery&param=${encodeURIComponent(JSON.stringify(param))}`;
  const text = await (await fetch(url, { credentials: 'omit', cache: 'no-store' })).text();
  const m = text.match(/jQuery\(([\s\S]*)\)\s*$/);
  const json = JSON.parse(m ? m[1] : text);
  const rows = (json && json.result && json.result.cmsArticleWebOld) || [];
  return rows.slice(0, max).map((row) => ({
    title: stripHtmlLite(row.title),
    summary: stripHtmlLite(row.content).slice(0, 180),
    published: stripHtmlLite(row.date),
    media: stripHtmlLite(row.mediaName),
    link: stripHtmlLite(row.url),
    source: 'eastmoney'
  })).filter((x) => x.title);
}

async function fetchYahooSearchNews(query, limit) {
  const max = Math.max(1, Math.min(12, Number(limit) || 8));
  const q = String(query || '').trim();
  if (!q) return [];
  const path = `/v1/finance/search?q=${encodeURIComponent(q)}&lang=en-US&region=US&quotesCount=1&newsCount=${max}`;
  const urls = [
    `https://query1.finance.yahoo.com${path}`,
    `https://query2.finance.yahoo.com${path}`,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://query1.finance.yahoo.com${path}`)}`
  ];
  for (const url of urls) {
    try {
      const data = await fetchJsonQuiet(url);
      const news = (data && data.news) || [];
      if (!news.length) continue;
      return news.slice(0, max).map((n) => ({
        title: stripHtmlLite(n.title),
        summary: stripHtmlLite(n.summary || n.publisher || '').slice(0, 180),
        published: n.providerPublishTime
          ? new Date(Number(n.providerPublishTime) * 1000).toISOString().slice(0, 16).replace('T', ' ')
          : '',
        media: stripHtmlLite(n.publisher),
        link: stripHtmlLite(n.link),
        source: 'yahoo'
      })).filter((x) => x.title);
    } catch (e) {
      // try next
    }
  }
  return [];
}

async function fetchYahooHeadlineRss(symbol, limit) {
  const sym = toYahooSymbol(symbol);
  if (!sym) return [];
  const feed = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(sym)}&region=US&lang=en-US`;
  const urls = [
    feed,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(feed)}`
  ];
  for (const url of urls) {
    try {
      const resp = await fetch(url, { credentials: 'omit', cache: 'no-store' });
      if (!resp.ok) continue;
      const xml = await resp.text();
      const items = parseRssItemTitles(xml, limit).map((x) => Object.assign({}, x, { source: 'yahoo-rss' }));
      if (items.length) return items;
    } catch (e) {
      // try next
    }
  }
  return [];
}

/**
 * 公开市场上下文：近价 + 新闻标题（东方财富优先，Yahoo 兜底）
 * @param {{ symbols?: string[], query?: string }} opts
 */
async function fetchMarketContextInSw(opts) {
  const o = opts || {};
  const symbols = (Array.isArray(o.symbols) ? o.symbols : [])
    .map((s) => String(s || '').trim().toUpperCase())
    .filter((s) => /^[A-Z][A-Z0-9.^]{0,11}$/.test(s))
    .slice(0, 3);
  const query = String(o.query || symbols[0] || '').trim().slice(0, 80);
  const quotes = [];
  for (const sym of symbols) {
    try {
      const q = await fetchQuoteInSw(sym);
      if (q && q.price != null) {
        quotes.push({
          symbol: sym,
          price: q.price,
          previousClose: q.previousClose,
          dayChangePct: q.dayChangePct == null ? null : Number(Number(q.dayChangePct).toFixed(2))
        });
      }
    } catch (e) {
      // ignore
    }
  }

  const news = [];
  const seen = new Set();
  const pushAll = (arr) => {
    (arr || []).forEach((item) => {
      const key = String(item.title || '').toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      news.push(item);
    });
  };

  const searchKeys = [];
  if (query) searchKeys.push(query);
  symbols.forEach((s) => {
    searchKeys.push(s);
    searchKeys.push(`${s} 下跌`);
    if (/^(VOO|SPY|IVV|QQQ|VTI)$/.test(s)) {
      searchKeys.push('标普500', '美股 下跌', '美股行情');
    }
  });
  if (!searchKeys.length && query) searchKeys.push(query);

  for (const key of searchKeys.slice(0, 4)) {
    if (news.length >= 10) break;
    try {
      pushAll(await fetchEastmoneyNews(key, 6));
    } catch (e) {
      // ignore
    }
  }
  if (news.length < 4 && symbols[0]) {
    try {
      pushAll(await fetchYahooSearchNews(symbols[0], 8));
    } catch (e) {
      // ignore
    }
    try {
      pushAll(await fetchYahooHeadlineRss(symbols[0], 8));
    } catch (e) {
      // ignore
    }
  }
  if (news.length < 3 && query && query !== symbols[0]) {
    try {
      pushAll(await fetchYahooSearchNews(query, 6));
    } catch (e) {
      // ignore
    }
  }

  return {
    ok: true,
    fetchedAt: new Date().toISOString(),
    symbols,
    query,
    quotes,
    news: news.slice(0, 10)
  };
}

async function fetchPriceInSw(symbol) {
  const q = await fetchQuoteInSw(symbol);
  return q && q.price ? q.price : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function appendDisciplinePriceAlert(record) {
  // 防守：拒绝无效/空记录（如未解析的 Promise）
  if (!record || typeof record !== 'object' || !record.id || !record.title) {
    console.warn('BG: appendDisciplinePriceAlert dropped invalid record', record);
    return;
  }
  const data = await storageGet(['disciplineAlerts'], 'local');
  const rawList = Array.isArray(data.disciplineAlerts) ? data.disciplineAlerts : [];
  // 清理历史遗留的无效条目（如旧版 Promise 未解析写入的空对象）
  const list = rawList.filter((a) => a && typeof a === 'object' && a.id && a.title);
  list.unshift(record);
  await storageSet({ disciplineAlerts: list.slice(0, 200) }, 'local');
  // 如果有无效条目被丢弃，说明写回时已自动清理
  if (list.length - 1 < rawList.length) {
    const dropped = rawList.length - (list.length - 1);
    console.warn('BG: cleaned ' + dropped + ' invalid disciplineAlert entries from storage');
  }
}

/** 启动时清理历史遗留的无效告警条目（如旧版 Promise 未解析产生的空对象） */
async function cleanCorruptDisciplineAlerts() {
  try {
    const data = await storageGet(['disciplineAlerts'], 'local');
    const rawList = Array.isArray(data.disciplineAlerts) ? data.disciplineAlerts : [];
    const cleaned = rawList.filter((a) => a && typeof a === 'object' && a.id && a.title);
    if (cleaned.length < rawList.length) {
      await storageSet({ disciplineAlerts: cleaned }, 'local');
      console.warn('BG: startup cleanup removed ' + (rawList.length - cleaned.length) + ' invalid disciplineAlert entries');
    }
  } catch (e) {
    // 静默忽略
  }
}

function hasOpenDisciplinePosition(positions, symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  const pos = positions && positions[sym];
  return !!(pos && Number(pos.positionPct) > 0);
}

function buildPriceMonitorAlertBase(stock, kind, pct, threshold, options) {
  const opts = options || {};
  const hasPosition = !!opts.hasPosition;
  const sym = String(stock.symbol || '').trim().toUpperCase();
  const abs = Math.abs(Number(pct) || 0);
  const isUp = Number(pct) >= 0;
  const level = abs >= Number(threshold) * 1.5 ? 'critical' : 'warning';
  const isDaily = kind === 'dayUp' || kind === 'dayDn';
  const isCost = kind === 'costUp' || kind === 'costDn';
  let title = '';
  let ruleId = '';
  let message = '';

  let decisionFork = null;
  if (kind === 'dayUp') {
    ruleId = 'dailyMoveUp';
    title = hasPosition
      ? `${sym} 当日波动触及上涨阈值`
      : `${sym} 监控标的当日上涨触及阈值`;
    message = hasPosition
      ? `${sym} 相对昨收约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。请复盘是否按计划减仓/止盈，勿情绪化追涨加仓。`
      : `${sym} 相对昨收约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。当前模拟持仓中无此标的，此为价格监控提醒，非持仓告警。`;
    decisionFork = 'takeProfit_or_holdPlan';
  } else if (kind === 'dayDn') {
    ruleId = 'dailyMoveDown';
    title = hasPosition
      ? `${sym} 当日波动触及下跌阈值`
      : `${sym} 监控标的当日下跌触及阈值`;
    message = hasPosition
      ? `${sym} 相对昨收约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。请对照计划二选一复盘：①「越跌越买/定投加仓」且未破门禁；②止损/减仓离场并到执行页落账。勿报复性交易。`
      : `${sym} 相对昨收约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。当前模拟持仓中无此标的，此为价格监控提醒，非持仓告警。`;
    decisionFork = 'dipBuy_or_stopExit';
  } else if (kind === 'dcaRemind') {
    ruleId = 'dcaRemind';
    title = `${sym} 定投提醒：现价触及下跌阈值`;
    message = hasPosition
      ? `${sym} 相对参考价约 -${abs.toFixed(1)}%（下跌阈值 ${threshold}%）。若在定投/逢低计划内，可走「计划 → 预检 → 落账」执行定额；勿情绪化加倍。本提醒不自动下单。`
      : `${sym} 监控现价下跌约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。若你按定投节奏关注此标的，可打开计划页评估是否执行；当前模拟持仓中无仓，仅提醒不构成买卖建议。`;
    decisionFork = 'dca_or_wait';
  } else if (kind === 'costUp') {
    ruleId = 'priceUpperBreach';
    title = hasPosition
      ? `${sym} 相对成本触及上涨阈值`
      : `${sym} 监控标的相对成本触及上涨阈值`;
    message = hasPosition
      ? `${sym} 相对成本约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。建议复盘：按计划止盈落账，或继续持有但确认仓位上限。`
      : `${sym} 相对监控成本约 +${abs.toFixed(1)}%（阈值 ${threshold}%）。当前模拟持仓中无此标的，此为价格监控提醒。`;
    decisionFork = 'takeProfit_or_holdPlan';
  } else {
    ruleId = 'priceLowerBreach';
    title = hasPosition
      ? `${sym} 相对成本触及下跌阈值`
      : `${sym} 监控标的相对成本触及下跌阈值`;
    message = hasPosition
      ? `${sym} 相对成本约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。决策分叉：①计划内「越跌越买」且情绪/仓位仍合规；②触及止损参考 → 减仓离场并落账。不要口头决定。`
      : `${sym} 相对监控成本约 -${abs.toFixed(1)}%（阈值 ${threshold}%）。当前模拟持仓中无此标的，此为价格监控提醒。`;
    decisionFork = 'dipBuy_or_stopExit';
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
    direction: isUp ? 'up' : 'down',
    decisionFork,
    hasPosition: !!hasPosition
  };
}

async function enrichPriceMonitorAlertWithFork(alert, stock) {
  const engine = typeof DisciplineEngine !== 'undefined'
    ? DisciplineEngine
    : (typeof self !== 'undefined' ? self.DisciplineEngine : null);
  if (!engine || typeof engine.analyzePriceDecisionFork !== 'function') {
    return alert;
  }
  if (!alert.hasPosition) {
    return alert;
  }
  // 定投提醒：不走止损分叉文案，避免与「核心仓定投」意图冲突
  if (alert.kind === 'dcaRemind') {
    alert.forkAnalysis = {
      label: '定投节奏提醒',
      recommendation: 'dipBuy',
      preferredDirection: 'buy',
      preferredMotive: 'dip',
      reasons: ['标为长期/定投核心仓', '现价触及下跌阈值', '请按计划定额执行，勿加倍报复']
    };
    alert.decisionFork = 'dca_or_wait';
    return alert;
  }
  try {
    const data = await storageGet(
      ['disciplinePlans', 'disciplineRules', 'disciplinePositions'],
      'local'
    );
    const sym = String(alert.symbol || '').trim().toUpperCase();
    const pos = (data.disciplinePositions || {})[sym];
    const avgCost = (pos && pos.avgCost != null)
      ? Number(pos.avgCost)
      : (Number(stock.costPrice) || Number(alert.costPrice) || null);
    const analysis = engine.analyzePriceDecisionFork({
      symbol: sym,
      kind: alert.kind,
      pct: alert.pct,
      currentPrice: alert.currentPrice,
      avgCost,
      costPrice: alert.costPrice,
      plans: data.disciplinePlans || [],
      rules: data.disciplineRules || {}
    });
    const reasonText = (analysis.reasons || []).join('；');
    alert.forkAnalysis = analysis;
    alert.decisionFork = analysis.recommendation === 'dipBuy'
      ? 'dipBuy_or_stopExit'
      : (analysis.recommendation === 'stopExit'
        ? 'dipBuy_or_stopExit'
        : (analysis.recommendation === 'takeProfit' || analysis.recommendation === 'holdPlan'
          ? 'takeProfit_or_holdPlan'
          : alert.decisionFork));
    if (analysis.label) {
      alert.message = `${alert.message} 【分析】${analysis.label}。${reasonText}`;
    }
  } catch (e) {
    console.warn('BG: fork analysis failed', e);
  }
  return alert;
}

async function buildPriceMonitorAlert(stock, kind, pct, threshold, options) {
  const base = buildPriceMonitorAlertBase(stock, kind, pct, threshold, options);
  return enrichPriceMonitorAlertWithFork(base, stock);
}

async function emitPriceThresholdEvent(alert) {
  // 防守：确保 alert 是已解析的对象（非 Promise / 非空）
  if (!alert || typeof alert !== 'object' || !alert.id) {
    console.warn('BG: emitPriceThresholdEvent received invalid alert', alert);
    return;
  }
  await appendDisciplinePriceAlert(alert);
  const forkLabel = alert.forkAnalysis && alert.forkAnalysis.label
    ? `（${alert.forkAnalysis.label}）`
    : '';
  const toast = alert.kind === 'dcaRemind'
    ? `${alert.title}：若在定投计划内，打开扩展走预检后落账（非自动下单）。`
    : `${alert.title}${forkLabel}：请打开「告警」对照计划后落账；可点 AI 建议。`;
  notifySafe(toast, alert.kind === 'dcaRemind' ? '定投提醒' : '价格监控');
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

let _checkThresholdsRunning = false;

async function checkThresholdsInBackground() {
  // 防并发：同一时刻只跑一次阈值检查，避免重复告警与状态竞争
  if (_checkThresholdsRunning) return;
  _checkThresholdsRunning = true;
  try {
  const list = await getMonitoredListForBackground();
  const posData = await storageGet(['disciplinePositions'], 'local');
  const positions = posData.disciplinePositions || {};
  const rawState = (await storageGet(['bgAlertSent'], 'local')).bgAlertSent || {};
  const alertState = Object.assign({}, rawState);

  function calendarDayKey(ts) {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function readMeta(key) {
    const v = alertState[key];
    if (v == null) return { t: 0, inBreach: false, dayKey: '' };
    if (typeof v === 'number') return { t: v, inBreach: true, dayKey: calendarDayKey(v) };
    return {
      t: Number(v.t) || 0,
      inBreach: !!v.inBreach,
      dayKey: String(v.dayKey || '')
    };
  }

  function writeMeta(key, patch) {
    const prev = readMeta(key);
    alertState[key] = {
      t: patch.t != null ? patch.t : prev.t,
      inBreach: patch.inBreach != null ? patch.inBreach : prev.inBreach,
      dayKey: patch.dayKey != null ? patch.dayKey : prev.dayKey
    };
  }

  /** 常见大盘/行业 ETF：未显式设置时默认按长期核心仓处理 */
  const CORE_ETF = {
    SPY: 1, VOO: 1, IVV: 1, VTI: 1, QQQ: 1, DIA: 1, IWM: 1,
    VEA: 1, VWO: 1, VXUS: 1, EFA: 1, EEM: 1,
    AGG: 1, BND: 1, TLT: 1, IEF: 1,
    XLK: 1, XLV: 1, XLF: 1, XLE: 1, XLI: 1, XLY: 1, XLP: 1, XLU: 1, XLB: 1, XLRE: 1, XLC: 1,
    SCHD: 1, VIG: 1, VYM: 1, VT: 1
  };

  function resolveHoldMode(stock) {
    if (stock.holdMode === 'core' || stock.holdMode === 'active') return stock.holdMode;
    const s = String(stock.symbol || '').trim().toUpperCase();
    return CORE_ETF[s] ? 'core' : 'active';
  }

  for (const stock of list) {
    const sym = String(stock.symbol || '').trim().toUpperCase();
    const cost = Number(stock.costPrice);
    const price = Number(stock.currentPrice);
    const upper = Number(stock.upperThreshold);
    const lower = Number(stock.lowerThreshold);
    if (!(price > 0) || !(upper > 0) || !(lower > 0)) continue;
    const holdMode = resolveHoldMode(stock);
    const today = calendarDayKey();
    const hasPosition = hasOpenDisciplinePosition(positions, sym);
    // 落账自动加入的监控，在模拟持仓已清零后不再告警（避免误以为仍持仓）
    if (stock.source === 'discipline' && !hasPosition) continue;
    const alertOpts = { hasPosition };

    // 1) 当日波动（相对昨收）— 自然日最多提醒一次（涨/跌方向分开）
    let dayPct = stock.dayChangePct != null ? Number(stock.dayChangePct) : null;
    if ((dayPct == null || isNaN(dayPct)) && Number(stock.previousClose) > 0) {
      dayPct = ((price - Number(stock.previousClose)) / Number(stock.previousClose)) * 100;
    }
    if (dayPct != null && !isNaN(dayPct)) {
      if (dayPct >= upper) {
        const key = `${sym}|dayUp|${upper}`;
        const meta = readMeta(key);
        if (meta.dayKey !== today) {
          const alertUp = await buildPriceMonitorAlert(stock, 'dayUp', dayPct, upper, alertOpts);
          await emitPriceThresholdEvent(alertUp);
          writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
        }
      } else if (dayPct <= -lower) {
        if (holdMode === 'core') {
          // 长期/定投核心仓：下跌阈值 → 定投提醒（每日一次），不用止损口吻
          const key = `${sym}|dcaRemind|${lower}`;
          const meta = readMeta(key);
          if (meta.dayKey !== today) {
            const alertDcaDay = await buildPriceMonitorAlert(stock, 'dcaRemind', dayPct, lower, alertOpts);
            await emitPriceThresholdEvent(alertDcaDay);
            writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
          }
        } else {
          const key = `${sym}|dayDn|${lower}`;
          const meta = readMeta(key);
          if (meta.dayKey !== today) {
            const alertDn = await buildPriceMonitorAlert(stock, 'dayDn', dayPct, lower, alertOpts);
            await emitPriceThresholdEvent(alertDn);
            writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
          }
        }
      }
    }

    // 2) 相对成本盈亏
    // 长期/定投核心仓：不用成本涨跌刷止盈止损；若当日未因「日跌」提醒过，成本跌破阈值也可发一次定投提醒
    if (holdMode === 'core') {
      if (cost > 0) {
        const pnl = ((price - cost) / cost) * 100;
        if (pnl <= -lower) {
          const key = `${sym}|dcaRemind|${lower}`;
          const meta = readMeta(key);
          if (meta.dayKey !== today) {
            const alertDcaCost = await buildPriceMonitorAlert(stock, 'dcaRemind', pnl, lower, alertOpts);
            await emitPriceThresholdEvent(alertDcaCost);
            writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
          }
        }
      }
      continue;
    }
    if (!(cost > 0)) continue;

    const pnl = ((price - cost) / cost) * 100;
    if (pnl >= upper) {
      const key = `${sym}|costUp|${upper}`;
      const meta = readMeta(key);
      if (!meta.inBreach) {
        const alertCostUp = await buildPriceMonitorAlert(stock, 'costUp', pnl, upper, alertOpts);
        await emitPriceThresholdEvent(alertCostUp);
        writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
      }
    } else {
      const key = `${sym}|costUp|${upper}`;
      const meta = readMeta(key);
      if (meta.inBreach) writeMeta(key, { inBreach: false });
    }

    if (pnl <= -lower) {
      const key = `${sym}|costDn|${lower}`;
      const meta = readMeta(key);
      if (!meta.inBreach) {
        const alertCostDn = await buildPriceMonitorAlert(stock, 'costDn', pnl, lower, alertOpts);
        await emitPriceThresholdEvent(alertCostDn);
        writeMeta(key, { t: Date.now(), inBreach: true, dayKey: today });
      }
    } else {
      const key = `${sym}|costDn|${lower}`;
      const meta = readMeta(key);
      if (meta.inBreach) writeMeta(key, { inBreach: false });
    }
  }
  await storageSet({ bgAlertSent: alertState }, 'local');
  } finally {
    _checkThresholdsRunning = false;
  }
}

function notifySafe(message, title) {
  const text = String(message || '').slice(0, 180).replace(/[<>]/g, '');
  if (!text) return;
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icon128.png',
    title: title || '价格监控',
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
  if (request && request.type === 'fetchMarketContext') {
    fetchMarketContextInSw({
      symbols: request.symbols,
      query: request.query
    }).then((ctx) => sendResponse(ctx || { ok: false, quotes: [], news: [] }))
      .catch((err) => sendResponse({
        ok: false,
        error: err && err.message ? err.message : String(err),
        quotes: [],
        news: []
      }));
    return true;
  }
  if (request && request.type === 'fetchCommunityConfig' && request.url) {
    fetch(request.url, { cache: 'no-store' })
      .then((resp) => {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      })
      .then((json) => sendResponse({ ok: true, data: json }))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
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
cleanCorruptDisciplineAlerts();

/** 不再强制接管新标签页：点击工具栏图标打开工作台 */
chrome.action.onClicked.addListener(() => {
  const url = chrome.runtime.getURL('newtab.html');
  chrome.tabs.create({ url }).catch(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (tab && tab.id != null) {
        chrome.tabs.update(tab.id, { url });
      }
    });
  });
});
