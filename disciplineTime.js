// 纪律检测：市场时区工具（美股 America/New_York / 沪深 Asia/Shanghai）
// 注意：不要复用 newtab.js 里基于本地时区的 isMarketOpen()

const DISCIPLINE_NY_TZ = 'America/New_York';
const DISCIPLINE_CN_TZ = 'Asia/Shanghai';

/**
 * 获取指定时间戳在美东时区的年月日时分
 * @param {number} timestampMs
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, weekday: string }}
 */
function getDisciplineNyParts(timestampMs) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: DISCIPLINE_NY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short'
  });
  const parts = dtf.formatToParts(new Date(timestampMs));
  const map = {};
  parts.forEach((p) => {
    if (p.type !== 'literal') map[p.type] = p.value;
  });
  // hour12:false 下部分环境仍可能给出 "24"
  let hour = parseInt(map.hour, 10);
  if (hour === 24) hour = 0;
  return {
    year: parseInt(map.year, 10),
    month: parseInt(map.month, 10),
    day: parseInt(map.day, 10),
    hour,
    minute: parseInt(map.minute, 10),
    weekday: map.weekday
  };
}

/**
 * 美东日历日键，格式 YYYY-MM-DD
 * @param {number} timestampMs
 * @returns {string}
 */
function getDisciplineNyTradingDayKey(timestampMs) {
  const p = getDisciplineNyParts(timestampMs);
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}-${mm}-${dd}`;
}

/**
 * 美东日历日的 UTC 正午毫秒（仅用于日差计算，不代表真实开盘时刻）
 */
function getDisciplineNyDayUtcNoonMs(timestampMs) {
  const p = getDisciplineNyParts(timestampMs);
  return Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0);
}

/**
 * 两个时间戳之间的美东自然日差（b - a，可为负）
 */
function getDisciplineNyCalendarDaysBetween(aMs, bMs) {
  const a = getDisciplineNyDayUtcNoonMs(aMs);
  const b = getDisciplineNyDayUtcNoonMs(bMs);
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

/**
 * 是否在美东自然日窗口内（含边界），|days| <= windowDays
 */
function isWithinDisciplineNyCalendarDays(aMs, bMs, windowDays) {
  return Math.abs(getDisciplineNyCalendarDaysBetween(aMs, bMs)) <= windowDays;
}

/**
 * 是否为美东周末
 * TODO(V2): 排除美股法定节假日列表
 */
function isDisciplineNyWeekend(timestampMs) {
  const wd = getDisciplineNyParts(timestampMs).weekday;
  return wd === 'Sat' || wd === 'Sun';
}

/**
 * 是否为简化版「交易日」（排除周末；节假日 V2）
 */
function isDisciplineNyTradingDay(timestampMs) {
  // TODO(V2): 接入美股节假日日历
  return !isDisciplineNyWeekend(timestampMs);
}

/**
 * 从 asOf 往前（含当日）收集 count 个美东交易日的 dayKey 集合
 * @param {number} asOfMs
 * @param {number} count
 * @returns {Set<string>}
 */
function getDisciplineNyLookbackTradingDayKeys(asOfMs, count) {
  const keys = new Set();
  if (!count || count <= 0) return keys;
  // 从 asOf 的美东日正午往回扫，最多扫 count*3+14 天以防周末空洞
  let cursor = getDisciplineNyDayUtcNoonMs(asOfMs);
  const maxSteps = count * 3 + 14;
  for (let i = 0; i < maxSteps && keys.size < count; i++) {
    if (isDisciplineNyTradingDay(cursor)) {
      keys.add(getDisciplineNyTradingDayKey(cursor));
    }
    cursor -= 24 * 60 * 60 * 1000;
  }
  return keys;
}

/**
 * 根据美东时间判断市场时段
 * 盘前 04:00–09:30 / 盘中 09:30–16:00 / 盘后 16:00–20:00；其余归为 afterHours
 * @param {number} [timestampMs]
 * @returns {'regular'|'preMarket'|'afterHours'}
 */
function detectDisciplineMarketSession(timestampMs) {
  const ts = timestampMs == null ? Date.now() : timestampMs;
  const p = getDisciplineNyParts(ts);
  const mins = p.hour * 60 + p.minute;
  const preStart = 4 * 60;
  const regularStart = 9 * 60 + 30;
  const regularEnd = 16 * 60;
  const afterEnd = 20 * 60;

  if (mins >= preStart && mins < regularStart) return 'preMarket';
  if (mins >= regularStart && mins < regularEnd) return 'regular';
  if (mins >= regularEnd && mins < afterEnd) return 'afterHours';
  return 'afterHours';
}

/**
 * 两个时间戳是否为同一美东自然日
 * @param {number} aMs
 * @param {number} bMs
 * @returns {boolean}
 */
function isSameDisciplineNyDay(aMs, bMs) {
  return getDisciplineNyTradingDayKey(aMs) === getDisciplineNyTradingDayKey(bMs);
}

// —— 沪深（Asia/Shanghai）——

function getDisciplineTzParts(timestampMs, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'short'
  });
  const parts = dtf.formatToParts(new Date(timestampMs));
  const map = {};
  parts.forEach((p) => {
    if (p.type !== 'literal') map[p.type] = p.value;
  });
  let hour = parseInt(map.hour, 10);
  if (hour === 24) hour = 0;
  return {
    year: parseInt(map.year, 10),
    month: parseInt(map.month, 10),
    day: parseInt(map.day, 10),
    hour,
    minute: parseInt(map.minute, 10),
    weekday: map.weekday
  };
}

function getDisciplineCnParts(timestampMs) {
  return getDisciplineTzParts(timestampMs, DISCIPLINE_CN_TZ);
}

function getDisciplineCnTradingDayKey(timestampMs) {
  const p = getDisciplineCnParts(timestampMs);
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}-${mm}-${dd}`;
}

function getDisciplineCnDayUtcNoonMs(timestampMs) {
  const p = getDisciplineCnParts(timestampMs);
  return Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0);
}

function getDisciplineCnCalendarDaysBetween(aMs, bMs) {
  const a = getDisciplineCnDayUtcNoonMs(aMs);
  const b = getDisciplineCnDayUtcNoonMs(bMs);
  return Math.round((b - a) / (24 * 60 * 60 * 1000));
}

function isWithinDisciplineCnCalendarDays(aMs, bMs, windowDays) {
  return Math.abs(getDisciplineCnCalendarDaysBetween(aMs, bMs)) <= windowDays;
}

function isDisciplineCnWeekend(timestampMs) {
  const wd = getDisciplineCnParts(timestampMs).weekday;
  return wd === 'Sat' || wd === 'Sun';
}

function isDisciplineCnTradingDay(timestampMs) {
  return !isDisciplineCnWeekend(timestampMs);
}

function getDisciplineCnLookbackTradingDayKeys(asOfMs, count) {
  const keys = new Set();
  if (!count || count <= 0) return keys;
  let cursor = getDisciplineCnDayUtcNoonMs(asOfMs);
  const maxSteps = count * 3 + 14;
  for (let i = 0; i < maxSteps && keys.size < count; i++) {
    if (isDisciplineCnTradingDay(cursor)) {
      keys.add(getDisciplineCnTradingDayKey(cursor));
    }
    cursor -= 24 * 60 * 60 * 1000;
  }
  return keys;
}

/** 沪深：上午 9:30–11:30 / 下午 13:00–15:00 为 regular；其余为 afterHours */
function detectDisciplineCnMarketSession(timestampMs) {
  const ts = timestampMs == null ? Date.now() : timestampMs;
  const p = getDisciplineCnParts(ts);
  const mins = p.hour * 60 + p.minute;
  const amStart = 9 * 60 + 30;
  const amEnd = 11 * 60 + 30;
  const pmStart = 13 * 60;
  const pmEnd = 15 * 60;
  if ((mins >= amStart && mins < amEnd) || (mins >= pmStart && mins < pmEnd)) return 'regular';
  return 'afterHours';
}

function isSameDisciplineCnDay(aMs, bMs) {
  return getDisciplineCnTradingDayKey(aMs) === getDisciplineCnTradingDayKey(bMs);
}

/**
 * 按市场返回统一时区 API（供引擎按标的路由）
 * @param {'us'|'cn'} market
 */
function getDisciplineTimeApiForMarket(market) {
  if (market === 'cn') {
    const api = {
      getTradingDayKey: getDisciplineCnTradingDayKey,
      getDayUtcNoonMs: getDisciplineCnDayUtcNoonMs,
      getCalendarDaysBetween: getDisciplineCnCalendarDaysBetween,
      isWithinCalendarDays: isWithinDisciplineCnCalendarDays,
      isWeekend: isDisciplineCnWeekend,
      isTradingDay: isDisciplineCnTradingDay,
      getLookbackTradingDayKeys: getDisciplineCnLookbackTradingDayKeys,
      detectMarketSession: detectDisciplineCnMarketSession,
      isSameDay: isSameDisciplineCnDay,
      TZ: DISCIPLINE_CN_TZ,
      market: 'cn'
    };
    // 兼容引擎旧方法名（按市场路由后仍调用 getNy*）
    api.getNyTradingDayKey = api.getTradingDayKey;
    api.getNyDayUtcNoonMs = api.getDayUtcNoonMs;
    api.getNyCalendarDaysBetween = api.getCalendarDaysBetween;
    api.isWithinNyCalendarDays = api.isWithinCalendarDays;
    api.isNyWeekend = api.isWeekend;
    api.isNyTradingDay = api.isTradingDay;
    api.getNyLookbackTradingDayKeys = api.getLookbackTradingDayKeys;
    api.isSameNyDay = api.isSameDay;
    return api;
  }
  const api = {
    getTradingDayKey: getDisciplineNyTradingDayKey,
    getDayUtcNoonMs: getDisciplineNyDayUtcNoonMs,
    getCalendarDaysBetween: getDisciplineNyCalendarDaysBetween,
    isWithinCalendarDays: isWithinDisciplineNyCalendarDays,
    isWeekend: isDisciplineNyWeekend,
    isTradingDay: isDisciplineNyTradingDay,
    getLookbackTradingDayKeys: getDisciplineNyLookbackTradingDayKeys,
    detectMarketSession: detectDisciplineMarketSession,
    isSameDay: isSameDisciplineNyDay,
    TZ: DISCIPLINE_NY_TZ,
    market: 'us'
  };
  api.getNyTradingDayKey = api.getTradingDayKey;
  api.getNyDayUtcNoonMs = api.getDayUtcNoonMs;
  api.getNyCalendarDaysBetween = api.getCalendarDaysBetween;
  api.isWithinNyCalendarDays = api.isWithinCalendarDays;
  api.isNyWeekend = api.isWeekend;
  api.isNyTradingDay = api.isTradingDay;
  api.getNyLookbackTradingDayKeys = api.getLookbackTradingDayKeys;
  api.isSameNyDay = api.isSameDay;
  return api;
}

const DisciplineTimeApi = {
  getNyParts: getDisciplineNyParts,
  getNyTradingDayKey: getDisciplineNyTradingDayKey,
  getNyDayUtcNoonMs: getDisciplineNyDayUtcNoonMs,
  getNyCalendarDaysBetween: getDisciplineNyCalendarDaysBetween,
  isWithinNyCalendarDays: isWithinDisciplineNyCalendarDays,
  isNyWeekend: isDisciplineNyWeekend,
  isNyTradingDay: isDisciplineNyTradingDay,
  getNyLookbackTradingDayKeys: getDisciplineNyLookbackTradingDayKeys,
  detectMarketSession: detectDisciplineMarketSession,
  isSameNyDay: isSameDisciplineNyDay,
  NY_TZ: DISCIPLINE_NY_TZ,
  getCnParts: getDisciplineCnParts,
  getCnTradingDayKey: getDisciplineCnTradingDayKey,
  getCnDayUtcNoonMs: getDisciplineCnDayUtcNoonMs,
  getCnCalendarDaysBetween: getDisciplineCnCalendarDaysBetween,
  isWithinCnCalendarDays: isWithinDisciplineCnCalendarDays,
  isCnWeekend: isDisciplineCnWeekend,
  isCnTradingDay: isDisciplineCnTradingDay,
  getCnLookbackTradingDayKeys: getDisciplineCnLookbackTradingDayKeys,
  detectCnMarketSession: detectDisciplineCnMarketSession,
  isSameCnDay: isSameDisciplineCnDay,
  CN_TZ: DISCIPLINE_CN_TZ,
  getTimeApiForMarket: getDisciplineTimeApiForMarket
};

if (typeof window !== 'undefined') {
  window.DisciplineTime = DisciplineTimeApi;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DisciplineTimeApi;
}
