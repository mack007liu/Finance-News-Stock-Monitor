// 纪律检测：标的所属市场（美股 / 沪深 ETF）
// 与 disciplineTime.js 配合：CN 用 Asia/Shanghai，US 用 America/New_York
// M0–M3：市场包配置 + activeMarket 持久化 + 校验/报价适配

const DISCIPLINE_MARKET_US = 'us';
const DISCIPLINE_MARKET_CN = 'cn';
const ACTIVE_MARKET_KEY = 'activeMarket';

/** 沪市 ETF 常见前缀 */
const CN_SH_ETF_PREFIXES = ['510', '511', '512', '513', '515', '516', '517', '518', '560', '561', '562', '588'];
/** 深市 ETF 常见前缀 */
const CN_SZ_ETF_PREFIXES = ['159', '161', '162', '164'];

const US_CORE_ETF = {
  SPY: 1, VOO: 1, IVV: 1, VTI: 1, QQQ: 1, DIA: 1, IWM: 1,
  VEA: 1, VWO: 1, VXUS: 1, EFA: 1, EEM: 1,
  AGG: 1, BND: 1, TLT: 1, IEF: 1,
  XLK: 1, XLV: 1, XLF: 1, XLE: 1, XLI: 1, XLY: 1, XLP: 1, XLU: 1, XLB: 1, XLRE: 1, XLC: 1,
  SCHD: 1, VIG: 1, VYM: 1, VT: 1
};

const CN_CORE_ETF = {
  '510050': 1, '510300': 1, '510500': 1, '510880': 1,
  '512100': 1, '588000': 1, '588080': 1,
  '159915': 1, '159919': 1, '159922': 1, '159949': 1, '159601': 1
};

/** @type {Record<string, object>} */
const MARKET_PACKS = {
  us: {
    id: DISCIPLINE_MARKET_US,
    label: '美股',
    title: '美股纪律执行器',
    subtitle: '先计划 → 预检门禁 → 再落账。本地手动记账，非券商同步。',
    executorTagline: '美股模块：计划门禁落账；critical 默认硬拦截。',
    currency: '$',
    currencyName: 'USD',
    symbolPlaceholder: '如 AAPL',
    planSymbolPlaceholder: 'AAPL',
    monitorPlaceholder: '代码，如 AAPL / VOO',
    costPlaceholder: '成本价 ($)',
    costEditLabel: '成本价 $（可空）',
    sessionLabel: '市场时段（美东，可手动修正）',
    sessionOptions: [
      { value: 'regular', label: '盘中' },
      { value: 'preMarket', label: '盘前' },
      { value: 'afterHours', label: '盘后' }
    ],
    statusOpen: '美东盘中 · 价格刷新中',
    statusClosed: '美东休市 · 价格低频刷新',
    coreHint: '长期/定投核心仓（如 VOO：下跌达阈值 → 定投提醒）',
    sectorLabel: '行业分类（未知代码需手动选择）',
    sectorOptions: [
      '科技', '医疗', '金融', '能源', '消费', '工业', '通讯', '公用事业', '房地产', '原材料', '其他'
    ],
    afterHoursRuleLabel: '盘前盘后仓位预警 %',
    features: {
      pdt: true,
      washSale: true,
      preMarket: true,
      stooqFallback: true,
      afterHoursSize: true
    },
    coreEtfs: US_CORE_ETF
  },
  cn: {
    id: DISCIPLINE_MARKET_CN,
    label: '沪深',
    title: '沪深 ETF 纪律执行器',
    subtitle: '先计划 → 预检门禁 → 再落账。面向沪深 ETF，本地记账，非券商同步。',
    executorTagline: '沪深 ETF 模块：计划门禁落账；无 PDT / Wash Sale；critical 默认硬拦截。',
    currency: '¥',
    currencyName: 'CNY',
    symbolPlaceholder: '如 510300',
    planSymbolPlaceholder: '510300',
    monitorPlaceholder: '代码，如 510300 / 159915',
    costPlaceholder: '成本价 (¥)',
    costEditLabel: '成本价 ¥（可空）',
    sessionLabel: '市场时段（北京时间，可手动修正）',
    sessionOptions: [
      { value: 'regular', label: '盘中（含午休按盘中）' },
      { value: 'afterHours', label: '盘后' }
    ],
    statusOpen: '沪深盘中 · 价格刷新中',
    statusClosed: '沪深休市 · 价格低频刷新',
    coreHint: '长期/定投核心仓（如 510300：下跌达阈值 → 定投提醒）',
    sectorLabel: 'ETF 主题（未知代码需手动选择）',
    sectorOptions: [
      '宽基·上证50', '宽基·沪深300', '宽基·中证500', '宽基·中证1000',
      '宽基·科创50', '宽基·创业板', '宽基·创业板50', '宽基·MSCI A50',
      '行业·半导体', '行业·消费', '行业·券商', '行业·传媒', '行业·医药',
      '主题·新能源', '主题·光伏', '主题·游戏',
      '策略·红利', '跨境·中概', '跨境·纳指', '跨境·标普', '其他'
    ],
    afterHoursRuleLabel: '盘后仓位预警 %',
    features: {
      pdt: false,
      washSale: false,
      preMarket: false,
      stooqFallback: false,
      afterHoursSize: true
    },
    coreEtfs: CN_CORE_ETF
  }
};

/** @type {'us'|'cn'} */
let _activeMarketCache = DISCIPLINE_MARKET_US;

/**
 * 归一化代码：去后缀、大写、纯数字补零
 * @param {string} raw
 * @returns {string}
 */
function normalizeDisciplineSymbol(raw) {
  let s = String(raw || '').trim().toUpperCase();
  s = s.replace(/\.(SS|SZ|SH)$/i, '');
  if (/^\d{1,6}$/.test(s)) return s.padStart(6, '0');
  return s;
}

/**
 * @param {string} symbol
 * @returns {boolean}
 */
function isCnEtfSymbol(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (!/^\d{6}$/.test(sym)) return false;
  const pre3 = sym.slice(0, 3);
  return CN_SH_ETF_PREFIXES.indexOf(pre3) >= 0 || CN_SZ_ETF_PREFIXES.indexOf(pre3) >= 0;
}

/**
 * @param {string} symbol
 * @returns {'us'|'cn'}
 */
function detectDisciplineMarket(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (isCnEtfSymbol(sym)) return DISCIPLINE_MARKET_CN;
  if (/^\d{6}$/.test(sym)) return DISCIPLINE_MARKET_CN;
  return DISCIPLINE_MARKET_US;
}

/**
 * @param {'us'|'cn'|string} market
 * @returns {'us'|'cn'}
 */
function normalizeMarketId(market) {
  return market === DISCIPLINE_MARKET_CN ? DISCIPLINE_MARKET_CN : DISCIPLINE_MARKET_US;
}

/**
 * 纪律模块可接受的代码（美股 ticker + 沪深 ETF）
 * @param {string} symbol
 * @returns {boolean}
 */
function isValidDisciplineSymbol(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (/^\d{6}$/.test(sym)) return isCnEtfSymbol(sym);
  return /^[A-Z0-9.^]{1,12}$/.test(sym);
}

/**
 * 当前市场下是否可录入该代码（严格分市场，避免混列表）
 * @param {string} symbol
 * @param {'us'|'cn'|string} market
 * @returns {boolean}
 */
function isValidSymbolForMarket(symbol, market) {
  const sym = normalizeDisciplineSymbol(symbol);
  const m = normalizeMarketId(market);
  if (m === DISCIPLINE_MARKET_CN) return isCnEtfSymbol(sym);
  if (/^\d{6}$/.test(sym)) return false;
  return /^[A-Z0-9.^]{1,12}$/.test(sym);
}

/**
 * Yahoo Finance 后缀
 * @param {string} symbol
 * @returns {string}
 */
function toYahooQuoteSymbol(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (!/^\d{6}$/.test(sym)) {
    return sym.replace(/\./g, '-');
  }
  const pre3 = sym.slice(0, 3);
  if (CN_SH_ETF_PREFIXES.indexOf(pre3) >= 0 || pre3 === '588') return `${sym}.SS`;
  if (CN_SZ_ETF_PREFIXES.indexOf(pre3) >= 0) return `${sym}.SZ`;
  return `${sym}.SS`;
}

/**
 * @param {string} symbol
 * @returns {'$'|'¥'}
 */
function disciplineCurrencySymbol(symbol) {
  return detectDisciplineMarket(symbol) === DISCIPLINE_MARKET_CN ? '¥' : '$';
}

/**
 * @param {'us'|'cn'|string} market
 * @returns {object}
 */
function getMarketPack(market) {
  const m = normalizeMarketId(market);
  return MARKET_PACKS[m] || MARKET_PACKS.us;
}

/**
 * 记录上的 market；缺省则按代码推断
 * @param {object|string|null} recordOrSymbol
 * @returns {'us'|'cn'}
 */
function resolveRecordMarket(recordOrSymbol) {
  if (recordOrSymbol && typeof recordOrSymbol === 'object') {
    if (recordOrSymbol.market === DISCIPLINE_MARKET_CN || recordOrSymbol.market === DISCIPLINE_MARKET_US) {
      return recordOrSymbol.market;
    }
    return detectDisciplineMarket(recordOrSymbol.symbol);
  }
  return detectDisciplineMarket(recordOrSymbol);
}

/**
 * @param {object|string|null} recordOrSymbol
 * @param {'us'|'cn'|string} market
 * @returns {boolean}
 */
function matchesMarket(recordOrSymbol, market) {
  return resolveRecordMarket(recordOrSymbol) === normalizeMarketId(market);
}

/**
 * @param {object[]} list
 * @param {'us'|'cn'|string} market
 * @returns {object[]}
 */
function filterRecordsByMarket(list, market) {
  const m = normalizeMarketId(market);
  return (list || []).filter((item) => matchesMarket(item, m));
}

/**
 * @param {object} positions
 * @param {'us'|'cn'|string} market
 * @returns {object}
 */
function filterPositionsByMarket(positions, market) {
  const m = normalizeMarketId(market);
  const out = {};
  Object.keys(positions || {}).forEach((k) => {
    const p = positions[k];
    if (!p) return;
    const row = Object.assign({}, p, { symbol: p.symbol || k });
    if (matchesMarket(row, m)) out[k] = p;
  });
  return out;
}

function getActiveMarketSync() {
  return normalizeMarketId(_activeMarketCache);
}

/**
 * @returns {Promise<'us'|'cn'>}
 */
function loadActiveMarket() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get([ACTIVE_MARKET_KEY], (data) => {
          _activeMarketCache = normalizeMarketId(data[ACTIVE_MARKET_KEY]);
          resolve(_activeMarketCache);
        });
        return;
      }
    } catch (e) { /* ignore */ }
    resolve(_activeMarketCache);
  });
}

/**
 * @param {'us'|'cn'|string} market
 * @returns {Promise<'us'|'cn'>}
 */
function setActiveMarket(market) {
  const m = normalizeMarketId(market);
  _activeMarketCache = m;
  return new Promise((resolve) => {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ [ACTIVE_MARKET_KEY]: m }, () => resolve(m));
        return;
      }
    } catch (e) { /* ignore */ }
    resolve(m);
  });
}

function isLikelyCoreEtfSymbol(symbol, market) {
  const sym = normalizeDisciplineSymbol(symbol);
  const pack = getMarketPack(market || detectDisciplineMarket(sym));
  return !!(pack.coreEtfs && pack.coreEtfs[sym]);
}

/** 股价金额统一保留 3 位小数（展示） */
const DISCIPLINE_PRICE_DECIMALS = 3;
const DISCIPLINE_PRICE_FACTOR = 1000;

function roundDisciplinePrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * DISCIPLINE_PRICE_FACTOR) / DISCIPLINE_PRICE_FACTOR;
}

function formatDisciplinePrice(n) {
  const v = roundDisciplinePrice(n);
  if (v == null) return '';
  return v.toFixed(DISCIPLINE_PRICE_DECIMALS);
}

/** 运行时注入：loadDisciplineCnEtfMeta() 填充 */
let _cnEtfMetaMap = null;

function setDisciplineCnEtfMeta(map) {
  _cnEtfMetaMap = map && typeof map === 'object' ? map : {};
}

/**
 * @param {string} symbol
 * @returns {{ fundSizeYi: number|null, indexMarketCapYi: number|null, theme: string|null, name: string|null }|null}
 */
function getDisciplineCnEtfMeta(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (!_cnEtfMetaMap || !_cnEtfMetaMap[sym]) return null;
  const m = _cnEtfMetaMap[sym];
  return {
    fundSizeYi: m.fundSizeYi != null ? Number(m.fundSizeYi) : null,
    indexMarketCapYi: m.indexMarketCapYi != null ? Number(m.indexMarketCapYi) : null,
    theme: m.theme || null,
    name: m.name || null
  };
}

/**
 * @returns {Promise<object>}
 */
async function loadDisciplineCnEtfMeta() {
  if (_cnEtfMetaMap) return _cnEtfMetaMap;
  try {
    const url = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL)
      ? chrome.runtime.getURL('cnEtfMeta.json')
      : 'cnEtfMeta.json';
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    _cnEtfMetaMap = await resp.json();
  } catch (err) {
    console.warn('Failed to load cnEtfMeta.json', err);
    _cnEtfMetaMap = {};
  }
  return _cnEtfMetaMap;
}

/**
 * 解析行业/主题：CN ETF 用跟踪主题，美股仍走 sectorMap
 * @param {string} symbol
 * @param {object} userSectorMap
 * @param {object} builtinSectorMap
 * @returns {{ sector: string, source: string }}
 */
function resolveDisciplineCnAwareSector(symbol, userSectorMap, builtinSectorMap) {
  const sym = normalizeDisciplineSymbol(symbol);
  const userMap = userSectorMap || {};
  const builtin = builtinSectorMap || {};
  if (userMap[sym]) return { sector: userMap[sym], source: 'user' };
  const cnMeta = getDisciplineCnEtfMeta(sym);
  if (cnMeta && cnMeta.theme) return { sector: cnMeta.theme, source: 'cnEtfMeta' };
  if (builtin[sym]) return { sector: builtin[sym], source: 'builtin' };
  return { sector: '其他', source: 'fallback' };
}

/**
 * 沪深 ETF → 腾讯行情代码 sh510300 / sz159915
 * @param {string} symbol
 * @returns {string|null}
 */
function toTencentQuoteCode(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (!/^\d{6}$/.test(sym)) return null;
  const pre3 = sym.slice(0, 3);
  if (CN_SZ_ETF_PREFIXES.indexOf(pre3) >= 0) return `sz${sym}`;
  return `sh${sym}`;
}

/**
 * 沪深 ETF → 东财 secid（沪 1.xxxxxx / 深 0.xxxxxx）
 * @param {string} symbol
 * @returns {string|null}
 */
function toEastmoneySecId(symbol) {
  const sym = normalizeDisciplineSymbol(symbol);
  if (!/^\d{6}$/.test(sym)) return null;
  const pre3 = sym.slice(0, 3);
  if (CN_SZ_ETF_PREFIXES.indexOf(pre3) >= 0) return `0.${sym}`;
  return `1.${sym}`;
}

/**
 * 解析腾讯 qt.gtimg.cn 文本
 * @param {string} text
 * @returns {{ price: number, previousClose: number|null, dayChangePct: number|null }|null}
 */
function parseTencentQuoteText(text) {
  const m = String(text || '').match(/="([^"]*)"/);
  if (!m || !m[1]) return null;
  const parts = m[1].split('~');
  // [3]=现价 [4]=昨收
  const price = Number(parts[3]);
  const previousClose = Number(parts[4]);
  if (!(price > 0)) return null;
  let dayChangePct = null;
  if (previousClose > 0) {
    dayChangePct = ((price - previousClose) / previousClose) * 100;
  }
  return {
    price,
    previousClose: previousClose > 0 ? previousClose : null,
    dayChangePct
  };
}

/**
 * 解析东财 push2 JSON
 * @param {object} data
 * @returns {{ price: number, previousClose: number|null, dayChangePct: number|null }|null}
 */
function parseEastmoneyPushQuote(data) {
  try {
    const d = data && data.data;
    if (!d) return null;
    // f43 最新价（多数标的为元*100）；f60 昨收同尺度
    let price = Number(d.f43);
    let previousClose = Number(d.f60);
    if (!(price > 0)) return null;
    // ETF 常见两位小数：若像整数放大 100 倍则还原
    if (price >= 100 && price === Math.round(price)) {
      price = price / 100;
      if (previousClose >= 100 && previousClose === Math.round(previousClose)) {
        previousClose = previousClose / 100;
      }
    }
    let dayChangePct = null;
    if (previousClose > 0) {
      dayChangePct = ((price - previousClose) / previousClose) * 100;
    } else if (d.f170 != null && !isNaN(Number(d.f170))) {
      dayChangePct = Number(d.f170);
    }
    return {
      price,
      previousClose: previousClose > 0 ? previousClose : null,
      dayChangePct
    };
  } catch (e) {
    return null;
  }
}

const DisciplineMarketApi = {
  MARKET_US: DISCIPLINE_MARKET_US,
  MARKET_CN: DISCIPLINE_MARKET_CN,
  ACTIVE_MARKET_KEY,
  MARKET_PACKS,
  normalizeSymbol: normalizeDisciplineSymbol,
  isCnEtfSymbol,
  detectMarket: detectDisciplineMarket,
  normalizeMarketId,
  isValidSymbol: isValidDisciplineSymbol,
  isValidSymbolForMarket,
  toYahooQuoteSymbol,
  toTencentQuoteCode,
  toEastmoneySecId,
  parseTencentQuoteText,
  parseEastmoneyPushQuote,
  currencySymbol: disciplineCurrencySymbol,
  getPack: getMarketPack,
  resolveRecordMarket,
  matchesMarket,
  filterRecordsByMarket,
  filterPositionsByMarket,
  getActiveMarketSync,
  loadActiveMarket,
  setActiveMarket,
  isLikelyCoreEtf: isLikelyCoreEtfSymbol,
  PRICE_DECIMALS: DISCIPLINE_PRICE_DECIMALS,
  roundPrice: roundDisciplinePrice,
  formatPrice: formatDisciplinePrice,
  setCnEtfMeta: setDisciplineCnEtfMeta,
  getCnEtfMeta: getDisciplineCnEtfMeta,
  loadCnEtfMeta: loadDisciplineCnEtfMeta,
  resolveCnAwareSector: resolveDisciplineCnAwareSector
};

if (typeof window !== 'undefined') {
  window.DisciplineMarket = DisciplineMarketApi;
}
if (typeof self !== 'undefined' && typeof window === 'undefined') {
  self.DisciplineMarket = DisciplineMarketApi;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = DisciplineMarketApi;
}
