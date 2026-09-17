// 交易纪律检测模块 UI + 本地存储
// 存储 key 均带 discipline 前缀，避免与现有 alerts / monitorStocks 冲突

const DISCIPLINE_STORAGE_KEYS = {
  trades: 'disciplineTrades',
  positions: 'disciplinePositions',
  rules: 'disciplineRules', // 旧版扁平规则（迁移后仍可读）
  rulesByMarket: 'disciplineRulesByMarket', // { us: {}, cn: {} }
  userRulePresetsByMarket: 'disciplineUserRulePresetsByMarket', // { us: [], cn: [] }
  alerts: 'disciplineAlerts',
  sectorMap: 'disciplineSectorMap',
  plans: 'disciplinePlans',
  monthlyRollups: 'disciplineMonthlyRollups'
};

const DISCIPLINE_USER_PRESET_MAX = 12;

function getDisciplineMarket() {
  return window.DisciplineMarket || null;
}

function getActiveDisciplineMarket() {
  const m = getDisciplineMarket();
  return m ? m.getActiveMarketSync() : 'us';
}

function getActiveMarketPack() {
  const m = getDisciplineMarket();
  return m ? m.getPack(getActiveDisciplineMarket()) : {
    id: 'us',
    label: '美股',
    currency: '$',
    features: { pdt: true, washSale: true }
  };
}

function disciplineNormalizeSymbol(raw) {
  const m = getDisciplineMarket();
  if (m && m.normalizeSymbol) return m.normalizeSymbol(raw);
  return String(raw || '').trim().toUpperCase();
}

function disciplineIsValidSymbol(symbol) {
  const m = getDisciplineMarket();
  if (m && m.isValidSymbolForMarket) {
    return m.isValidSymbolForMarket(symbol, getActiveDisciplineMarket());
  }
  return /^[A-Z0-9.^]{1,12}$/.test(String(symbol || ''));
}

function disciplineTagMarket(obj, symbol) {
  const m = getDisciplineMarket();
  const market = m
    ? (m.isValidSymbolForMarket(symbol, getActiveDisciplineMarket())
      ? getActiveDisciplineMarket()
      : m.detectMarket(symbol))
    : 'us';
  return Object.assign({}, obj, { market });
}

function filterStateForActiveMarket(state) {
  const m = getDisciplineMarket();
  const market = getActiveDisciplineMarket();
  if (!m) return state;
  return Object.assign({}, state, {
    trades: m.filterRecordsByMarket(state.trades, market),
    alerts: m.filterRecordsByMarket(state.alerts, market),
    plans: m.filterRecordsByMarket(state.plans, market),
    positions: m.filterPositionsByMarket(state.positions, market)
  });
}

function isDisciplinePlanOpen(plan) {
  return plan && plan.status !== 'closed';
}

const DISCIPLINE_TRADE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000; // 保留最近 90 天明细
const DISCIPLINE_LEDGER_VERSION = 1;
const DISCIPLINE_ROLLUP_KEEP_MONTHS = 24;

/** @type {number} 复盘区间记忆（刷新 UI 时保留） */
let _disciplineReviewDays = 7;
/** 当前选中的规则模板 id（选中态绿色） */
let _disciplineActivePresetId = '';

/** @type {object|null} 内置行业映射，启动时加载 */
let disciplineBuiltinSectorMap = null;

function disciplineStorageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function disciplineStorageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

async function loadDisciplineBuiltinSectorMap() {
  if (disciplineBuiltinSectorMap) return disciplineBuiltinSectorMap;
  try {
    const url = chrome.runtime.getURL('symbolSectorMap.json');
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    disciplineBuiltinSectorMap = await resp.json();
  } catch (err) {
    console.error('Failed to load symbolSectorMap.json', err);
    disciplineBuiltinSectorMap = {};
  }
  return disciplineBuiltinSectorMap;
}

async function loadDisciplineState() {
  const data = await disciplineStorageGet([
    DISCIPLINE_STORAGE_KEYS.trades,
    DISCIPLINE_STORAGE_KEYS.positions,
    DISCIPLINE_STORAGE_KEYS.rules,
    DISCIPLINE_STORAGE_KEYS.rulesByMarket,
    DISCIPLINE_STORAGE_KEYS.alerts,
    DISCIPLINE_STORAGE_KEYS.sectorMap,
    DISCIPLINE_STORAGE_KEYS.plans,
    DISCIPLINE_STORAGE_KEYS.monthlyRollups
  ]);
  const builtin = await loadDisciplineBuiltinSectorMap();
  const storedRules = await resolveStoredRulesForActiveMarket(data);
  const rules = await getEffectiveDisciplineRules(storedRules);
  // 过滤掉历史遗留的无效告警（如未解析 Promise 写入的空对象）
  const rawAlerts = data[DISCIPLINE_STORAGE_KEYS.alerts] || [];
  const validAlerts = rawAlerts.filter((a) => a && typeof a === 'object' && a.id && a.title);
  if (validAlerts.length < rawAlerts.length) {
    // 有无效记录被丢弃：静默写回清理后的列表
    disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.alerts]: validAlerts }).catch(() => {});
  }
  return {
    trades: data[DISCIPLINE_STORAGE_KEYS.trades] || [],
    positions: data[DISCIPLINE_STORAGE_KEYS.positions] || {},
    rules,
    storedRules: window.DisciplineEngine.getMergedRules(storedRules),
    alerts: validAlerts,
    userSectorMap: data[DISCIPLINE_STORAGE_KEYS.sectorMap] || {},
    builtinSectorMap: builtin,
    plans: data[DISCIPLINE_STORAGE_KEYS.plans] || [],
    monthlyRollups: data[DISCIPLINE_STORAGE_KEYS.monthlyRollups] || {}
  };
}

/**
 * 读取当前市场规则；首次把旧版扁平 disciplineRules 迁到 us 桶。
 * @param {object} data storage get 结果
 * @returns {Promise<object>}
 */
async function resolveStoredRulesForActiveMarket(data) {
  const market = getActiveDisciplineMarket();
  let byMarket = data[DISCIPLINE_STORAGE_KEYS.rulesByMarket];
  if (!byMarket || typeof byMarket !== 'object' || Array.isArray(byMarket)) {
    byMarket = {};
  }
  const legacy = data[DISCIPLINE_STORAGE_KEYS.rules];
  const hasBuckets = !!(byMarket.us || byMarket.cn);
  if (legacy && typeof legacy === 'object' && !hasBuckets) {
    byMarket = { us: Object.assign({}, legacy), cn: {} };
    try {
      await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.rulesByMarket]: byMarket });
    } catch (e) { /* ignore */ }
  }
  const slice = byMarket[market];
  return slice && typeof slice === 'object' ? slice : {};
}

/** Free：模板类规则强制用系统默认；Pro：用用户配置 */
async function getEffectiveDisciplineRules(storedRules) {
  const merged = window.DisciplineEngine.getMergedRules(storedRules);
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
  if (isPro) return merged;
  const defaults = window.DisciplineEngine.DEFAULT_RULES;
  const keys = (typeof LICENSE_PRO_RULE_KEYS !== 'undefined' && LICENSE_PRO_RULE_KEYS)
    ? LICENSE_PRO_RULE_KEYS
    : [];
  const locked = Object.assign({}, merged);
  keys.forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(defaults, k)) locked[k] = defaults[k];
  });
  return locked;
}


function disciplineMonthKey(ts) {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function emptyMonthRollup(monthKey) {
  return {
    monthKey,
    trades: 0,
    critical: 0,
    warning: 0,
    forced: 0,
    highEmotion: 0,
    priceHits: 0,
    alertsSealed: false,
    updatedAt: Date.now()
  };
}

function summarizeTradesForMonth(monthKey, trades) {
  const roll = { trades: 0, forced: 0, highEmotion: 0 };
  (trades || []).forEach((t) => {
    if (!t || disciplineMonthKey(t.timestamp) !== monthKey) return;
    roll.trades += 1;
    if (t.forcedOverride) roll.forced += 1;
    if (Number(t.emotion) >= 4) roll.highEmotion += 1;
  });
  return roll;
}

function summarizeAlertsForMonth(monthKey, alerts) {
  const roll = { critical: 0, warning: 0, priceHits: 0 };
  (alerts || []).forEach((a) => {
    if (!a || a.ruleId === 'ok' || disciplineMonthKey(a.timestamp) !== monthKey) return;
    if (a.level === 'critical') roll.critical += 1;
    if (a.level === 'warning') roll.warning += 1;
    if (a.source === 'priceMonitor' || String(a.ruleId || '').startsWith('dailyMove') || String(a.ruleId || '').startsWith('price')) {
      roll.priceHits += 1;
    }
  });
  return roll;
}

function summarizeMonthFromItems(monthKey, trades, alerts) {
  const tradePart = summarizeTradesForMonth(monthKey, trades);
  const alertPart = summarizeAlertsForMonth(monthKey, alerts);
  return {
    monthKey,
    trades: tradePart.trades,
    forced: tradePart.forced,
    highEmotion: tradePart.highEmotion,
    critical: alertPart.critical,
    warning: alertPart.warning,
    priceHits: alertPart.priceHits,
    alertsSealed: false,
    updatedAt: Date.now()
  };
}

function pruneRollupMap(map) {
  const keys = Object.keys(map || {}).sort();
  if (keys.length <= DISCIPLINE_ROLLUP_KEEP_MONTHS) return Object.assign({}, map || {});
  const keep = keys.slice(-DISCIPLINE_ROLLUP_KEEP_MONTHS);
  const next = {};
  keep.forEach((k) => { next[k] = map[k]; });
  return next;
}

/**
 * 明细超 90 天时折叠进月度 rollup。
 * - 成交类指标：只累加本批被删 trades（每笔只折叠一次）
 * - 告警类指标：该月完全离开保留窗后密封一次，避免重复累加 alerts
 */
async function pruneDisciplineTradesWithRollups(trades, alerts) {
  const cutoff = Date.now() - DISCIPLINE_TRADE_RETENTION_MS;
  const keep = [];
  const drop = [];
  (trades || []).forEach((t) => {
    if (t && Number(t.timestamp) >= cutoff) keep.push(t);
    else if (t) drop.push(t);
  });

  const data = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.monthlyRollups]);
  let rollups = Object.assign({}, data[DISCIPLINE_STORAGE_KEYS.monthlyRollups] || {});
  const keepMonthKeys = {};
  keep.forEach((t) => {
    keepMonthKeys[disciplineMonthKey(t.timestamp)] = true;
  });

  if (drop.length) {
    const byMonth = {};
    drop.forEach((t) => {
      const mk = disciplineMonthKey(t.timestamp);
      if (!byMonth[mk]) byMonth[mk] = [];
      byMonth[mk].push(t);
    });
    Object.keys(byMonth).forEach((mk) => {
      const tradePart = summarizeTradesForMonth(mk, byMonth[mk]);
      const prev = rollups[mk] || emptyMonthRollup(mk);
      const next = {
        monthKey: mk,
        trades: (prev.trades || 0) + tradePart.trades,
        forced: (prev.forced || 0) + tradePart.forced,
        highEmotion: (prev.highEmotion || 0) + tradePart.highEmotion,
        critical: prev.critical || 0,
        warning: prev.warning || 0,
        priceHits: prev.priceHits || 0,
        alertsSealed: !!prev.alertsSealed,
        updatedAt: Date.now()
      };
      // 该月已无保留窗内明细 → 告警数密封一次（不重复累加）
      if (!keepMonthKeys[mk] && !next.alertsSealed) {
        const alertPart = summarizeAlertsForMonth(mk, alerts);
        next.critical = alertPart.critical;
        next.warning = alertPart.warning;
        next.priceHits = alertPart.priceHits;
        next.alertsSealed = true;
      }
      rollups[mk] = next;
    });
  }

  const currentKey = disciplineMonthKey(Date.now());
  rollups[currentKey] = summarizeMonthFromItems(currentKey, keep, alerts);
  rollups = pruneRollupMap(rollups);
  await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.monthlyRollups]: rollups });
  return { trades: keep, monthlyRollups: rollups };
}

function pruneDisciplineTrades(trades) {
  const cutoff = Date.now() - DISCIPLINE_TRADE_RETENTION_MS;
  return (trades || []).filter((t) => t.timestamp >= cutoff);
}

async function saveDisciplineUserSector(symbol, sector) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym || !sector) return;
  const data = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.sectorMap]);
  const map = Object.assign({}, data[DISCIPLINE_STORAGE_KEYS.sectorMap] || {});
  map[sym] = sector;
  await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.sectorMap]: map });
  return map;
}

/**
 * 预检（不落账）
 */
async function previewDisciplineTrade(formTrade) {
  const state = await loadDisciplineState();
  const symbol = disciplineNormalizeSymbol(formTrade.symbol);
  const trade = disciplineTagMarket({
    id: formTrade.id || ('dt_preview_' + Date.now()),
    symbol,
    timestamp: formTrade.timestamp || Date.now(),
    direction: formTrade.direction,
    price: formTrade.price,
    positionPct: formTrade.positionPct,
    motive: formTrade.motive,
    emotion: formTrade.emotion,
    marketSession: formTrade.marketSession,
    sectorManual: formTrade.sectorManual,
    forcedOverride: formTrade.forcedOverride,
    overrideNote: formTrade.overrideNote,
    planId: formTrade.planId
  }, symbol);

  let userSectorMap = state.userSectorMap;
  if (formTrade.sectorManual) {
    userSectorMap = Object.assign({}, userSectorMap, {
      [trade.symbol]: formTrade.sectorManual
    });
  }

  // 预检只看同市场仓位/交易/计划，避免美股与沪深交叉误伤
  const m = getDisciplineMarket();
  const tradeMarket = trade.market || getActiveDisciplineMarket();
  const scopedPositions = m
    ? m.filterPositionsByMarket(state.positions, tradeMarket)
    : state.positions;
  const scopedTrades = m
    ? m.filterRecordsByMarket(state.trades, tradeMarket)
    : state.trades;
  const scopedPlans = m
    ? m.filterRecordsByMarket(state.plans, tradeMarket)
    : state.plans;

  const result = window.DisciplineEngine.runChecks({
    trade,
    positions: scopedPositions,
    trades: scopedTrades,
    rules: state.rules,
    userSectorMap,
    builtinSectorMap: state.builtinSectorMap,
    plans: scopedPlans
  });

  return { state, trade, result, userSectorMap, tradeMarket };
}

/**
 * 落账：写入 trades / positions / alerts
 */
async function commitDisciplineTrade(formTrade, options) {
  const opts = options || {};
  const preview = await previewDisciplineTrade(formTrade);
  const state = preview.state;
  const trade = preview.trade;
  const result = preview.result;

  if (formTrade.sectorManual) {
    await saveDisciplineUserSector(trade.symbol, formTrade.sectorManual);
  }

  if (result.positionError) {
    // 不落库预检告警，避免 preview id 污染告警列表
    const blockAlerts = window.DisciplineEngine.buildAlertRecords(result.alerts, trade);
    return { ok: false, error: result.positionError, alerts: blockAlerts, trade: null, hardBlocked: true };
  }

  if (result.hardBlocked && !opts.forceOverride) {
    return {
      ok: false,
      error: '存在 critical 纪律风险，已被执行器拦截。确认风险后可强制提交。',
      alerts: window.DisciplineEngine.buildAlertRecords(result.alerts, trade),
      trade: null,
      hardBlocked: true,
      preview: result
    };
  }

  trade.id = 'dt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  if (opts.forceOverride) {
    trade.forcedOverride = true;
    trade.overrideNote = opts.overrideNote || '用户确认后强制提交';
  }

  const openPlan = (state.plans || [])
    .filter(function (p) { return isDisciplinePlanOpen(p) && String(p.symbol).toUpperCase() === trade.symbol; })
    .sort(function (a, b) { return b.createdAt - a.createdAt; })[0];
  if (openPlan) trade.planId = openPlan.id;

  const alertRecords = window.DisciplineEngine.buildAlertRecords(result.alerts, trade)
    .map((a) => disciplineTagMarket(a, trade.symbol));
  if (opts.forceOverride) {
    alertRecords.unshift(disciplineTagMarket({
      id: 'da_override_' + Date.now(),
      level: 'critical',
      title: '强制突破纪律门禁',
      message: '用户在存在 critical 告警时强制提交了 ' + trade.symbol + ' 交易',
      ruleId: 'forcedOverride',
      priority: 0,
      symbol: trade.symbol,
      tradeId: trade.id,
      timestamp: Date.now(),
      read: false
    }, trade.symbol));
  }
  const alerts = alertRecords.concat(state.alerts).slice(0, 200);

  const pruned = await pruneDisciplineTradesWithRollups(state.trades.concat([trade]), alerts);
  const trades = pruned.trades;

  let plans = state.plans || [];
  // 计划仅手动关闭；落账不自动关闭，刷新后仍保留为有效计划
  if (openPlan) {
    plans = plans.map(function (p) {
      return p.id === openPlan.id
        ? Object.assign({}, p, { lastFilledTradeId: trade.id, lastFilledAt: Date.now() })
        : p;
    });
  }

  // 同市场 nextPositions 与其它市场持仓合并，避免切换市场后互相覆盖
  const m = getDisciplineMarket();
  const tradeMarket = trade.market || preview.tradeMarket || getActiveDisciplineMarket();
  const otherPositions = {};
  Object.keys(state.positions || {}).forEach((k) => {
    const p = state.positions[k];
    if (!p) return;
    const row = Object.assign({}, p, { symbol: p.symbol || k });
    if (m && m.matchesMarket(row, tradeMarket)) return;
    otherPositions[k] = p;
  });
  const nextScoped = {};
  Object.keys(result.nextPositions || {}).forEach((k) => {
    const p = result.nextPositions[k];
    if (!p) return;
    nextScoped[k] = Object.assign({}, p, {
      symbol: p.symbol || k,
      market: tradeMarket
    });
  });

  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.trades] = trades;
  payload[DISCIPLINE_STORAGE_KEYS.positions] = Object.assign({}, otherPositions, nextScoped);
  payload[DISCIPLINE_STORAGE_KEYS.alerts] = alerts;
  payload[DISCIPLINE_STORAGE_KEYS.plans] = plans;
  payload[DISCIPLINE_STORAGE_KEYS.monthlyRollups] = pruned.monthlyRollups;
  await disciplineStorageSet(payload);

  // 落账后自动加入 Stock Monitor（已存在则按买入价刷新成本）
  // 卖出清仓时移除「纪律自动加入」的监控，避免无持仓仍刷阈值告警
  let monitorResult = null;
  const flatAfterSell =
    trade.direction === 'sell' &&
    !(result.nextPositions && result.nextPositions[trade.symbol] &&
      Number(result.nextPositions[trade.symbol].positionPct) > 0);

  if (flatAfterSell && typeof window.syncMonitorAfterDisciplineFlat === 'function') {
    try {
      monitorResult = await window.syncMonitorAfterDisciplineFlat(trade.symbol, result.nextPositions);
    } catch (err) {
      console.warn('sync monitor after flat failed', err);
    }
  } else if (typeof window.ensureStockMonitoredFromDiscipline === 'function') {
    try {
      monitorResult = await window.ensureStockMonitoredFromDiscipline(trade);
    } catch (err) {
      console.warn('auto-add stock monitor failed', err);
    }
  }

  return {
    ok: true,
    error: null,
    alerts: alertRecords,
    trade: trade,
    projectedPct: result.projectedPct,
    sector: result.sector,
    hardBlocked: false,
    monitor: monitorResult
  };
}

async function submitDisciplineTrade(formTrade) {
  const preview = await previewDisciplineTrade(formTrade);
  if (preview.result.hardBlocked) {
    return {
      ok: false,
      error: '存在 critical 纪律风险，已被执行器拦截',
      alerts: window.DisciplineEngine.buildAlertRecords(preview.result.alerts, preview.trade),
      trade: null,
      hardBlocked: true,
      preview: preview.result
    };
  }
  return commitDisciplineTrade(formTrade, { forceOverride: false });
}

async function saveDisciplinePlan(plan) {
  const state = await loadDisciplineState();
  const symbol = disciplineNormalizeSymbol(plan.symbol);
  const patch = disciplineTagMarket({
    symbol,
    direction: plan.direction || 'buy',
    maxPositionPct: Number(plan.maxPositionPct),
    maxEmotion: Number(plan.maxEmotion) || 3,
    allowedMotives: plan.allowedMotives || ['dip', 'rebalance', 'takeProfit', 'stopLoss', 'chase', 'news'],
    note: plan.note || '',
    updatedAt: Date.now()
  }, symbol);

  if (plan.id) {
    const existing = (state.plans || []).find((p) => p && p.id === plan.id);
    if (!existing || !isDisciplinePlanOpen(existing)) {
      return { ok: false, error: 'not_found' };
    }
    const plans = (state.plans || []).map((p) => {
      if (p.id !== plan.id) return p;
      return Object.assign({}, p, patch);
    });
    const payload = {};
    payload[DISCIPLINE_STORAGE_KEYS.plans] = plans;
    await disciplineStorageSet(payload);
    return { ok: true, plan: plans.find((p) => p.id === plan.id) };
  }

  const item = Object.assign({
    id: 'dp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    status: 'open',
    createdAt: Date.now()
  }, patch);
  // 同标的仅保留一条 open：新建时关闭旧计划
  const plans = [item].concat(
    (state.plans || []).map(function (p) {
      if (p.status === 'closed') return p;
      if (String(p.symbol || '').toUpperCase() !== symbol) return p;
      return Object.assign({}, p, { status: 'closed', closedAt: Date.now(), closedReason: 'replaced' });
    })
  ).slice(0, 100);
  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.plans] = plans;
  await disciplineStorageSet(payload);
  return { ok: true, plan: item };
}

async function closeDisciplinePlan(planId) {
  const state = await loadDisciplineState();
  const plan = (state.plans || []).find((p) => p && p.id === planId);
  if (!plan) return { ok: false, error: 'not_found' };

  const sym = String(plan.symbol || '').trim().toUpperCase();
  const pos = state.positions && state.positions[sym];
  const stillHolding = !!(pos && Number(pos.positionPct) > 0);

  let newsNote = '';
  if (stillHolding) {
    const ok = confirm(
      `${sym} 仍有模拟持仓约 ${formatDisciplinePct(pos.positionPct)}%。\n\n关闭计划后将写入「再评估」告警：请先再评估或重建计划，再考虑调仓。\n\n确定关闭？`
    );
    if (!ok) return { ok: false, error: 'cancelled' };
    const raw = window.prompt('可选：简述关闭原因或粘贴影响股价的消息摘要（将写入告警，可供 AI 再评估）', '');
    if (raw == null) return { ok: false, error: 'cancelled' };
    newsNote = String(raw).trim().slice(0, 500);
  }

  const plans = (state.plans || []).map(function (p) {
    if (p.id !== planId) return p;
    return Object.assign({}, p, {
      status: 'closed',
      closedAt: Date.now(),
      closedReason: stillHolding ? 'closed_with_position' : 'manual'
    });
  });

  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.plans] = plans;

  if (stillHolding) {
    const alert = buildPositionReevalAlert({
      symbol: sym,
      positionPct: Number(pos.positionPct),
      reason: 'planClosed',
      newsNote,
      avgCost: pos.avgCost
    });
    payload[DISCIPLINE_STORAGE_KEYS.alerts] = [alert].concat(state.alerts || []).slice(0, 200);
  }

  await disciplineStorageSet(payload);
  return { ok: true, stillHolding, symbol: sym };
}

function buildPositionReevalAlert(opts) {
  const o = opts || {};
  const sym = String(o.symbol || '').trim().toUpperCase() || '该标的';
  const pct = Number(o.positionPct);
  const pctText = Number.isFinite(pct) ? `${formatDisciplinePct(pct)}%` : '';
  const reason = o.reason === 'planClosed' ? 'planClosed' : 'manual';
  const newsNote = String(o.newsNote || '').trim().slice(0, 500);
  let title = `${sym} 需再评估持仓`;
  let message = '';
  if (reason === 'planClosed') {
    message = `计划已关闭，但仍持有模拟仓位${pctText ? '约 ' + pctText : ''}。请先再评估纪律条件或重建计划，再决定是否调仓落账；不要因口头决定直接下单。`;
  } else {
    message = `你标记 ${sym} 需再评估${pctText ? '（当前约 ' + pctText + '）' : ''}。请结合消息与计划复盘后再动作。`;
  }
  if (newsNote) {
    message += ` 备注/消息：${newsNote}`;
  }
  return {
    id: 'da_reeval_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    level: 'warning',
    title,
    message,
    ruleId: 'positionReeval',
    priority: 6,
    symbol: sym,
    tradeId: null,
    timestamp: Date.now(),
    read: false,
    source: 'positionReeval',
    reason,
    newsNote: newsNote || '',
    positionPct: Number.isFinite(pct) ? pct : null,
    avgCost: o.avgCost != null ? Number(o.avgCost) : null,
    reviewHint: true,
    aiSuggest: true
  };
}

async function markPositionForReevaluation(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return { ok: false, error: 'empty' };
  const state = await loadDisciplineState();
  const pos = state.positions && state.positions[sym];
  if (!pos || !(Number(pos.positionPct) > 0)) {
    return { ok: false, error: 'not_found' };
  }
  const raw = window.prompt(
    `标记 ${sym} 待再评估。\n可粘贴或简述影响股价的消息（可选，写入告警并可用于 AI）：`,
    ''
  );
  if (raw == null) return { ok: false, error: 'cancelled' };
  const newsNote = String(raw).trim().slice(0, 500);
  const alert = buildPositionReevalAlert({
    symbol: sym,
    positionPct: Number(pos.positionPct),
    reason: 'manual',
    newsNote,
    avgCost: pos.avgCost
  });
  const alerts = [alert].concat(state.alerts || []).slice(0, 200);
  await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.alerts]: alerts });
  return { ok: true, symbol: sym, alertId: alert.id };
}

async function saveDisciplineRules(partialRules) {
  const market = getActiveDisciplineMarket();
  const data = await disciplineStorageGet([
    DISCIPLINE_STORAGE_KEYS.rules,
    DISCIPLINE_STORAGE_KEYS.rulesByMarket
  ]);
  let byMarket = data[DISCIPLINE_STORAGE_KEYS.rulesByMarket];
  if (!byMarket || typeof byMarket !== 'object' || Array.isArray(byMarket)) {
    byMarket = {};
  }
  const legacy = data[DISCIPLINE_STORAGE_KEYS.rules];
  if (legacy && typeof legacy === 'object' && !byMarket.us && !byMarket.cn) {
    byMarket = { us: Object.assign({}, legacy), cn: {} };
  }
  const stored = (byMarket[market] && typeof byMarket[market] === 'object')
    ? byMarket[market]
    : {};
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
  let next;
  if (isPro) {
    next = window.DisciplineEngine.getMergedRules(Object.assign({}, stored, partialRules || {}));
  } else {
    // Free：只持久化门禁开关，绝不把「生效默认模板」写回 storage（避免冲掉 Pro 自定义）
    next = Object.assign({}, stored);
    if (partialRules && Object.prototype.hasOwnProperty.call(partialRules, 'hardBlockOnCritical')) {
      next.hardBlockOnCritical = !!partialRules.hardBlockOnCritical;
    }
    if (partialRules && Object.prototype.hasOwnProperty.call(partialRules, 'requireTradePlan')) {
      next.requireTradePlan = !!partialRules.requireTradePlan;
    }
  }
  byMarket = Object.assign({}, byMarket, { [market]: next });
  const payload = { [DISCIPLINE_STORAGE_KEYS.rulesByMarket]: byMarket };
  // 兼容旧读取：美股桶同步写回扁平 key
  if (market === 'us') {
    payload[DISCIPLINE_STORAGE_KEYS.rules] = next;
  }
  await disciplineStorageSet(payload);
  return getEffectiveDisciplineRules(next);
}


async function markDisciplineAlertsRead() {
  const state = await loadDisciplineState();
  const alerts = (state.alerts || []).map((a) => Object.assign({}, a, { read: true }));
  await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.alerts]: alerts });
}

// ---------- UI ----------

function disciplineEscapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const DISCIPLINE_SYMBOL_RE = /^[A-Z0-9.^]{1,12}$/;

function disciplineFormatTime(ts) {
  try {
    return new Date(ts).toLocaleString();
  } catch (e) {
    return String(ts);
  }
}

function disciplineSessionLabel(session) {
  if (session === 'preMarket') return '盘前';
  if (session === 'afterHours') return '盘后';
  return '盘中';
}

function buildDisciplineShellHtml() {
  const pack = getActiveMarketPack();
  const sessionOpts = (pack.sessionOptions || [
    { value: 'regular', label: '盘中' },
    { value: 'preMarket', label: '盘前' },
    { value: 'afterHours', label: '盘后' }
  ]).map((o) => `<option value="${disciplineEscapeHtml(o.value)}">${disciplineEscapeHtml(o.label)}</option>`).join('');
  const sectorOpts = (pack.sectorOptions || [
    '科技', '医疗', '金融', '能源', '消费', '工业', '通讯', '公用事业', '房地产', '原材料', '其他'
  ]).map((s) => `<option value="${disciplineEscapeHtml(s)}">${disciplineEscapeHtml(s)}</option>`).join('');
  const badge = `<span class="discipline-market-badge" id="discipline-market-badge">${disciplineEscapeHtml(pack.label || '美股')}</span>`;
  return `
    <h2>纪律执行器${badge}</h2>
    <p class="discipline-executor-tagline" id="discipline-executor-tagline">${disciplineEscapeHtml(pack.executorTagline || '先计划 → 预检门禁 → 再落账。')}</p>
    <div id="discipline-health" class="discipline-health" aria-live="polite">
      <div class="discipline-health-score" id="discipline-health-score">--</div>
      <div class="discipline-health-meta">
        <div class="discipline-health-title">纪律健康度</div>
        <div id="discipline-health-label" class="discipline-health-label">加载中…</div>
        <div id="discipline-health-detail" class="discipline-health-detail"></div>
      </div>
    </div>
    <div class="discipline-tabs" role="tablist">
      <button type="button" class="discipline-tab active" data-tab="record">执行</button>
      <button type="button" class="discipline-tab" data-tab="plan">计划</button>
      <button type="button" class="discipline-tab" data-tab="alerts">告警<span id="discipline-alert-badge" class="discipline-tab-badge" hidden>0</span></button>
      <button type="button" class="discipline-tab" data-tab="review">复盘</button>
      <button type="button" class="discipline-tab" data-tab="rules">规则</button>
    </div>

    <div class="discipline-panel active" data-panel="record">
      <form id="discipline-trade-form" autocomplete="off">
        <div class="discipline-form-row">
          <label>股票代码
            <input type="text" id="discipline-symbol" placeholder="${disciplineEscapeHtml(pack.symbolPlaceholder || '如 AAPL')}" required maxlength="12">
          </label>
          <label>方向
            <select id="discipline-direction" required>
              <option value="buy">买入（开仓/加仓）</option>
              <option value="sell">卖出（减仓/平仓）</option>
            </select>
          </label>
        </div>
        <div class="discipline-form-row">
          <label>成交价（可选）
            <input type="number" id="discipline-price" placeholder="可留空" step="0.001" min="0">
          </label>
          <label>仓位占比 %（必填）
            <input type="number" id="discipline-position-pct" placeholder="占账户总资产 %" step="0.01" min="0.01" max="100" required>
          </label>
        </div>
        <div class="discipline-form-row">
          <label>操作动机
            <select id="discipline-motive" required>
              <option value="dip">逢低</option>
              <option value="chase">追涨</option>
              <option value="stopLoss">止损</option>
              <option value="takeProfit">止盈</option>
              <option value="news">消息驱动</option>
              <option value="rebalance">再平衡</option>
            </select>
          </label>
          <label>情绪自评 (1冷静–5亢奋/恐慌)
            <input type="number" id="discipline-emotion" min="1" max="5" value="2" required>
          </label>
        </div>
        <div class="discipline-form-row">
          <label id="discipline-session-label">${disciplineEscapeHtml(pack.sessionLabel || '市场时段')}
            <select id="discipline-market-session" style="height: 38px;">
              ${sessionOpts}
            </select>
          </label>
        </div>
        <div id="discipline-sector-row" class="discipline-form-row" hidden>
          <label id="discipline-sector-label">${disciplineEscapeHtml(pack.sectorLabel || '行业分类（未知代码需手动选择）')}
            <select id="discipline-sector-manual" style="height: 38px;">
              <option value="">请选择</option>
              ${sectorOpts}
            </select>
          </label>
        </div>
        <p id="discipline-sector-known" class="discipline-sector-known"></p>
        <p id="discipline-plan-hint" class="discipline-plan-hint"></p>
        <p id="discipline-form-hint" class="discipline-hint"></p>
        <button type="submit" id="discipline-submit">预检并执行</button>
      </form>

      <div id="discipline-gate" class="discipline-gate" hidden>
        <div class="discipline-gate-title">⛔ 执行器硬拦截</div>
        <div id="discipline-gate-body"></div>
        <p class="discipline-gate-cool">冷静倒计时：<span id="discipline-gate-timer">15</span>s 后可强制提交</p>
        <label class="discipline-checkbox-label">
          <input type="checkbox" id="discipline-gate-ack" disabled>
          我已知晓 critical 风险，仍要强制落账（会计入违规）
        </label>
        <div class="discipline-gate-actions">
          <button type="button" id="discipline-gate-cancel">取消</button>
          <button type="button" id="discipline-gate-force" disabled>强制提交</button>
        </div>
      </div>

      <div id="discipline-submit-result" class="discipline-submit-result" hidden></div>

      <details class="discipline-fold" id="discipline-positions-fold">
        <summary>模拟持仓 <span id="discipline-positions-count" class="discipline-fold-count"></span></summary>
        <p class="discipline-hint">点列表「修改」可纠错账面仓位%/成本（两位小数）；正式调仓仍走上方落账。关闭计划后若仍持仓会写入再评估告警；也可「标记再评估」。</p>
        <form id="discipline-position-edit-form" hidden>
          <p class="discipline-meta" id="pos-edit-title">修改模拟持仓</p>
          <input type="hidden" id="pos-editing-symbol" value="">
          <div class="discipline-form-row">
            <label>仓位占比 %
              <input type="number" id="pos-edit-pct" step="0.01" min="0.01" max="100" required>
            </label>
            <label id="pos-edit-cost-label">${disciplineEscapeHtml(pack.costEditLabel || '成本价 $（可空）')}
              <input type="number" id="pos-edit-cost" step="0.001" min="0" placeholder="可留空">
            </label>
          </div>
          <p class="discipline-meta">仅修正模拟账面；正式调仓请走「执行」落账。</p>
          <button type="submit" id="pos-edit-submit" class="discipline-range-btn">保存修改</button>
          <button type="button" id="pos-edit-cancel" class="discipline-range-btn">取消修改</button>
        </form>
        <ul id="discipline-positions-list"></ul>
      </details>

      <details class="discipline-fold" id="discipline-trades-fold">
        <summary>最近交易 <span id="discipline-trades-count" class="discipline-fold-count"></span></summary>
        <ul id="discipline-trades-list"></ul>
      </details>
    </div>

    <div class="discipline-panel" data-panel="plan">
      <p class="discipline-hint">先写计划再执行。有效计划会一直保留（刷新不丢），只有点「关闭计划」才会结束。默认要求该标的有 open 计划，否则预检会 critical 拦截。</p>
      <form id="discipline-plan-form">
        <div class="discipline-form-row">
          <label>标的
            <input type="text" id="plan-symbol" required maxlength="12" placeholder="${disciplineEscapeHtml(pack.planSymbolPlaceholder || 'AAPL')}">
          </label>
          <label>计划方向
            <select id="plan-direction">
              <option value="buy">买入</option>
              <option value="sell">卖出</option>
              <option value="any">不限</option>
            </select>
          </label>
        </div>
        <div class="discipline-form-row">
          <label>最大仓位 %
            <input type="number" id="plan-max-pct" required step="0.01" min="0.01" max="100" value="10">
          </label>
          <label>情绪上限 (1-5)
            <input type="number" id="plan-max-emotion" min="1" max="5" value="3">
          </label>
        </div>
        <div class="discipline-form-row">
          <label>备注（可选）
            <input type="text" id="plan-note" placeholder="例如：只做回踩均线，不追高">
          </label>
        </div>
        <button type="submit" id="plan-submit-btn">创建计划</button>
        <button type="button" id="plan-cancel-edit" class="discipline-range-btn" hidden>取消修改</button>
        <input type="hidden" id="plan-editing-id" value="">
      </form>
      <h3>有效计划</h3>
      <ul id="discipline-plans-list"></ul>
    </div>

    <div class="discipline-panel" data-panel="alerts">
      <div class="discipline-alerts-toolbar">
        <span id="discipline-unread-hint" class="discipline-unread-hint"></span>
        <button type="button" id="discipline-mark-read">全部标为已读</button>
      </div>
      <ul id="discipline-alerts-list"></ul>
    </div>

    <div class="discipline-panel" data-panel="review">
      <div id="discipline-review-box" class="discipline-review-box"></div>
      <div id="discipline-ai-mount" class="discipline-ai-mount"></div>
    </div>

    <div class="discipline-panel" data-panel="rules">
      <p class="discipline-hint" id="discipline-rules-tier-hint">Free 使用系统固定规则模板。Pro 主权益：自定义规则 + 长周期复盘（监控不限为附赠）。</p>
      <form id="discipline-rules-form">
        <h3>执行器门禁</h3>
        <div class="discipline-form-row">
          <label class="discipline-checkbox-label">critical 硬拦截
            <input type="checkbox" id="rule-hardBlockOnCritical">
          </label>
          <label class="discipline-checkbox-label">必须先有交易计划
            <input type="checkbox" id="rule-requireTradePlan">
          </label>
        </div>
        <div id="discipline-rules-pro-block" class="discipline-rules-pro-block">
          <div class="discipline-pro-banner" id="discipline-rules-pro-banner" hidden>
            <span>以下为 Pro 自定义规则模板</span>
            <button type="button" class="discipline-upgrade-mini" id="discipline-rules-upgrade">升级 Pro</button>
          </div>
          <div class="discipline-rule-presets" id="discipline-rule-presets">
            <h3>我的规则</h3>
            <p class="discipline-hint">把当前表单参数存成你自己的命名模板（按市场分开：美股 / 沪深互不串）。可应用、覆盖更新、改名或删除。</p>
            <div id="discipline-user-preset-buttons" class="discipline-user-preset-list"></div>
            <div class="discipline-preset-actions">
              <button type="button" id="discipline-save-user-preset" class="discipline-range-btn">另存为我的规则</button>
              <button type="button" id="discipline-update-user-preset" class="discipline-range-btn" hidden>覆盖更新当前选中</button>
            </div>
            <h3>规则模板沉淀</h3>
            <p class="discipline-hint">含风格起点 + 大师/监管文献映射模板（行为参数包，非荐股）。可导出你的模板与作者共创，优质规则可收录进后续版本。</p>
            <div id="discipline-preset-buttons"></div>
            <div class="discipline-preset-actions">
              <button type="button" id="discipline-export-rules" class="discipline-range-btn">导出我的模板</button>
              <label class="discipline-import-label">导入模板
                <input type="file" id="discipline-import-rules" accept="application/json,.json" hidden>
              </label>
              <button type="button" id="discipline-cocreate-rules" class="discipline-range-btn">复制规则共创消息</button>
              <a href="community.html" class="community-entry-btn community-entry-btn--inline" target="_blank" rel="noopener noreferrer" id="discipline-open-community">社区交流 · 分享 / 评论</a>
            </div>
          </div>
          <div class="discipline-form-row">
            <label>强制提交冷静秒数
              <input type="number" id="rule-confirmCooldownSeconds" class="rule-pro-field" step="1" min="0" max="120">
            </label>
          </div>
          <div class="discipline-form-row">
            <label>单标的仓位上限 %
              <input type="number" id="rule-singlePositionCapPct" class="rule-pro-field" step="0.01" min="1" max="100">
            </label>
            <label>行业集中度上限 %
              <input type="number" id="rule-sectorCapPct" class="rule-pro-field" step="0.01" min="1" max="100">
            </label>
          </div>
          <div class="discipline-form-row">
            <label>止损参考线 %（负数）
              <input type="number" id="rule-stopLossPct" class="rule-pro-field" step="0.01" max="0">
            </label>
            <label>止盈参考线 %
              <input type="number" id="rule-takeProfitPct" class="rule-pro-field" step="0.01" min="0">
            </label>
          </div>
          <div class="discipline-form-row">
            <label>情绪告警阈值 (1-5)
              <input type="number" id="rule-emotionAlertThreshold" class="rule-pro-field" min="1" max="5">
            </label>
            <label>加仓冷静期（小时）
              <input type="number" id="rule-cooldownHours" class="rule-pro-field" step="0.5" min="0">
            </label>
          </div>
          <div class="discipline-form-row">
            <label id="rule-afterHours-label">${disciplineEscapeHtml(pack.afterHoursRuleLabel || '盘前盘后仓位预警 %')}
              <input type="number" id="rule-afterHoursSizeWarningPct" class="rule-pro-field" step="0.01" min="0">
            </label>
            <label>越跌越补浮亏阈值 %（负数）
              <input type="number" id="rule-averagingDownDropPct" class="rule-pro-field" step="0.01" max="0">
            </label>
          </div>
          <div class="discipline-form-row">
            <label>报复性交易冷静期（分钟）
              <input type="number" id="rule-revengeTradeCooldownMinutes" class="rule-pro-field" step="1" min="0">
            </label>
            <label>单日交易笔数上限
              <input type="number" id="rule-maxDailyTrades" class="rule-pro-field" step="1" min="1">
            </label>
          </div>
          <div class="market-us-only" id="discipline-pdt-block">
          <h3>PDT 账户设置</h3>
          <div class="discipline-form-row">
            <label class="discipline-checkbox-label">保证金账户（Margin）
              <input type="checkbox" id="rule-isMarginAccount" class="rule-pro-field">
            </label>
            <label>账户净值（USD）
              <input type="number" id="rule-pdtAccountEquity" class="rule-pro-field" step="100" min="0">
            </label>
          </div>
          <div class="discipline-form-row">
            <label class="discipline-checkbox-label">启用 PDT 检测
              <input type="checkbox" id="rule-pdtEnabled" class="rule-pro-field">
            </label>
            <label>PDT 回看交易日数
              <input type="number" id="rule-pdtLookbackTradingDays" class="rule-pro-field" step="1" min="1" max="10">
            </label>
          </div>
          </div>
        </div>
        <button type="submit">保存规则</button>
        <p id="discipline-rules-saved" class="discipline-hint" hidden>已保存</p>
      </form>
    </div>
  `;
}

function switchDisciplineTab(tabName) {
  document.querySelectorAll('.discipline-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
  });
  document.querySelectorAll('.discipline-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.getAttribute('data-panel') === tabName);
  });
}

function loadMonitoredPriceMap() {
  return new Promise((resolve) => {
    if (!chrome || !chrome.storage || !chrome.storage.sync) {
      resolve({});
      return;
    }
    chrome.storage.sync.get('monitoredStocks', (data) => {
      const map = {};
      (data.monitoredStocks || []).forEach((s) => {
        const sym = String(s.symbol || '').trim().toUpperCase();
        const price = Number(s.currentPrice);
        if (sym && price > 0) map[sym] = price;
      });
      resolve(map);
    });
  });
}

function resetDisciplinePlanForm() {
  const form = document.getElementById('discipline-plan-form');
  const editId = document.getElementById('plan-editing-id');
  const submitBtn = document.getElementById('plan-submit-btn');
  const cancelBtn = document.getElementById('plan-cancel-edit');
  if (!form) return;
  form.reset();
  const maxPct = document.getElementById('plan-max-pct');
  const maxEmo = document.getElementById('plan-max-emotion');
  if (maxPct) maxPct.value = '10';
  if (maxEmo) maxEmo.value = '3';
  if (editId) editId.value = '';
  if (submitBtn) submitBtn.textContent = '创建计划';
  if (cancelBtn) cancelBtn.hidden = true;
}

function fillDisciplinePlanForm(plan) {
  const editId = document.getElementById('plan-editing-id');
  const submitBtn = document.getElementById('plan-submit-btn');
  const cancelBtn = document.getElementById('plan-cancel-edit');
  if (!plan) return;
  const symEl = document.getElementById('plan-symbol');
  const dirEl = document.getElementById('plan-direction');
  const maxPct = document.getElementById('plan-max-pct');
  const maxEmo = document.getElementById('plan-max-emotion');
  const noteEl = document.getElementById('plan-note');
  if (symEl) symEl.value = plan.symbol || '';
  if (dirEl) dirEl.value = plan.direction || 'buy';
  if (maxPct) maxPct.value = Number(plan.maxPositionPct) || 10;
  if (maxEmo) maxEmo.value = Number(plan.maxEmotion) || 3;
  if (noteEl) noteEl.value = plan.note || '';
  if (editId) editId.value = plan.id || '';
  if (submitBtn) submitBtn.textContent = '保存修改';
  if (cancelBtn) cancelBtn.hidden = false;
}

function resetDisciplinePositionForm() {
  const form = document.getElementById('discipline-position-edit-form');
  const editSym = document.getElementById('pos-editing-symbol');
  const pctEl = document.getElementById('pos-edit-pct');
  const costEl = document.getElementById('pos-edit-cost');
  const titleEl = document.getElementById('pos-edit-title');
  if (!form) return;
  form.hidden = true;
  if (editSym) editSym.value = '';
  if (pctEl) pctEl.value = '';
  if (costEl) costEl.value = '';
  if (titleEl) titleEl.textContent = '修改模拟持仓';
}

function fillDisciplinePositionForm(position) {
  const form = document.getElementById('discipline-position-edit-form');
  const editSym = document.getElementById('pos-editing-symbol');
  const pctEl = document.getElementById('pos-edit-pct');
  const costEl = document.getElementById('pos-edit-cost');
  const titleEl = document.getElementById('pos-edit-title');
  if (!form || !position) return;
  const sym = String(position.symbol || '').trim().toUpperCase();
  if (editSym) editSym.value = sym;
  if (pctEl) pctEl.value = formatDisciplinePct(position.positionPct);
  if (costEl) {
    costEl.value = position.avgCost != null && Number(position.avgCost) > 0
      ? formatDisciplinePrice(position.avgCost)
      : '';
  }
  if (titleEl) titleEl.textContent = `修改模拟持仓 · ${sym}`;
  form.hidden = false;
}

/** 仓位占比统一保留 2 位小数（展示） */
function formatDisciplinePct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0.00';
  return v.toFixed(2);
}

/** 仓位占比归一化到 2 位小数（落账/计划/持仓写入） */
function roundDisciplinePct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

/** 股价金额统一 3 位小数 */
function roundDisciplinePrice(n) {
  const m = getDisciplineMarket();
  if (m && m.roundPrice) return m.roundPrice(n);
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * 1000) / 1000;
}

function formatDisciplinePrice(n) {
  const m = getDisciplineMarket();
  if (m && m.formatPrice) return m.formatPrice(n);
  const v = roundDisciplinePrice(n);
  if (v == null) return '';
  return v.toFixed(3);
}

/**
 * 手动修正模拟持仓（不写交易记录、不跑门禁）。
 * 用于纠错账面仓位%/成本；调仓仍应走「执行」落账。
 */
async function updateDisciplinePosition(symbol, patch) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return { ok: false, error: 'empty' };
  const state = await loadDisciplineState();
  const existing = state.positions && state.positions[sym];
  if (!existing) return { ok: false, error: 'not_found' };

  const nextPct = patch.positionPct != null ? Number(patch.positionPct) : Number(existing.positionPct);
  if (!Number.isFinite(nextPct) || nextPct <= 0 || nextPct > 100) {
    return { ok: false, error: 'bad_pct' };
  }

  let nextCost = existing.avgCost;
  if (Object.prototype.hasOwnProperty.call(patch, 'avgCost')) {
    if (patch.avgCost === '' || patch.avgCost == null) {
      nextCost = null;
    } else {
      const c = Number(patch.avgCost);
      if (!Number.isFinite(c) || c < 0) return { ok: false, error: 'bad_cost' };
      nextCost = c > 0 ? roundDisciplinePrice(c) : null;
    }
  }

  const positions = Object.assign({}, state.positions);
  positions[sym] = Object.assign({}, existing, {
    symbol: sym,
    positionPct: Math.round(nextPct * 100) / 100,
    avgCost: nextCost,
    updatedAt: Date.now(),
    manualEditAt: Date.now()
  });

  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.positions] = positions;
  await disciplineStorageSet(payload);

  // 若监控里已有该标的，同步成本（便于阈值告警）
  if (nextCost != null && nextCost > 0 && chrome && chrome.storage && chrome.storage.sync) {
    try {
      await new Promise((resolve) => {
        chrome.storage.sync.get('monitoredStocks', (data) => {
          const list = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];
          const row = list.find((s) => String(s.symbol || '').trim().toUpperCase() === sym);
          if (row) {
            row.costPrice = nextCost;
            chrome.storage.sync.set({ monitoredStocks: list }, resolve);
          } else {
            resolve();
          }
        });
      });
    } catch (e) { /* ignore */ }
  }

  return { ok: true, position: positions[sym] };
}

function renderDisciplinePositions(positions, userSectorMap, builtinSectorMap, priceMap) {
  const ul = document.getElementById('discipline-positions-list');
  const countEl = document.getElementById('discipline-positions-count');
  if (!ul) return;
  const entries = Object.keys(positions || {}).map((k) => {
    const p = positions[k];
    if (!p || typeof p !== 'object') return null;
    return Object.assign({}, p, { symbol: String(p.symbol || k).trim().toUpperCase() });
  }).filter(Boolean);
  const prices = priceMap || {};
  const calcLive = window.DisciplineEngine && window.DisciplineEngine.calcLivePositionMetrics;
  if (countEl) {
    countEl.textContent = entries.length ? `(${entries.length})` : '(空)';
  }
  if (entries.length === 0) {
    ul.innerHTML = '<li class="discipline-empty">暂无持仓</li>';
    return;
  }
  ul.innerHTML = entries
    .sort((a, b) => b.positionPct - a.positionPct)
    .map((p) => {
      const sym = String(p.symbol || '').trim().toUpperCase();
      const costVal = p.avgCost != null && Number(p.avgCost) > 0 ? formatDisciplinePrice(p.avgCost) : '';
      const cur = (getDisciplineMarket() && getDisciplineMarket().currencySymbol)
        ? getDisciplineMarket().currencySymbol(sym)
        : (getActiveMarketPack().currency || '$');
      const cost = costVal ? ` · 成本 ${cur}${costVal}` : '';
      const sector = window.DisciplineEngine.resolveSector(
        sym,
        userSectorMap || {},
        builtinSectorMap || {}
      ).sector;
      const symEsc = disciplineEscapeHtml(sym);
      const bookPct = formatDisciplinePct(p.positionPct);
      let pctLine = `${bookPct}%`;
      let liveMeta = '';
      if (calcLive) {
        const m = calcLive(p, prices[sym]);
        if (m.livePct != null && Math.abs(m.livePct - m.bookPct) >= 0.01) {
          pctLine = `账面 ${formatDisciplinePct(m.bookPct)}% → 市值约 ${formatDisciplinePct(m.livePct)}%`;
          if (m.pnlPct != null) {
            const sign = m.pnlPct >= 0 ? '+' : '';
            liveMeta = ` · 浮盈${sign}${formatDisciplinePct(m.pnlPct)}%`;
          }
        } else if (m.pnlPct != null) {
          const sign = m.pnlPct >= 0 ? '+' : '';
          liveMeta = ` · 浮盈${sign}${formatDisciplinePct(m.pnlPct)}%`;
        }
      }
      return `<li class="discipline-position-item" data-symbol="${symEsc}">
        <div class="discipline-position-main">
          <strong>${symEsc}</strong> ${pctLine} · ${disciplineEscapeHtml(sector)}${cost}${liveMeta}
        </div>
        <div class="discipline-position-actions">
          <button type="button" class="discipline-position-edit" data-symbol="${symEsc}" title="修改账面仓位与成本">修改</button>
          <button type="button" class="discipline-position-reeval" data-symbol="${symEsc}" title="标记需再评估（可粘贴消息）">标记再评估</button>
          <button type="button" class="discipline-position-remove" data-symbol="${symEsc}" title="移除持仓（计划保留）">移除</button>
        </div>
      </li>`;
    })
    .join('');
}

/**
 * 移除模拟持仓，并清理该标的关联数据：
 * 交易记录、告警、用户行业映射；价格监控中由纪律落账加入的条目一并移除。
 * 注意：open 计划保留（移除持仓 ≠ 关闭计划）。
 */
async function removeDisciplinePosition(symbol) {
  const sym = String(symbol || '').trim().toUpperCase();
  if (!sym) return { ok: false, error: 'empty' };

  const state = await loadDisciplineState();
  if (!state.positions[sym]) {
    return { ok: false, error: 'not_found' };
  }

  const positions = Object.assign({}, state.positions);
  delete positions[sym];

  const trades = (state.trades || []).filter(
    (t) => String(t.symbol || '').toUpperCase() !== sym
  );
  const tradeIds = {};
  (state.trades || []).forEach((t) => {
    if (String(t.symbol || '').toUpperCase() === sym && t.id) tradeIds[t.id] = true;
  });

  const alerts = (state.alerts || []).filter((a) => {
    if (String(a.symbol || '').toUpperCase() === sym) return false;
    if (a.tradeId && tradeIds[a.tradeId]) return false;
    return true;
  });

  const userSectorMap = Object.assign({}, state.userSectorMap || {});
  delete userSectorMap[sym];

  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.positions] = positions;
  payload[DISCIPLINE_STORAGE_KEYS.trades] = trades;
  payload[DISCIPLINE_STORAGE_KEYS.alerts] = alerts;
  payload[DISCIPLINE_STORAGE_KEYS.sectorMap] = userSectorMap;
  await disciplineStorageSet(payload);

  // 同步移除价格监控里「由纪律自动加入」的该标的；手动添加的保留
  await new Promise((resolve) => {
    chrome.storage.sync.get('monitoredStocks', (data) => {
      const list = (data.monitoredStocks || []).filter((s) => {
        if (String(s.symbol || '').toUpperCase() !== sym) return true;
        return s.source !== 'discipline';
      });
      chrome.storage.sync.set({ monitoredStocks: list }, () => {
        if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
        if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
        resolve();
      });
    });
  });

  return { ok: true, symbol: sym };
}


function renderDisciplineTrades(trades) {
  const ul = document.getElementById('discipline-trades-list');
  const countEl = document.getElementById('discipline-trades-count');
  if (!ul) return;
  const list = (trades || []).slice().sort((a, b) => b.timestamp - a.timestamp).slice(0, 20);
  if (countEl) {
    const total = (trades || []).length;
    countEl.textContent = total ? `(近${list.length}/${total})` : '(空)';
  }
  if (list.length === 0) {
    ul.innerHTML = '<li class="discipline-empty">暂无交易记录</li>';
    return;
  }
  const motiveLabels = window.DisciplineEngine.MOTIVE_LABELS;
  ul.innerHTML = list
    .map((t) => {
      const dir = t.direction === 'buy' ? '买入' : '卖出';
      const cur = (getDisciplineMarket() && getDisciplineMarket().currencySymbol)
        ? getDisciplineMarket().currencySymbol(t.symbol)
        : (getActiveMarketPack().currency || '$');
      const price = t.price != null && t.price !== '' ? ` @${cur}${formatDisciplinePrice(t.price)}` : '';
      const motiveText = motiveLabels[t.motive] || t.motive;
      return `<li>
        <strong>${disciplineEscapeHtml(t.symbol)}</strong> ${dir} ${formatDisciplinePct(t.positionPct)}%${price}
        · ${disciplineEscapeHtml(motiveText)} · 情绪${disciplineEscapeHtml(t.emotion)}
        · ${disciplineEscapeHtml(disciplineSessionLabel(t.marketSession))}
        <span class="discipline-meta">${disciplineEscapeHtml(disciplineFormatTime(t.timestamp))}</span>
      </li>`;
    })
    .join('');
}

/**
 * 告警呈现：显著展示优先级最高的 1-2 条；critical 无论如何都显著展示；其余收纳
 * info 级「通过」单独出现时正常展示；与更高优先级并存时优先收纳
 */
function pickDisciplineFeaturedAlerts(alerts) {
  const sorted = (alerts || []).slice().sort((a, b) => a.priority - b.priority);
  const critical = sorted.filter((a) => a.level === 'critical');
  const featured = critical.slice();

  sorted.forEach((a) => {
    if (a.level === 'critical') return;
    if (a.level === 'info' && a.ruleId === 'ok' && featured.length > 0) return;
    if (featured.length < 2) featured.push(a);
  });

  if (featured.length === 0) {
    return { featured: sorted.slice(0, 2), collapsed: sorted.slice(2) };
  }
  const featuredSet = new Set(featured);
  const collapsed = sorted.filter((a) => !featuredSet.has(a));
  return { featured, collapsed };
}

function enrichAlertForkAnalysis(alert, state) {
  if (!alert || alert.forkAnalysis) return alert;
  const engine = window.DisciplineEngine;
  if (!engine || typeof engine.analyzePriceDecisionFork !== 'function') return alert;
  const isPrice = alert.source === 'priceMonitor'
    || String(alert.ruleId || '').startsWith('price')
    || String(alert.ruleId || '').startsWith('dailyMove');
  if (!isPrice) return alert;
  const sym = String(alert.symbol || '').trim().toUpperCase();
  if (!sym) return alert;
  const pos = state && state.positions ? state.positions[sym] : null;
  const avgCost = (pos && pos.avgCost != null)
    ? Number(pos.avgCost)
    : (Number(alert.costPrice) || null);
  const analysis = engine.analyzePriceDecisionFork({
    symbol: sym,
    kind: alert.kind,
    pct: alert.pct,
    currentPrice: alert.currentPrice,
    avgCost,
    costPrice: alert.costPrice,
    plans: (state && state.plans) || [],
    rules: (state && state.rules) || {}
  });
  return Object.assign({}, alert, { forkAnalysis: analysis });
}

function renderAlertForkHtml(alert) {
  const fork = alert && alert.forkAnalysis;
  if (!fork || !fork.label) return '';
  const reasons = (fork.reasons || [])
    .map((r) => `<li>${disciplineEscapeHtml(r)}</li>`)
    .join('');
  return `<div class="discipline-fork-analysis">
    <strong>${disciplineEscapeHtml(fork.label)}</strong>
    ${reasons ? `<ul>${reasons}</ul>` : ''}
  </div>`;
}

function renderAlertForkActions(sym, alert) {
  const fork = alert && alert.forkAnalysis;
  if (!fork || !fork.preferredDirection) return '';
  const symEsc = disciplineEscapeHtml(sym);
  const alertIdAttr = disciplineEscapeHtml(alert.id || '');
  if (fork.preferredDirection === 'sell') {
    return `<button type="button" class="discipline-alert-cta primary" data-alert-action="fork-sell" data-symbol="${symEsc}" data-alert-id="${alertIdAttr}" data-motive="${disciplineEscapeHtml(fork.preferredMotive || 'stopLoss')}">倾向：减仓/止损落账</button>`;
  }
  if (fork.preferredDirection === 'buy') {
    return `<button type="button" class="discipline-alert-cta primary" data-alert-action="fork-buy" data-symbol="${symEsc}" data-alert-id="${alertIdAttr}" data-motive="${disciplineEscapeHtml(fork.preferredMotive || 'dip')}">倾向：计划内逢低（过门禁）</button>`;
  }
  return '';
}

function alertLevelClass(level) {
  if (level === 'critical') return 'discipline-alert-critical';
  if (level === 'warning') return 'discipline-alert-warning';
  return 'discipline-alert-info';
}

function prefillDisciplineTradeForm(symbol, options) {
  const opts = options || {};
  switchDisciplineTab('record');
  const symInput = document.getElementById('discipline-symbol');
  if (symInput && symbol) {
    symInput.value = symbol;
    symInput.dispatchEvent(new Event('change'));
  }
  const dirEl = document.getElementById('discipline-direction');
  if (dirEl && opts.direction) dirEl.value = opts.direction;
  const motiveEl = document.getElementById('discipline-motive');
  if (motiveEl && opts.motive) motiveEl.value = opts.motive;
  const fold = document.getElementById('stock-monitor');
  if (fold) fold.open = true;
}

function renderAlertItemHtml(a) {
  const unread = a.read === false ? ' discipline-alert-unread' : '';
  const isPrice = a.source === 'priceMonitor' || String(a.ruleId || '').startsWith('price') || String(a.ruleId || '').startsWith('dailyMove');
  const isReeval = a.source === 'positionReeval' || a.ruleId === 'positionReeval';
  const isPass = a.ruleId === 'ok' || (a.level === 'info' && String(a.title || '').indexOf('纪律检查通过') >= 0);
  const symRaw = String(a.symbol || '').trim().toUpperCase();
  const sym = disciplineEscapeHtml(symRaw);
  const alertIdAttr = disciplineEscapeHtml(a.id || '');
  let actions = '';
  let hint = '';
  if (isPrice) {
    const forkHtml = renderAlertForkHtml(a);
    hint = forkHtml + '<div class="discipline-alert-review-hint">提醒：先复盘纪律与计划，再决定是否调整持仓；不要因瞬时波动冲动下单。</div>';
    const forkCta = renderAlertForkActions(symRaw, a);
    actions = `<div class="discipline-alert-actions">
        ${forkCta}
        <button type="button" class="discipline-alert-cta" data-alert-action="review" data-symbol="${sym}">去复盘</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="trade" data-symbol="${sym}">考虑调仓落账</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="ai" data-symbol="${sym}" data-alert-id="${alertIdAttr}">AI 建议</button>
      </div>`;
  } else if (isReeval) {
    hint = '<div class="discipline-alert-review-hint">提醒：消息或计划变更后，先再评估再动作；可重建计划或调仓落账，不要口头决定。</div>';
    actions = `<div class="discipline-alert-actions">
        <button type="button" class="discipline-alert-cta" data-alert-action="review" data-symbol="${sym}">去复盘</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="plan" data-symbol="${sym}">重建计划</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="trade" data-symbol="${sym}">考虑调仓落账</button>
        <button type="button" class="discipline-alert-cta primary" data-alert-action="ai-reeval" data-symbol="${sym}" data-alert-id="${alertIdAttr}">AI 再评估</button>
      </div>`;
  } else if (symRaw) {
    // 未告警通过、以及其它带标的纪律告警：同样提供再评估入口
    hint = isPass
      ? '<div class="discipline-alert-review-hint">未触发门禁不等于无需思考。可用 AI 再评估一次持仓纪律。</div>'
      : '<div class="discipline-alert-review-hint">提醒：先复盘纪律与计划，再决定是否调整持仓。</div>';
    actions = `<div class="discipline-alert-actions">
        <button type="button" class="discipline-alert-cta" data-alert-action="review" data-symbol="${sym}">去复盘</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="plan" data-symbol="${sym}">看/建计划</button>
        <button type="button" class="discipline-alert-cta" data-alert-action="trade" data-symbol="${sym}">考虑调仓落账</button>
        <button type="button" class="discipline-alert-cta primary" data-alert-action="ai-reeval" data-symbol="${sym}" data-alert-id="${alertIdAttr}">AI 再评估</button>
      </div>`;
  }
  return `<li class="${alertLevelClass(a.level)}${unread}" data-alert-id="${alertIdAttr}">
    <strong>${disciplineEscapeHtml(a.title)}</strong>
    <span class="discipline-alert-level">${disciplineEscapeHtml(a.level)}</span>
    <div>${disciplineEscapeHtml(a.message)}</div>
    ${hint}
    ${actions}
    <span class="discipline-meta">${disciplineFormatTime(a.timestamp)}${a.read === false ? ' · 未读' : ''}</span>
  </li>`;
}

function buildPriceMonitorAiPrompt(symbol, alert) {
  const sym = String(symbol || (alert && alert.symbol) || '').trim().toUpperCase() || '该标的';
  const extra = alert && alert.message ? `告警内容：${alert.message}` : '';
  return [
    `我刚收到价格监控阈值告警，标的 ${sym}。`,
    extra,
    '请严格按下面三问回答（只谈纪律与行为，不要荐股、不要给具体买卖点/目标价）：',
    '问1：继续持有 —— 在什么纪律条件下成立？',
    '问2：减仓/止盈止损落账 —— 什么信号说明更符合我的规则？',
    '问3：等待计划 —— 是否应先回「计划/执行」补计划再动作？',
    '最后给 1 条今日可检查的行动，并明确提醒：若决定调仓，请到「执行」页落账，而不是口头决定。'
  ].filter(Boolean).join('\n');
}

function buildPositionReevalAiPrompt(symbol, alert) {
  const sym = String(symbol || (alert && alert.symbol) || '').trim().toUpperCase() || '该标的';
  const note = (alert && alert.newsNote) || '';
  const msg = alert && alert.message ? `告警/记录：${alert.message}` : '';
  const isPass = alert && (alert.ruleId === 'ok' || (alert.level === 'info' && String(alert.title || '').indexOf('纪律检查通过') >= 0));
  let reasonLine = '触发：我手动标记该持仓需再评估（可能因外部消息）。';
  if (alert && alert.reason === 'planClosed') {
    reasonLine = '触发：关闭计划后仍持有模拟仓位。';
  } else if (isPass) {
    reasonLine = '触发：纪律检查通过（未触发门禁告警），但我仍想做一次再评估。';
  } else if (alert && alert.level && alert.level !== 'info') {
    reasonLine = `触发：纪律告警（${alert.level}），我想再评估下一步是否符合规则。`;
  }
  return [
    `我需要对持仓/成交 ${sym} 做纪律再评估。`,
    reasonLine,
    msg,
    note ? `我提供的消息/备注：\n${note}` : (isPass ? '（无额外消息；请基于「已通过门禁」这一事实做行为复盘，不要假设未给出的利好/利空。）' : '（未粘贴具体消息，请只基于纪律与持仓行为框架提问式回答）'),
    '请严格按下面三问回答（只谈纪律与行为，不要荐股、不要给买卖点/目标价，不要解读未给出的消息事实）：',
    '问1：在现有计划与规则下，继续持有/维持本次操作需满足哪些纪律条件？',
    '问2：什么情况下更应先「补/重建计划」而不是立刻再调仓？',
    '问3：若下一步要调仓，落账前应自检哪 2 条规则（仓位/情绪/动机/冷静期等）？',
    '最后给 1 条今日可检查行动，并提醒：调仓请到「执行」页落账。'
  ].filter(Boolean).join('\n');
}

async function handlePriceMonitorAlertAction(action, symbol, alertId, extra) {
  const sym = String(symbol || '').trim().toUpperCase();
  const opts = extra || {};
  if (action === 'review') {
    switchDisciplineTab('review');
    return;
  }
  if (action === 'plan') {
    switchDisciplineTab('plan');
    const input = document.getElementById('plan-symbol');
    if (input && sym) {
      input.value = sym;
      input.focus();
    }
    return;
  }
  if (action === 'trade') {
    prefillDisciplineTradeForm(sym);
    return;
  }
  if (action === 'fork-sell') {
    prefillDisciplineTradeForm(sym, {
      direction: 'sell',
      motive: opts.motive || 'stopLoss'
    });
    return;
  }
  if (action === 'fork-buy') {
    prefillDisciplineTradeForm(sym, {
      direction: 'buy',
      motive: opts.motive || 'dip'
    });
    return;
  }
  if (action === 'ai' || action === 'ai-reeval') {
    switchDisciplineTab('review');
    let alertRec = null;
    try {
      const state = await loadDisciplineState();
      alertRec = (state.alerts || []).find((a) => a && a.id === alertId) || null;
    } catch (e) { /* ignore */ }
    const prompt = action === 'ai-reeval'
      ? buildPositionReevalAiPrompt(sym, alertRec)
      : buildPriceMonitorAiPrompt(sym, alertRec);
    setTimeout(() => {
      if (typeof window.sendAiAssistantMessage === 'function') {
        window.sendAiAssistantMessage(prompt, { bindLedger: true }).then(() => {
          showAiFollowTradeHint(sym);
        }).catch(() => {
          showAiFollowTradeHint(sym);
        });
      } else {
        const input = document.getElementById('chat-input');
        if (input) {
          input.value = prompt;
          input.focus();
        }
        window.alert('请先在复盘助手配置 API Key，然后发送问题。');
      }
    }, 80);
  }
}

function showAiFollowTradeHint(symbol) {
  const mount = document.getElementById('discipline-ai-mount') || document.getElementById('discipline-review-box');
  if (!mount) return;
  let bar = document.getElementById('discipline-ai-follow-trade');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'discipline-ai-follow-trade';
    bar.className = 'discipline-gate-pro-hint';
    mount.appendChild(bar);
  }
  const sym = String(symbol || '').trim().toUpperCase();
  bar.innerHTML = `看完建议后若决定调仓：请到「执行」页落账${sym ? '（已可填 ' + disciplineEscapeHtml(sym) + '）' : ''}，避免口头决定。<button type="button" id="discipline-ai-goto-trade">去执行落账</button>`;
  const btn = document.getElementById('discipline-ai-goto-trade');
  if (btn) {
    btn.onclick = () => {
      switchDisciplineTab('record');
      const input = document.getElementById('discipline-symbol');
      if (input && sym) {
        input.value = sym;
        input.dispatchEvent(new Event('change'));
      }
    };
  }
}

function buildMonthlyInterceptionReport(trades, alerts) {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthLabel = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthAlerts = (alerts || []).filter((a) => a && Number(a.timestamp) >= monthStart && a.ruleId !== 'ok');
  const monthTrades = (trades || []).filter((t) => t && Number(t.timestamp) >= monthStart);
  const critical = monthAlerts.filter((a) => a.level === 'critical').length;
  const warning = monthAlerts.filter((a) => a.level === 'warning').length;
  const forced = monthTrades.filter((t) => t.forcedOverride).length;
  const priceHits = monthAlerts.filter((a) => a.source === 'priceMonitor' || String(a.ruleId || '').startsWith('dailyMove') || String(a.ruleId || '').startsWith('price')).length;
  const highEmotion = monthTrades.filter((t) => Number(t.emotion) >= 4).length;

  let verdict = '';
  if (critical + forced + priceHits === 0 && monthTrades.length === 0) {
    verdict = '本月尚无足够样本。坚持计划→门禁→落账后，这里会显示「门禁替你挡了多少次」。';
  } else if (forced > critical && forced > 0) {
    verdict = `本月强制突破 ${forced} 次偏高。续费 Pro 的意义在于：把规则改成你真正愿意遵守的阈值，并拉长 30/90 日镜子，而不是多盯几只股票。`;
  } else if (critical + priceHits > 0) {
    verdict = `本月门禁/阈值提醒合计 ${critical + priceHits} 次。若没有这些提醒，你更可能在情绪高点加仓或无计划下单——这就是每月几美元买的「行为保险」。`;
  } else {
    verdict = `本月执行较稳（强制突破 ${forced}，高情绪 ${highEmotion}）。继续用长复盘看趋势；Pro 适合把固定模板改成你的规则。`;
  }

  return { monthLabel, critical, warning, forced, priceHits, highEmotion, tradeCount: monthTrades.length, verdict };
}

function renderMonthlyInterceptionHtml(report) {
  if (!report) return '';
  return `
    <div class="discipline-month-report" id="discipline-month-report">
      <h4>本月拦截价值 · ${disciplineEscapeHtml(report.monthLabel)}</h4>
      <ul class="discipline-month-report-stats">
        <li><strong>${report.critical}</strong><span>critical 告警</span></li>
        <li><strong>${report.forced}</strong><span>强制突破</span></li>
        <li><strong>${report.priceHits}</strong><span>价格阈值</span></li>
      </ul>
      <p class="discipline-month-report-verdict">${disciplineEscapeHtml(report.verdict)}</p>
      <p class="discipline-meta">高情绪成交 ${report.highEmotion} · 本月落账 ${report.tradeCount} · warning ${report.warning}</p>
    </div>
  `;
}

function disciplineDayKey(ts) {
  const d = new Date(Number(ts) || 0);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 近 N 日违规/强制突破序列（曲线用） */
function buildDisciplineDaySeries(trades, alerts, days) {
  const n = Math.max(7, Math.min(90, Number(days) || 30));
  const now = new Date();
  const keys = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    keys.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    );
  }
  const map = {};
  keys.forEach((k) => { map[k] = { day: k, critical: 0, warning: 0, forced: 0 }; });
  (trades || []).forEach((t) => {
    if (!t || !t.forcedOverride) return;
    const k = disciplineDayKey(t.timestamp);
    if (map[k]) map[k].forced += 1;
  });
  (alerts || []).forEach((a) => {
    if (!a || a.ruleId === 'ok') return;
    const k = disciplineDayKey(a.timestamp);
    if (!map[k]) return;
    if (a.level === 'critical') map[k].critical += 1;
    else if (a.level === 'warning') map[k].warning += 1;
  });
  return keys.map((k) => map[k]);
}

function renderDisciplineCurveSvg(series) {
  const pts = series || [];
  if (pts.length < 2) return '';
  const w = 560;
  const h = 120;
  const padL = 28;
  const padR = 8;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  let maxY = 1;
  pts.forEach((p) => {
    maxY = Math.max(maxY, p.critical + p.warning, p.forced);
  });
  const xAt = (i) => padL + (i / (pts.length - 1)) * plotW;
  const yAt = (v) => padT + plotH - (v / maxY) * plotH;
  const pathFor = (getter) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(getter(p)).toFixed(1)}`).join(' ');
  const first = pts[0].day.slice(5);
  const last = pts[pts.length - 1].day.slice(5);
  return `
    <div class="discipline-curve-wrap">
      <div class="discipline-curve-legend">
        <span class="discipline-curve-leg crit">critical+warning</span>
        <span class="discipline-curve-leg force">强制突破</span>
      </div>
      <svg class="discipline-curve-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="违规曲线">
        <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#cbd5e1" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#cbd5e1" />
        <text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#64748b">${maxY}</text>
        <text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" font-size="10" fill="#64748b">0</text>
        <text x="${padL}" y="${h - 4}" font-size="10" fill="#64748b">${first}</text>
        <text x="${padL + plotW}" y="${h - 4}" text-anchor="end" font-size="10" fill="#64748b">${last}</text>
        <path d="${pathFor((p) => p.critical + p.warning)}" fill="none" stroke="#dc2626" stroke-width="2" />
        <path d="${pathFor((p) => p.forced)}" fill="none" stroke="#ea580c" stroke-width="2" />
      </svg>
    </div>
  `;
}

function buildAnnualReportCard(trades, alerts, rollups, year) {
  const y = Number(year) || new Date().getFullYear();
  const nearFloor = disciplineMonthKey(Date.now() - DISCIPLINE_TRADE_RETENTION_MS);
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const mk = `${y}-${String(m).padStart(2, '0')}`;
    const fromDetail = summarizeMonthFromItems(mk, trades, alerts);
    const stored = (rollups && rollups[mk]) || null;
    // 近 90 天窗口内只信明细，避免旧 rollup 虚高污染
    const inNearWindow = mk >= nearFloor;
    let row;
    if (inNearWindow) {
      row = fromDetail;
    } else if (stored) {
      row = stored;
    } else {
      row = fromDetail;
    }
    months.push(row);
  }
  const totals = months.reduce((acc, r) => {
    acc.trades += r.trades || 0;
    acc.critical += r.critical || 0;
    acc.warning += r.warning || 0;
    acc.forced += r.forced || 0;
    acc.highEmotion += r.highEmotion || 0;
    acc.priceHits += r.priceHits || 0;
    return acc;
  }, { trades: 0, critical: 0, warning: 0, forced: 0, highEmotion: 0, priceHits: 0 });

  const health = window.DisciplineEngine.calcHealthScore(trades, alerts, 30);
  let worst = null;
  months.forEach((r) => {
    const score = (r.forced || 0) * 2 + (r.critical || 0);
    if (!worst || score > worst.score) worst = { monthKey: r.monthKey, score, forced: r.forced || 0, critical: r.critical || 0 };
  });

  let verdict = '';
  if (totals.trades === 0 && totals.critical === 0) {
    verdict = `${y} 年样本不足。持续落账后，成绩单会累积月度拦截与强制突破。`;
  } else if (totals.forced >= 5) {
    verdict = `${y} 年强制突破 ${totals.forced} 次偏多。建议用规则共创把阈值改成你愿意遵守的，而不是关掉门禁。`;
  } else if (totals.critical + totals.priceHits > 0) {
    verdict = `${y} 年门禁/阈值提醒 ${totals.critical + totals.priceHits} 次——这是行为保险生效的证据。`;
  } else {
    verdict = `${y} 年执行较稳。把成绩单当作续费前的镜子，而不是交易次数排行榜。`;
  }

  const reportText = [
    `【美股纪律执行器 · ${y} 年度纪律成绩单】`,
    verdict,
    '',
    `成交 ${totals.trades} · critical ${totals.critical} · warning ${totals.warning} · 强制突破 ${totals.forced}`,
    `高情绪 ${totals.highEmotion} · 价格阈值 ${totals.priceHits}`,
    `健康度（近30笔） ${health.score}（${health.label}）`,
    worst && worst.score > 0 ? `压力最大月份：${worst.monthKey}（强制 ${worst.forced} · critical ${worst.critical}）` : '',
    '',
    '月度：',
    ...months.filter((r) => (r.trades || 0) + (r.critical || 0) + (r.forced || 0) > 0).map((r) =>
      `${r.monthKey}: 成交${r.trades||0} crit${r.critical||0} 强制${r.forced||0}`
    ),
    '',
    '生成于 ' + new Date().toLocaleString()
  ].filter(Boolean).join('\n');

  return { year: y, months, totals, health, worst, verdict, reportText };
}

function renderAnnualReportHtml(card, isPro) {
  if (!card) return '';
  if (!isPro) {
    return `
      <div class="discipline-annual-report locked">
        <h4>年度纪律成绩单 · ${card.year}</h4>
        <p class="discipline-meta">Pro 可查看全年月度拦截与强制突破汇总（含 90 天外的月度折叠数据）。</p>
        <button type="button" id="discipline-unlock-annual" class="discipline-range-btn">解锁年度成绩单 · Pro</button>
      </div>
    `;
  }
  const monthBits = card.months
    .filter((r) => (r.trades || 0) + (r.critical || 0) + (r.forced || 0) > 0)
    .map((r) => `<li><strong>${disciplineEscapeHtml(r.monthKey)}</strong> 成交${r.trades || 0} · crit${r.critical || 0} · 强制${r.forced || 0}</li>`)
    .join('') || '<li class="discipline-meta">本年尚无样本月</li>';
  return `
    <div class="discipline-annual-report" id="discipline-annual-report">
      <div class="discipline-review-head">
        <h4>年度纪律成绩单 · ${card.year}</h4>
        <button type="button" id="discipline-copy-annual" class="discipline-copy-weekly">复制成绩单</button>
      </div>
      <ul class="discipline-month-report-stats">
        <li><strong>${card.totals.trades}</strong><span>成交</span></li>
        <li><strong>${card.totals.forced}</strong><span>强制突破</span></li>
        <li><strong>${card.totals.critical}</strong><span>critical</span></li>
      </ul>
      <p class="discipline-month-report-verdict">${disciplineEscapeHtml(card.verdict)}</p>
      <p class="discipline-meta">健康度 ${card.health.score} · ${disciplineEscapeHtml(card.health.label)} · 高情绪 ${card.totals.highEmotion} · 阈值 ${card.totals.priceHits}</p>
      <ul class="discipline-annual-months">${monthBits}</ul>
    </div>
  `;
}

async function exportDisciplineLedger() {
  const state = await loadDisciplineState();
  let monitoredStocks = [];
  try {
    const mon = await new Promise((resolve) => {
      chrome.storage.sync.get('monitoredStocks', resolve);
    });
    monitoredStocks = Array.isArray(mon.monitoredStocks)
      ? mon.monitoredStocks.map((s) => ({
        symbol: String(s.symbol || '').trim().toUpperCase(),
        market: s.market === 'cn' || s.market === 'us' ? s.market : undefined,
        costPrice: Number(s.costPrice) || 0,
        upperThreshold: Number(s.upperThreshold) || 5,
        lowerThreshold: Number(s.lowerThreshold) || 5,
        holdMode: s.holdMode === 'core' ? 'core' : 'active',
        currentPrice: Number(s.currentPrice) > 0 ? Number(s.currentPrice) : undefined,
        addedDate: s.addedDate || undefined,
        source: s.source || undefined
      })).filter((s) => s.symbol)
      : [];
  } catch (e) { /* ignore */ }

  const blob = {
    version: DISCIPLINE_LEDGER_VERSION,
    exportedAt: new Date().toISOString(),
    product: '纪律执行器',
    type: 'discipline-ledger',
    trades: state.trades || [],
    positions: state.positions || {},
    alerts: state.alerts || [],
    rules: state.storedRules || state.rules || {},
    plans: state.plans || [],
    monitoredStocks,
    sectorMap: state.userSectorMap || {},
    monthlyRollups: state.monthlyRollups || {}
  };
  const text = JSON.stringify(blob, null, 2);
  const file = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `discipline-ledger-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return blob;
}

const DISCIPLINE_LEDGER_MAX_BYTES = 5 * 1024 * 1024;
const DISCIPLINE_LEDGER_MAX_TRADES = 5000;
const DISCIPLINE_LEDGER_MAX_ALERTS = 2000;
const DISCIPLINE_LEDGER_MAX_PLANS = 500;

function disciplineIsPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.toString.call(v) === '[object Object]';
}

function disciplineSanitizePlainObject(obj, maxKeys) {
  if (!disciplineIsPlainObject(obj)) return {};
  const out = {};
  const keys = Object.keys(obj).slice(0, maxKeys || 500);
  keys.forEach((k) => {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    out[k] = obj[k];
  });
  return out;
}

function sanitizeImportedTrade(t) {
  if (!disciplineIsPlainObject(t)) return null;
  const symbol = String(t.symbol || '').trim().toUpperCase();
  const ts = Number(t.timestamp);
  if (!symbol || !DISCIPLINE_SYMBOL_RE.test(symbol) || !Number.isFinite(ts) || ts <= 0) return null;
  return {
    id: t.id ? String(t.id).slice(0, 64) : ('dt_imp_' + ts + '_' + Math.random().toString(36).slice(2, 8)),
    symbol,
    direction: t.direction === 'sell' ? 'sell' : 'buy',
    price: t.price == null || t.price === '' ? null : Number(t.price),
    positionPct: Number(t.positionPct) || 0,
    motive: String(t.motive || 'rebalance').slice(0, 32),
    emotion: Math.min(5, Math.max(1, Number(t.emotion) || 2)),
    marketSession: ['preMarket', 'afterHours', 'regular'].indexOf(t.marketSession) >= 0 ? t.marketSession : 'regular',
    timestamp: ts,
    planId: t.planId ? String(t.planId).slice(0, 64) : undefined,
    forcedOverride: !!t.forcedOverride,
    overrideNote: t.overrideNote ? String(t.overrideNote).slice(0, 200) : undefined
  };
}

function sanitizeImportedAlert(a) {
  if (!disciplineIsPlainObject(a)) return null;
  const ts = Number(a.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return {
    id: a.id ? String(a.id).slice(0, 64) : ('da_imp_' + ts + '_' + Math.random().toString(36).slice(2, 6)),
    level: a.level === 'critical' || a.level === 'warning' || a.level === 'info' ? a.level : 'info',
    title: String(a.title || '告警').slice(0, 120),
    message: String(a.message || '').slice(0, 500),
    ruleId: String(a.ruleId || 'imported').slice(0, 64),
    priority: Number(a.priority) || 9,
    symbol: a.symbol ? String(a.symbol).trim().toUpperCase().slice(0, 12) : '',
    tradeId: a.tradeId ? String(a.tradeId).slice(0, 64) : undefined,
    timestamp: ts,
    read: !!a.read,
    source: a.source ? String(a.source).slice(0, 32) : undefined
  };
}

function sanitizeImportedPlan(p) {
  if (!disciplineIsPlainObject(p)) return null;
  const symbol = String(p.symbol || '').trim().toUpperCase();
  if (!symbol || !DISCIPLINE_SYMBOL_RE.test(symbol)) return null;
  const base = {
    id: p.id ? String(p.id).slice(0, 64) : ('dp_imp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
    symbol,
    direction: p.direction === 'sell' || p.direction === 'any' ? p.direction : 'buy',
    maxPositionPct: Number(p.maxPositionPct) || 10,
    maxEmotion: Math.min(5, Math.max(1, Number(p.maxEmotion) || 3)),
    allowedMotives: Array.isArray(p.allowedMotives) ? p.allowedMotives.slice(0, 12).map((x) => String(x).slice(0, 32)) : undefined,
    note: String(p.note || '').slice(0, 200),
    status: p.status === 'closed' ? 'closed' : 'open',
    createdAt: Number(p.createdAt) || Date.now(),
    closedAt: p.closedAt ? Number(p.closedAt) : undefined,
    lastFilledTradeId: p.lastFilledTradeId ? String(p.lastFilledTradeId).slice(0, 64) : undefined,
    lastFilledAt: p.lastFilledAt ? Number(p.lastFilledAt) : undefined
  };
  if (p.market === 'us' || p.market === 'cn') {
    base.market = p.market;
    return base;
  }
  return disciplineTagMarket(base, symbol);
}

function sanitizeImportedRollups(map) {
  const src = disciplineSanitizePlainObject(map, DISCIPLINE_ROLLUP_KEEP_MONTHS + 5);
  const out = {};
  Object.keys(src).forEach((mk) => {
    if (!/^\d{4}-\d{2}$/.test(mk)) return;
    const r = src[mk];
    if (!disciplineIsPlainObject(r)) return;
    out[mk] = {
      monthKey: mk,
      trades: Math.max(0, Number(r.trades) || 0),
      critical: Math.max(0, Number(r.critical) || 0),
      warning: Math.max(0, Number(r.warning) || 0),
      forced: Math.max(0, Number(r.forced) || 0),
      highEmotion: Math.max(0, Number(r.highEmotion) || 0),
      priceHits: Math.max(0, Number(r.priceHits) || 0),
      alertsSealed: !!r.alertsSealed,
      updatedAt: Number(r.updatedAt) || Date.now()
    };
  });
  return out;
}

function validateAndNormalizeLedgerPayload(data, fileSize) {
  if (fileSize > DISCIPLINE_LEDGER_MAX_BYTES) {
    return { ok: false, error: `文件过大（上限 ${Math.round(DISCIPLINE_LEDGER_MAX_BYTES / 1024 / 1024)}MB）` };
  }
  if (!disciplineIsPlainObject(data)) return { ok: false, error: '无效账本' };
  if (Object.prototype.hasOwnProperty.call(data, '__proto__')) {
    return { ok: false, error: '账本含非法字段' };
  }
  const rawTrades = Array.isArray(data.trades) ? data.trades : [];
  const rawAlerts = Array.isArray(data.alerts) ? data.alerts : [];
  const rawPlans = Array.isArray(data.plans) ? data.plans : [];
  if (rawTrades.length > DISCIPLINE_LEDGER_MAX_TRADES) {
    return { ok: false, error: `成交条数过多（上限 ${DISCIPLINE_LEDGER_MAX_TRADES}）` };
  }
  if (rawAlerts.length > DISCIPLINE_LEDGER_MAX_ALERTS) {
    return { ok: false, error: `告警条数过多（上限 ${DISCIPLINE_LEDGER_MAX_ALERTS}）` };
  }
  if (rawPlans.length > DISCIPLINE_LEDGER_MAX_PLANS) {
    return { ok: false, error: `计划条数过多（上限 ${DISCIPLINE_LEDGER_MAX_PLANS}）` };
  }
  const trades = rawTrades.map(sanitizeImportedTrade).filter(Boolean);
  const alerts = rawAlerts.map(sanitizeImportedAlert).filter(Boolean);
  const plans = rawPlans.map(sanitizeImportedPlan).filter(Boolean);
  const positionsIn = disciplineSanitizePlainObject(data.positions, 200);
  const positions = {};
  Object.keys(positionsIn).forEach((sym) => {
    const s = String(sym).trim().toUpperCase();
    if (!DISCIPLINE_SYMBOL_RE.test(s)) return;
    const p = positionsIn[sym];
    if (!disciplineIsPlainObject(p)) return;
    positions[s] = {
      symbol: s,
      positionPct: Number(p.positionPct) || 0,
      avgCost: p.avgCost == null ? null : Number(p.avgCost),
      costWeightPct: p.costWeightPct == null ? undefined : Number(p.costWeightPct),
      updatedAt: Number(p.updatedAt) || Date.now()
    };
  });
  const sectorMap = {};
  const sectorIn = disciplineSanitizePlainObject(data.sectorMap, 500);
  Object.keys(sectorIn).forEach((sym) => {
    const s = String(sym).trim().toUpperCase();
    if (!DISCIPLINE_SYMBOL_RE.test(s)) return;
    sectorMap[s] = String(sectorIn[sym]).slice(0, 32);
  });
  const rules = disciplineSanitizePlainObject(data.rules, 40);
  const monthlyRollups = sanitizeImportedRollups(data.monthlyRollups || {});
  const rawMonitors = Array.isArray(data.monitoredStocks)
    ? data.monitoredStocks
    : (Array.isArray(data.stocks) ? data.stocks : []);
  const monitoredStocks = rawMonitors.slice(0, 500);
  return { ok: true, trades, alerts, plans, positions, rules, sectorMap, monthlyRollups, monitoredStocks };
}

function dedupePlansById(plans) {
  const byId = {};
  (plans || []).forEach((p) => {
    if (!p) return;
    const id = p.id || ('anon_' + p.symbol + '_' + p.createdAt);
    byId[id] = p;
  });
  return Object.keys(byId).map((k) => byId[k]);
}

/**
 * 导入计划快照（可与监控导入同步调用）
 * @param {object[]} plans
 * @param {'merge'|'replace'} mode
 * @param {{ scope?: 'active'|'all', market?: string }} options
 */
async function importDisciplinePlansSnapshot(plans, mode, options) {
  const opts = options || {};
  const scope = opts.scope === 'all' ? 'all' : 'active';
  const market = opts.market || getActiveDisciplineMarket();
  const m = getDisciplineMarket();
  const incoming = (plans || [])
    .map(sanitizeImportedPlan)
    .filter(Boolean)
    .filter((p) => {
      if (scope === 'all') return true;
      if (m && m.matchesMarket) return m.matchesMarket(p, market);
      return true;
    });

  const state = await loadDisciplineState();
  let next;
  if (mode === 'replace') {
    if (scope === 'all') {
      next = dedupePlansById(incoming);
    } else {
      const other = (state.plans || []).filter((p) => {
        if (!m || !m.matchesMarket) return false;
        return !m.matchesMarket(p, market);
      });
      next = dedupePlansById(other.concat(incoming));
    }
  } else {
    next = dedupePlansById((state.plans || []).concat(incoming));
  }

  const payload = {};
  payload[DISCIPLINE_STORAGE_KEYS.plans] = next;
  await disciplineStorageSet(payload);
  return { ok: true, imported: incoming.length, total: next.length };
}

/**
 * @param {File} file
 * @param {'merge'|'replace'} mode
 */
async function importDisciplineLedger(file, mode) {
  if (!file) return { ok: false, error: '未选择文件' };
  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: 'JSON 解析失败' };
  }
  const normalized = validateAndNormalizeLedgerPayload(data, file.size || text.length);
  if (!normalized.ok) return normalized;

  const { trades, alerts, plans, positions, rules, sectorMap, monthlyRollups, monitoredStocks } = normalized;
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;

  if (mode === 'replace' && !isPro) {
    return { ok: false, error: '覆盖导入需 Pro。Free 仅支持合并导入；请先导出备份，或升级后再覆盖。' };
  }

  if (mode === 'merge') {
    const cur = await loadDisciplineState();
    const byId = {};
    (cur.trades || []).concat(trades).forEach((t) => {
      if (t && t.id) byId[t.id] = t;
      else if (t) byId['anon_' + t.timestamp + '_' + t.symbol] = t;
    });
    const mergedTrades = Object.keys(byId).map((k) => byId[k]);
    const alertById = {};
    (cur.alerts || []).concat(alerts).forEach((a) => {
      if (a && a.id) alertById[a.id] = a;
    });
    const mergedAlerts = Object.keys(alertById).map((k) => alertById[k]).slice(0, 200);
    const mergedPlans = dedupePlansById((cur.plans || []).concat(plans));
    const pruned = await pruneDisciplineTradesWithRollups(mergedTrades, mergedAlerts);
    const payload = {};
    payload[DISCIPLINE_STORAGE_KEYS.trades] = pruned.trades;
    payload[DISCIPLINE_STORAGE_KEYS.alerts] = mergedAlerts;
    payload[DISCIPLINE_STORAGE_KEYS.positions] = Object.assign({}, cur.positions, positions);
    payload[DISCIPLINE_STORAGE_KEYS.plans] = mergedPlans;
    payload[DISCIPLINE_STORAGE_KEYS.sectorMap] = Object.assign({}, cur.userSectorMap, sectorMap);
    // 旧月保留已有 rollup；近窗与当月以 prune 结果为准
    payload[DISCIPLINE_STORAGE_KEYS.monthlyRollups] = Object.assign({}, monthlyRollups, cur.monthlyRollups, pruned.monthlyRollups);
    if (isPro && Object.keys(rules).length) {
      const mergedRules = window.DisciplineEngine.getMergedRules(
        window.DisciplineEngine.pickProRuleFields(rules)
      );
      const market = getActiveDisciplineMarket();
      const existingRm = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.rulesByMarket]);
      let byMarket = existingRm[DISCIPLINE_STORAGE_KEYS.rulesByMarket];
      if (!byMarket || typeof byMarket !== 'object') byMarket = {};
      byMarket = Object.assign({}, byMarket, { [market]: mergedRules });
      payload[DISCIPLINE_STORAGE_KEYS.rulesByMarket] = byMarket;
      if (market === 'us') payload[DISCIPLINE_STORAGE_KEYS.rules] = mergedRules;
    }
    await disciplineStorageSet(payload);
  } else {
    const pruned = await pruneDisciplineTradesWithRollups(trades, alerts);
    const payload = {};
    payload[DISCIPLINE_STORAGE_KEYS.trades] = pruned.trades;
    payload[DISCIPLINE_STORAGE_KEYS.alerts] = alerts.slice(0, 200);
    payload[DISCIPLINE_STORAGE_KEYS.positions] = positions;
    payload[DISCIPLINE_STORAGE_KEYS.plans] = dedupePlansById(plans);
    payload[DISCIPLINE_STORAGE_KEYS.sectorMap] = sectorMap;
    payload[DISCIPLINE_STORAGE_KEYS.monthlyRollups] = Object.assign({}, monthlyRollups, pruned.monthlyRollups);
    if (isPro && Object.keys(rules).length) {
      const mergedRules = window.DisciplineEngine.getMergedRules(
        window.DisciplineEngine.pickProRuleFields(rules)
      );
      const market = getActiveDisciplineMarket();
      const existingRm = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.rulesByMarket]);
      let byMarket = existingRm[DISCIPLINE_STORAGE_KEYS.rulesByMarket];
      if (!byMarket || typeof byMarket !== 'object') byMarket = {};
      byMarket = Object.assign({}, byMarket, { [market]: mergedRules });
      payload[DISCIPLINE_STORAGE_KEYS.rulesByMarket] = byMarket;
      if (market === 'us') payload[DISCIPLINE_STORAGE_KEYS.rules] = mergedRules;
    }
    await disciplineStorageSet(payload);
  }

  let monitorResult = null;
  if (monitoredStocks && monitoredStocks.length && typeof window.importMonitoredStocksPayload === 'function') {
    // 账本含监控：按相同 merge/replace 同步；全局列表用 JSON 包装
    try {
      const pack = JSON.stringify({
        version: 2,
        type: 'monitoredStocks',
        scope: 'all',
        stocks: monitoredStocks,
        monitoredStocks
      });
      monitorResult = await window.importMonitoredStocksPayload(pack, mode, { scope: 'all' });
    } catch (e) {
      monitorResult = { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  return { ok: true, mode, monitorResult };
}

/** @returns {'merge'|'replace'|null} */
function promptLedgerImportMode(isPro) {
  const tip = isPro
    ? '账本导入方式（输入英文）：\nmerge = 合并\nreplace = 覆盖（会清空当前账本）\ncancel = 取消'
    : '账本导入方式（输入英文）：\nmerge = 合并\ncancel = 取消\n（覆盖导入需 Pro）';
  const raw = window.prompt(tip, 'merge');
  if (raw == null) return null;
  const v = String(raw).trim().toLowerCase();
  if (!v || v === 'cancel' || v === 'c') return null;
  if (v === 'merge' || v === 'm') return 'merge';
  if (v === 'replace' || v === 'r') return 'replace';
  alert('未识别的选项，已取消。请输入 merge / replace / cancel');
  return null;
}

function exportDisciplineRuleTemplate() {
  const formRules = readDisciplineRulesFromForm();
  const pack = {
    version: 1,
    type: 'discipline-rule-template',
    exportedAt: new Date().toISOString(),
    label: '我的规则模板',
    rules: window.DisciplineEngine.pickProRuleFields(formRules)
  };
  const text = JSON.stringify(pack, null, 2);
  const file = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = `discipline-rules-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return pack;
}

function readDisciplineRulesFromForm() {
  return {
    hardBlockOnCritical: !!(document.getElementById('rule-hardBlockOnCritical') || {}).checked,
    requireTradePlan: !!(document.getElementById('rule-requireTradePlan') || {}).checked,
    confirmCooldownSeconds: Number((document.getElementById('rule-confirmCooldownSeconds') || {}).value),
    singlePositionCapPct: Number((document.getElementById('rule-singlePositionCapPct') || {}).value),
    sectorCapPct: Number((document.getElementById('rule-sectorCapPct') || {}).value),
    stopLossPct: Number((document.getElementById('rule-stopLossPct') || {}).value),
    takeProfitPct: Number((document.getElementById('rule-takeProfitPct') || {}).value),
    emotionAlertThreshold: Number((document.getElementById('rule-emotionAlertThreshold') || {}).value),
    cooldownHours: Number((document.getElementById('rule-cooldownHours') || {}).value),
    afterHoursSizeWarningPct: Number((document.getElementById('rule-afterHoursSizeWarningPct') || {}).value),
    averagingDownDropPct: Number((document.getElementById('rule-averagingDownDropPct') || {}).value),
    revengeTradeCooldownMinutes: Number((document.getElementById('rule-revengeTradeCooldownMinutes') || {}).value),
    maxDailyTrades: Number((document.getElementById('rule-maxDailyTrades') || {}).value),
    pdtAccountEquity: Number((document.getElementById('rule-pdtAccountEquity') || {}).value),
    pdtLookbackTradingDays: Number((document.getElementById('rule-pdtLookbackTradingDays') || {}).value),
    isMarginAccount: !!(document.getElementById('rule-isMarginAccount') || {}).checked,
    pdtEnabled: !!(document.getElementById('rule-pdtEnabled') || {}).checked
  };
}

async function buildRuleCocreateMessage() {
  const state = await loadDisciplineState();
  const month = buildMonthlyInterceptionReport(state.trades, state.alerts);
  const template = window.DisciplineEngine.pickProRuleFields(state.storedRules || state.rules);
  return [
    '【规则共创】美股纪律执行器',
    `希望作者帮我根据本月数据调规则阈值。`,
    `本月：${month.monthLabel} · critical ${month.critical} · 强制突破 ${month.forced} · 阈值 ${month.priceHits}`,
    month.verdict,
    '',
    '当前 Pro 规则（可改）：',
    JSON.stringify(template, null, 2),
    '',
    `联系：mackliu007@gmail.com`
  ].join('\n');
}

function showDisciplineSubmitResult(alertRecords) {
  const box = document.getElementById('discipline-submit-result');
  if (!box) return;
  if (!alertRecords || alertRecords.length === 0) {
    box.hidden = true;
    return;
  }
  const { featured, collapsed } = pickDisciplineFeaturedAlerts(alertRecords);
  let html = '<div class="discipline-result-title">本次检测结果</div><ul class="discipline-result-list">';
  html += featured.map(renderAlertItemHtml).join('');
  html += '</ul>';
  if (collapsed.length > 0) {
    html += `<details class="discipline-more-alerts"><summary>查看全部 ${alertRecords.length} 条提醒</summary><ul>`;
    html += alertRecords.map(renderAlertItemHtml).join('');
    html += '</ul></details>';
  }
  box.innerHTML = html;
  box.hidden = false;
}

function countDisciplineUnread(alerts) {
  return (alerts || []).filter((a) => a && a.read === false && a.ruleId !== 'ok' && a.id && a.title).length;
}

function updateDisciplineAlertBadges(alerts) {
  const unread = countDisciplineUnread(alerts);
  const tabBadge = document.getElementById('discipline-alert-badge');
  if (tabBadge) {
    if (unread > 0) {
      tabBadge.hidden = false;
      tabBadge.textContent = unread > 99 ? '99+' : String(unread);
    } else {
      tabBadge.hidden = true;
    }
  }
  const hint = document.getElementById('discipline-unread-hint');
  if (hint) {
    hint.textContent = unread > 0 ? `未读 ${unread} 条` : '全部已读';
  }

  // 插件图标角标（需 manifest action；失败时静默忽略）
  try {
    if (chrome.action && chrome.action.setBadgeText) {
      chrome.action.setBadgeText({ text: unread > 0 ? (unread > 99 ? '99+' : String(unread)) : '' });
      chrome.action.setBadgeBackgroundColor({ color: '#e74c3c' });
    }
  } catch (e) {
    // ignore
  }
}

function renderDisciplineHealth(trades, alerts) {
  const scoreEl = document.getElementById('discipline-health-score');
  const labelEl = document.getElementById('discipline-health-label');
  const detailEl = document.getElementById('discipline-health-detail');
  const wrap = document.getElementById('discipline-health');
  if (!scoreEl || !window.DisciplineEngine.calcHealthScore) return;

  const health = window.DisciplineEngine.calcHealthScore(trades, alerts, 30);
  scoreEl.textContent = String(health.score);
  if (labelEl) labelEl.textContent = health.label;
  if (detailEl) {
    detailEl.textContent = health.sampleSize === 0
      ? '完成交易记录后将根据近 30 笔评估'
      : `近 ${health.sampleSize} 笔中 ${health.badCount} 笔触发 warning/critical`;
  }
  if (wrap) {
    wrap.classList.remove('health-good', 'health-mid', 'health-low');
    if (health.score >= 70) wrap.classList.add('health-good');
    else if (health.score >= 40) wrap.classList.add('health-mid');
    else wrap.classList.add('health-low');
  }
}

function isValidDisciplineAlert(a) {
  return !!(a && typeof a === 'object' && a.id && a.title);
}

function renderDisciplineAlerts(alerts, state) {
  const ul = document.getElementById('discipline-alerts-list');
  if (!ul) return;
  const list = (alerts || [])
    .filter(isValidDisciplineAlert)
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 50);
  updateDisciplineAlertBadges(alerts);
  if (list.length === 0) {
    ul.innerHTML = '<li class="discipline-empty">暂无告警</li>';
    return;
  }
  const enriched = list.map((a) => enrichAlertForkAnalysis(a, state));
  ul.innerHTML = enriched.map(renderAlertItemHtml).join('');
}

function fillDisciplineRulesForm(rules) {
  const map = {
    'rule-singlePositionCapPct': 'singlePositionCapPct',
    'rule-sectorCapPct': 'sectorCapPct',
    'rule-stopLossPct': 'stopLossPct',
    'rule-takeProfitPct': 'takeProfitPct',
    'rule-emotionAlertThreshold': 'emotionAlertThreshold',
    'rule-cooldownHours': 'cooldownHours',
    'rule-afterHoursSizeWarningPct': 'afterHoursSizeWarningPct',
    'rule-averagingDownDropPct': 'averagingDownDropPct',
    'rule-revengeTradeCooldownMinutes': 'revengeTradeCooldownMinutes',
    'rule-maxDailyTrades': 'maxDailyTrades',
    'rule-pdtAccountEquity': 'pdtAccountEquity',
    'rule-pdtLookbackTradingDays': 'pdtLookbackTradingDays',
    'rule-confirmCooldownSeconds': 'confirmCooldownSeconds'
  };
  Object.keys(map).forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = rules[map[id]];
  });
  const marginEl = document.getElementById('rule-isMarginAccount');
  if (marginEl) marginEl.checked = !!rules.isMarginAccount;
  const pdtEl = document.getElementById('rule-pdtEnabled');
  if (pdtEl) pdtEl.checked = rules.pdtEnabled !== false;
  const hardEl = document.getElementById('rule-hardBlockOnCritical');
  if (hardEl) hardEl.checked = rules.hardBlockOnCritical !== false;
  const reqPlanEl = document.getElementById('rule-requireTradePlan');
  if (reqPlanEl) reqPlanEl.checked = rules.requireTradePlan !== false;
  _disciplineActivePresetId = findMatchingDisciplinePresetId(rules) || '';
  renderDisciplineRulePresetButtons();
  renderDisciplineUserRulePresets().then(async () => {
    if (_disciplineActivePresetId) {
      setDisciplineActivePreset(_disciplineActivePresetId);
      return;
    }
    try {
      const userId = await findMatchingUserPresetId(rules);
      if (userId) setDisciplineActivePreset(userId);
      else syncUpdateUserPresetButton();
    } catch (e) {
      syncUpdateUserPresetButton();
    }
  });
}

async function findMatchingUserPresetId(rules) {
  const list = await loadUserRulePresetsForActiveMarket();
  if (!list.length || !window.DisciplineEngine) return '';
  const merged = window.DisciplineEngine.getMergedRules
    ? window.DisciplineEngine.getMergedRules(rules || {})
    : (rules || {});
  const pick = window.DisciplineEngine.pickProRuleFields
    ? window.DisciplineEngine.pickProRuleFields(merged)
    : merged;
  for (const p of list) {
    const pr = (p && p.rules) || {};
    const keys = Object.keys(pr);
    if (!keys.length) continue;
    const ok = keys.every((k) => {
      if (getActiveDisciplineMarket() === 'cn' && k === 'pdtEnabled') return true;
      const a = pr[k];
      const b = pick[k];
      if (typeof a === 'boolean' || typeof b === 'boolean') return !!a === !!b;
      if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
      return a === b;
    });
    if (ok) return p.id;
  }
  return '';
}

function collectDisciplineRulesFromForm() {
  const partial = {
    hardBlockOnCritical: !!(document.getElementById('rule-hardBlockOnCritical') || {}).checked,
    requireTradePlan: !!(document.getElementById('rule-requireTradePlan') || {}).checked,
    singlePositionCapPct: Number((document.getElementById('rule-singlePositionCapPct') || {}).value),
    sectorCapPct: Number((document.getElementById('rule-sectorCapPct') || {}).value),
    stopLossPct: Number((document.getElementById('rule-stopLossPct') || {}).value),
    takeProfitPct: Number((document.getElementById('rule-takeProfitPct') || {}).value),
    emotionAlertThreshold: Number((document.getElementById('rule-emotionAlertThreshold') || {}).value),
    cooldownHours: Number((document.getElementById('rule-cooldownHours') || {}).value),
    afterHoursSizeWarningPct: Number((document.getElementById('rule-afterHoursSizeWarningPct') || {}).value),
    averagingDownDropPct: Number((document.getElementById('rule-averagingDownDropPct') || {}).value),
    revengeTradeCooldownMinutes: Number((document.getElementById('rule-revengeTradeCooldownMinutes') || {}).value),
    maxDailyTrades: Number((document.getElementById('rule-maxDailyTrades') || {}).value),
    pdtAccountEquity: Number((document.getElementById('rule-pdtAccountEquity') || {}).value),
    pdtLookbackTradingDays: Number((document.getElementById('rule-pdtLookbackTradingDays') || {}).value),
    confirmCooldownSeconds: Number((document.getElementById('rule-confirmCooldownSeconds') || {}).value),
    isMarginAccount: !!(document.getElementById('rule-isMarginAccount') || {}).checked,
    pdtEnabled: !!(document.getElementById('rule-pdtEnabled') || {}).checked
  };
  if (getActiveDisciplineMarket() === 'cn') {
    partial.pdtEnabled = false;
  }
  return window.DisciplineEngine.pickProRuleFields
    ? window.DisciplineEngine.pickProRuleFields(
      window.DisciplineEngine.getMergedRules(partial)
    )
    : partial;
}

/**
 * @returns {Promise<object[]>}
 */
async function loadUserRulePresetsForActiveMarket() {
  const market = getActiveDisciplineMarket();
  const data = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.userRulePresetsByMarket]);
  const byMarket = data[DISCIPLINE_STORAGE_KEYS.userRulePresetsByMarket];
  if (!byMarket || typeof byMarket !== 'object') return [];
  const list = byMarket[market];
  return Array.isArray(list) ? list.slice() : [];
}

/**
 * @param {object[]} list
 */
async function saveUserRulePresetsForActiveMarket(list) {
  const market = getActiveDisciplineMarket();
  const data = await disciplineStorageGet([DISCIPLINE_STORAGE_KEYS.userRulePresetsByMarket]);
  let byMarket = data[DISCIPLINE_STORAGE_KEYS.userRulePresetsByMarket];
  if (!byMarket || typeof byMarket !== 'object') byMarket = {};
  byMarket = Object.assign({}, byMarket, { [market]: list || [] });
  await disciplineStorageSet({ [DISCIPLINE_STORAGE_KEYS.userRulePresetsByMarket]: byMarket });
}

function makeUserRulePresetId() {
  return `user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function renderDisciplineUserRulePresets() {
  const host = document.getElementById('discipline-user-preset-buttons');
  if (!host) return;
  const list = await loadUserRulePresetsForActiveMarket();
  syncUpdateUserPresetButton();
  if (!list.length) {
    host.innerHTML = '<p class="discipline-meta" id="discipline-user-preset-empty">暂无自定义规则。调好下方参数后点「另存为我的规则」。</p>';
    return;
  }
  host.innerHTML = list.map((p) => {
    const id = disciplineEscapeHtml(p.id);
    const active = _disciplineActivePresetId === p.id ? ' active' : '';
    const blurb = p.blurb
      ? disciplineEscapeHtml(p.blurb)
      : '自定义参数包 · 点击应用';
    const updated = p.updatedAt
      ? `<span class="discipline-user-preset-time">${disciplineEscapeHtml(disciplineFormatTime(p.updatedAt))}</span>`
      : '';
    return `<div class="discipline-user-preset-card${active}" data-user-preset-id="${id}">
      <button type="button" class="discipline-preset-card is-mine rule-pro-field${active}" data-user-preset-apply="${id}" title="${blurb}" aria-pressed="${active ? 'true' : 'false'}">
        <em class="discipline-preset-origin">我的</em>
        <strong>${disciplineEscapeHtml(p.label || '未命名')}</strong>
        <span>${blurb}</span>
        ${updated}
      </button>
      <div class="discipline-user-preset-tools">
        <button type="button" class="discipline-range-btn" data-user-preset-rename="${id}">改名</button>
        <button type="button" class="discipline-range-btn" data-user-preset-delete="${id}">删除</button>
      </div>
    </div>`;
  }).join('');
}

function syncUpdateUserPresetButton() {
  const btn = document.getElementById('discipline-update-user-preset');
  if (!btn) return;
  const on = !!(_disciplineActivePresetId && String(_disciplineActivePresetId).indexOf('user_') === 0);
  btn.hidden = !on;
}

async function saveCurrentFormAsUserRulePreset() {
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
  if (!isPro) {
    if (typeof openLicenseUpgradeModal === 'function') {
      openLicenseUpgradeModal({ reason: 'customRules', detail: '保存「我的规则」需要 Pro。' });
    }
    return { ok: false, error: 'pro' };
  }
  const list = await loadUserRulePresetsForActiveMarket();
  if (list.length >= DISCIPLINE_USER_PRESET_MAX) {
    alert(`当前市场最多保存 ${DISCIPLINE_USER_PRESET_MAX} 条「我的规则」，请先删除不用的。`);
    return { ok: false, error: 'limit' };
  }
  const labelRaw = prompt('给你的规则起个名字（例如：我的波段模板）', '');
  if (labelRaw == null) return { ok: false, error: 'cancelled' };
  const label = String(labelRaw || '').trim().slice(0, 24);
  if (!label) {
    alert('名称不能为空');
    return { ok: false, error: 'empty' };
  }
  const blurbRaw = prompt('一句话说明（可选）', '我微调后的纪律参数');
  if (blurbRaw == null) return { ok: false, error: 'cancelled' };
  const blurb = String(blurbRaw || '').trim().slice(0, 80);
  const rules = collectDisciplineRulesFromForm();
  const preset = {
    id: makeUserRulePresetId(),
    label,
    blurb,
    rules,
    market: getActiveDisciplineMarket(),
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  list.unshift(preset);
  await saveUserRulePresetsForActiveMarket(list);
  // 同时落为当前生效规则
  await saveDisciplineRules(rules);
  setDisciplineActivePreset(preset.id);
  await renderDisciplineUserRulePresets();
  const saved = document.getElementById('discipline-rules-saved');
  if (saved) {
    saved.hidden = false;
    saved.textContent = `已保存为我的规则「${label}」，并设为当前生效`;
    setTimeout(() => { saved.hidden = true; }, 2500);
  }
  return { ok: true, preset };
}

async function updateSelectedUserRulePresetFromForm() {
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
  if (!isPro) {
    if (typeof openLicenseUpgradeModal === 'function') {
      openLicenseUpgradeModal({ reason: 'customRules', detail: '更新「我的规则」需要 Pro。' });
    }
    return { ok: false, error: 'pro' };
  }
  const presetId = _disciplineActivePresetId;
  if (!presetId || String(presetId).indexOf('user_') !== 0) {
    alert('请先点选一条「我的规则」，再覆盖更新');
    return { ok: false, error: 'none' };
  }
  const list = await loadUserRulePresetsForActiveMarket();
  const idx = list.findIndex((p) => p && p.id === presetId);
  if (idx < 0) {
    alert('选中的规则不存在或已删除');
    return { ok: false, error: 'not_found' };
  }
  const cur = list[idx];
  if (!confirm(`用当前表单参数覆盖「${cur.label}」？`)) {
    return { ok: false, error: 'cancelled' };
  }
  const rules = collectDisciplineRulesFromForm();
  list[idx] = Object.assign({}, cur, {
    rules,
    updatedAt: Date.now()
  });
  await saveUserRulePresetsForActiveMarket(list);
  await saveDisciplineRules(rules);
  setDisciplineActivePreset(presetId);
  await renderDisciplineUserRulePresets();
  const saved = document.getElementById('discipline-rules-saved');
  if (saved) {
    saved.hidden = false;
    saved.textContent = `已覆盖更新「${cur.label}」`;
    setTimeout(() => { saved.hidden = true; }, 2500);
  }
  return { ok: true };
}

async function applyUserRulePreset(presetId) {
  const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
  if (!isPro) {
    if (typeof openLicenseUpgradeModal === 'function') {
      openLicenseUpgradeModal({ reason: 'customRules', detail: '应用「我的规则」需要 Pro。' });
    }
    return { ok: false, error: 'pro' };
  }
  const list = await loadUserRulePresetsForActiveMarket();
  const preset = list.find((p) => p && p.id === presetId);
  if (!preset) return { ok: false, error: 'not_found' };
  const rulesToSave = Object.assign({}, preset.rules || {});
  if (getActiveDisciplineMarket() === 'cn') rulesToSave.pdtEnabled = false;
  await saveDisciplineRules(rulesToSave);
  fillDisciplineRulesForm(window.DisciplineEngine.getMergedRules(rulesToSave));
  setDisciplineActivePreset(preset.id);
  await renderDisciplineUserRulePresets();
  return { ok: true, preset };
}

async function renameUserRulePreset(presetId) {
  const list = await loadUserRulePresetsForActiveMarket();
  const idx = list.findIndex((p) => p && p.id === presetId);
  if (idx < 0) return { ok: false, error: 'not_found' };
  const cur = list[idx];
  const nextLabel = prompt('新名称', cur.label || '');
  if (nextLabel == null) return { ok: false, error: 'cancelled' };
  const label = String(nextLabel || '').trim().slice(0, 24);
  if (!label) {
    alert('名称不能为空');
    return { ok: false, error: 'empty' };
  }
  list[idx] = Object.assign({}, cur, { label, updatedAt: Date.now() });
  await saveUserRulePresetsForActiveMarket(list);
  await renderDisciplineUserRulePresets();
  return { ok: true };
}

async function deleteUserRulePreset(presetId) {
  const list = await loadUserRulePresetsForActiveMarket();
  const cur = list.find((p) => p && p.id === presetId);
  if (!cur) return { ok: false, error: 'not_found' };
  if (!confirm(`确定删除「${cur.label}」？此操作不可恢复。`)) {
    return { ok: false, error: 'cancelled' };
  }
  const next = list.filter((p) => p && p.id !== presetId);
  await saveUserRulePresetsForActiveMarket(next);
  if (_disciplineActivePresetId === presetId) setDisciplineActivePreset('');
  await renderDisciplineUserRulePresets();
  return { ok: true };
}

function setDisciplineActivePreset(presetId) {
  _disciplineActivePresetId = String(presetId || '');
  const host = document.getElementById('discipline-preset-buttons');
  if (host) {
    host.querySelectorAll('.discipline-preset-card').forEach((el) => {
      const id = el.getAttribute('data-preset-id') || '';
      el.classList.toggle('active', !!_disciplineActivePresetId && id === _disciplineActivePresetId);
      el.setAttribute('aria-pressed', el.classList.contains('active') ? 'true' : 'false');
    });
  }
  const userHost = document.getElementById('discipline-user-preset-buttons');
  if (userHost) {
    userHost.querySelectorAll('[data-user-preset-id]').forEach((wrap) => {
      const id = wrap.getAttribute('data-user-preset-id') || '';
      const on = !!_disciplineActivePresetId && id === _disciplineActivePresetId;
      wrap.classList.toggle('active', on);
      const card = wrap.querySelector('.discipline-preset-card');
      if (card) {
        card.classList.toggle('active', on);
        card.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    });
  }
  syncUpdateUserPresetButton();
}

function findMatchingDisciplinePresetId(rules) {
  if (!window.DisciplineEngine || !window.DisciplineEngine.RULE_PRESETS) return '';
  const merged = window.DisciplineEngine.getMergedRules
    ? window.DisciplineEngine.getMergedRules(rules || {})
    : (rules || {});
  const pick = window.DisciplineEngine.pickProRuleFields
    ? window.DisciplineEngine.pickProRuleFields(merged)
    : merged;
  for (const p of window.DisciplineEngine.RULE_PRESETS) {
    const markets = p.markets;
    if (Array.isArray(markets) && markets.length && markets.indexOf(getActiveDisciplineMarket()) < 0) {
      continue;
    }
    if (!Array.isArray(markets) && p.group === 'classic' && getActiveDisciplineMarket() === 'cn') {
      continue;
    }
    const pr = p.rules || {};
    const keys = Object.keys(pr);
    if (!keys.length) continue;
    const ok = keys.every((k) => {
      if (getActiveDisciplineMarket() === 'cn' && k === 'pdtEnabled') return true;
      const a = pr[k];
      const b = pick[k];
      if (typeof a === 'boolean' || typeof b === 'boolean') return !!a === !!b;
      if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
      return a === b;
    });
    if (ok) return p.id;
  }
  return '';
}

function renderDisciplineRulePresetButtons() {
  const host = document.getElementById('discipline-preset-buttons');
  if (!host || !window.DisciplineEngine) return;

  const groups = [
    {
      id: 'classic',
      title: '大师 / 验证沉淀',
      tip: '来自公开交易文献或监管常见约束，已映射为本产品可执行参数（行为约束，非荐股）。'
    },
    {
      id: 'style',
      title: '风格起点',
      tip: '产品内常用起步模板，可再按个人习惯微调。'
    }
  ];

  const listFn = window.DisciplineEngine.listRulePresets
    || ((g) => (window.DisciplineEngine.RULE_PRESETS || []).filter((p) => !g || p.group === g));
  const market = getActiveDisciplineMarket();

  host.innerHTML = groups.map((g) => {
    const items = listFn(g.id, market);
    if (!items.length) return '';
    const cards = items.map((p) => {
      const classicCls = p.group === 'classic' ? ' is-classic' : '';
      const activeCls = _disciplineActivePresetId === p.id ? ' active' : '';
      const origin = p.origin ? `<em class="discipline-preset-origin">${disciplineEscapeHtml(p.origin)}</em>` : '';
      const title = [p.origin, p.blurb].filter(Boolean).join(' — ');
      return `<button type="button" class="discipline-preset-card rule-pro-field${classicCls}${activeCls}" data-preset-id="${disciplineEscapeHtml(p.id)}" title="${disciplineEscapeHtml(title)}" aria-pressed="${_disciplineActivePresetId === p.id ? 'true' : 'false'}">
        ${origin}
        <strong>${disciplineEscapeHtml(p.label)}</strong>
        <span>${disciplineEscapeHtml(p.blurb)}</span>
      </button>`;
    }).join('');
    return `<div class="discipline-preset-group" data-group="${disciplineEscapeHtml(g.id)}">
      <div class="discipline-preset-group-head">
        <strong>${disciplineEscapeHtml(g.title)}</strong>
        <span>${disciplineEscapeHtml(g.tip)}</span>
      </div>
      <div class="discipline-preset-row">${cards}</div>
    </div>`;
  }).join('');
}

function renderDisciplinePlans(plans) {
  const ul = document.getElementById('discipline-plans-list');
  if (!ul) return;
  const open = (plans || []).filter((p) => isDisciplinePlanOpen(p));
  if (open.length === 0) {
    ul.innerHTML = `<li class="discipline-empty discipline-empty-guide">
      <strong>还没有交易计划</strong>
      <p>默认规则要求先建计划再执行。在上方填写代码、方向、仓位上限与允许动机，创建后即可在「执行」页落账。</p>
      <p class="discipline-meta">落账成功后，该标的会自动加入下方「价格监控」。计划需手动关闭才会从列表消失。</p>
    </li>`;
    return;
  }
  ul.innerHTML = open
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((p) => {
      const dir = p.direction === 'any' ? '不限' : (p.direction === 'buy' ? '买入' : '卖出');
      const filled = p.lastFilledAt
        ? ` · 最近落账 ${disciplineFormatTime(p.lastFilledAt)}`
        : '';
      return `<li>
        <strong>${disciplineEscapeHtml(p.symbol)}</strong> ${dir}
        · 上限 ${formatDisciplinePct(p.maxPositionPct)}% · 情绪≤${p.maxEmotion}
        ${p.note ? ' · ' + disciplineEscapeHtml(p.note) : ''}
        <span class="discipline-meta">有效 · ${disciplineFormatTime(p.createdAt)}${filled}</span>
        <div class="discipline-plan-actions">
          <button type="button" class="discipline-plan-edit discipline-range-btn" data-plan-id="${disciplineEscapeHtml(p.id)}">修改</button>
          <button type="button" class="discipline-plan-close" data-plan-id="${disciplineEscapeHtml(p.id)}">关闭计划</button>
        </div>
      </li>`;
    })
    .join('');
}

function renderDisciplineReviewCasesHtml() {
  const listFn = window.DisciplineEngine && window.DisciplineEngine.listReviewCases;
  const market = getActiveDisciplineMarket();
  const cases = listFn
    ? listFn(market)
    : ((window.DisciplineEngine && window.DisciplineEngine.REVIEW_CASES) || []).filter((c) => {
      if (Array.isArray(c.markets) && c.markets.length) return c.markets.indexOf(market) >= 0;
      return market === 'us';
    });
  if (!cases.length) return '';

  const cards = cases.map((c) => {
    const signals = (c.signals || [])
      .map((s) => `<li>${disciplineEscapeHtml(s)}</li>`)
      .join('');
    return `<details class="discipline-review-case is-classic" data-case-id="${disciplineEscapeHtml(c.id)}">
      <summary>
        <em class="discipline-preset-origin">${disciplineEscapeHtml(c.tag || '案例')}</em>
        <strong>${disciplineEscapeHtml(c.title)}</strong>
        <span class="discipline-review-case-origin">${disciplineEscapeHtml(c.origin || '')}</span>
      </summary>
      <div class="discipline-review-case-body">
        <p><strong>情景：</strong>${disciplineEscapeHtml(c.scenario || '')}</p>
        ${signals ? `<p><strong>周报里常见信号：</strong></p><ul>${signals}</ul>` : ''}
        <p><strong>复盘要点：</strong>${disciplineEscapeHtml(c.lesson || '')}</p>
        <p class="discipline-meta"><strong>可执行下一步：</strong>${disciplineEscapeHtml(c.action || '')}</p>
      </div>
    </details>`;
  }).join('');

  return `
    <section class="discipline-review-cases" aria-label="复盘经典案例">
      <div class="discipline-preset-group-head">
        <strong>经典复盘案例</strong>
        <span>对照大师/验证沉淀里的常见坏味道：学会读周报信号，先改最严重一条。教学案例，非你的真实账本。</span>
      </div>
      <div class="discipline-review-case-list">${cards}</div>
    </section>
  `;
}

function renderDisciplineReview(trades, alerts, plans, options) {
  const box = document.getElementById('discipline-review-box');
  if (!box) return;
  const opts = options || {};
  const isPro = !!opts.isPro;
  const days = opts.days || _disciplineReviewDays || 7;
  _disciplineReviewDays = days;
  const rollups = opts.monthlyRollups || {};
  const review = buildDisciplineWeeklyReview(trades, alerts, plans, {
    days,
    highlightForce: isPro
  });
  const health = review.health;
  const casesHtml = renderDisciplineReviewCasesHtml();

  const monthReport = buildMonthlyInterceptionReport(trades, alerts);
  const monthHtml = renderMonthlyInterceptionHtml(monthReport);
  const annual = buildAnnualReportCard(trades, alerts, rollups, new Date().getFullYear());
  const annualHtml = renderAnnualReportHtml(annual, isPro);

  const curveDays = Math.max(days, 30);
  const series = buildDisciplineDaySeries(trades, alerts, isPro ? curveDays : 7);
  const curveHtml = isPro && days >= 30
    ? `<h4 class="discipline-review-sub">近 ${curveDays} 日违规曲线</h4>${renderDisciplineCurveSvg(series)}`
    : (isPro
      ? '<p class="discipline-meta">切换到 30/90 日可查看违规曲线。</p>'
      : '');

  const ledgerBar = `
    <div class="discipline-ledger-bar">
      <button type="button" id="discipline-export-ledger" class="discipline-range-btn">导出账本</button>
      <label class="discipline-import-label">
        导入账本
        <input type="file" id="discipline-import-ledger" accept="application/json,.json" hidden>
      </label>
      <span class="discipline-meta">含成交/计划/告警/规则/月度汇总/价格监控；计划与监控同步。Free 仅可合并，覆盖需 Pro。</span>
    </div>
  `;

  const rangeBtns = isPro
    ? `<div class="discipline-review-range" role="tablist">
        ${[7, 30, 90].map((d) =>
          `<button type="button" class="discipline-range-btn${d === days ? ' active' : ''}" data-review-days="${d}">近 ${d} 日</button>`
        ).join('')}
      </div>`
    : `<div class="discipline-pro-lock-cta">
        <p class="discipline-meta">Free：近 7 日摘要。30/90 日行为曲线、年度成绩单与周报导出是 Pro 主权益。</p>
        <button type="button" id="discipline-unlock-review" class="discipline-range-btn">解锁 30/90 日复盘 · Pro</button>
      </div>`;

  const exportBtn = isPro
    ? '<button type="button" id="discipline-copy-weekly" class="discipline-copy-weekly">复制周报</button>'
    : '<button type="button" id="discipline-copy-weekly-locked" class="discipline-copy-weekly locked">复制周报 · Pro</button>';

  const bodyCore = review.tradeCount === 0
    ? `
      <p class="discipline-review-verdict">${disciplineEscapeHtml(review.conclusion)}</p>
      <div class="discipline-empty discipline-empty-guide" style="list-style:none;margin:12px 0;">
        <strong>还没有可复盘的成交</strong>
        <p>先到「计划」写一条，再到「执行」落账一笔，这里会出现违规与动机分布。下方经典案例可先学怎么读周报。</p>
      </div>
      <p class="discipline-meta">健康度（近 30 笔）：${health.score} · ${disciplineEscapeHtml(health.label)}</p>
      ${casesHtml}
    `
    : (() => {
      const topHtml = review.topViolations.length
        ? `<ol class="discipline-review-top">${review.topViolations.map((a) =>
          `<li class="discipline-review-top-item level-${disciplineEscapeHtml(a.level)}${a.forced ? ' forced' : ''}">
            <strong>[${disciplineEscapeHtml(a.level)}]</strong>
            ${disciplineEscapeHtml(a.title)}
            ${a.symbol ? ' · ' + disciplineEscapeHtml(a.symbol) : ''}
            ${a.forced ? ' <span class="discipline-force-tag">强制突破</span>' : ''}
            <div class="discipline-meta">${disciplineEscapeHtml(a.message)}</div>
            <span class="discipline-meta">${disciplineFormatTime(a.timestamp)}</span>
          </li>`
        ).join('')}</ol>`
        : '<p class="discipline-meta">本周期无 critical / warning 告警，保持。</p>';
      const forcedBlock = review.forcedTrades.length
        ? `<h4 class="discipline-review-sub">强制突破记录${isPro ? '（Pro 标红）' : ''}</h4>
          <ul class="discipline-review-forced">${review.forcedTrades.map((t) =>
            `<li class="discipline-forced-item${isPro ? ' highlight' : ''}">
              <strong>${disciplineEscapeHtml(t.symbol)}</strong> ${disciplineEscapeHtml(t.direction)}
              · ${formatDisciplinePct(t.positionPct)}% · 情绪 ${disciplineEscapeHtml(t.emotion)}
              <span class="discipline-meta">${disciplineEscapeHtml(disciplineFormatTime(t.timestamp))}</span>
            </li>`
          ).join('')}</ul>`
        : '';
      return `
        <p class="discipline-review-verdict">${disciplineEscapeHtml(review.conclusion)}</p>
        <ul class="discipline-review-stats">
          <li><strong>${review.tradeCount}</strong> 笔成交</li>
          <li><strong>${review.critical}</strong> critical · <strong>${review.warning}</strong> warning</li>
          <li><strong>${review.forced}</strong> 次强制突破</li>
          <li>高情绪（≥4）<strong>${review.highEmotionPct}%</strong> · 盘外<strong>${review.offHoursPct}%</strong></li>
          <li>有效计划 <strong>${review.openPlans}</strong> 个</li>
          <li>健康度 <strong>${health.score}</strong>（近 30 笔 · ${disciplineEscapeHtml(health.label)}）</li>
        </ul>
        ${curveHtml}
        <p><strong>动机分布：</strong>${disciplineEscapeHtml(review.motiveLines)}</p>
        <h4 class="discipline-review-sub">Top 违规</h4>
        ${topHtml}
        ${forcedBlock}
        <p class="discipline-meta">复盘目的：看清情绪化与违规频率，而不是追求交易次数。</p>
        ${casesHtml}
      `;
    })();

  box.innerHTML = `
    <div class="discipline-review-head">
      <h3>近 ${days} 日复盘</h3>
      ${exportBtn}
    </div>
    ${monthHtml}
    ${annualHtml}
    ${ledgerBar}
    ${rangeBtns}
    ${bodyCore}
  `;

  bindDisciplineReviewRange(trades, alerts, plans, isPro, rollups);
  bindDisciplineReviewUpgradeCtas();
  bindDisciplineLedgerActions();
  bindDisciplineAnnualActions(annual);

  const copyBtn = document.getElementById('discipline-copy-weekly');
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(review.reportText);
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制周报'; }, 1500);
      } catch (err) {
        prompt('复制以下周报：', review.reportText);
      }
    };
  }
  const lockedBtn = document.getElementById('discipline-copy-weekly-locked');
  if (lockedBtn) {
    lockedBtn.onclick = () => {
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({ reason: 'reviewLong' });
      }
    };
  }
}

function bindDisciplineLedgerActions() {
  const exportBtn = document.getElementById('discipline-export-ledger');
  if (exportBtn) {
    exportBtn.onclick = async () => {
      try {
        await exportDisciplineLedger();
        exportBtn.textContent = '已导出';
        setTimeout(() => { exportBtn.textContent = '导出账本'; }, 1500);
      } catch (e) {
        alert('导出失败：' + (e && e.message ? e.message : e));
      }
    };
  }
  const importInput = document.getElementById('discipline-import-ledger');
  if (importInput) {
    importInput.onchange = async () => {
      const file = importInput.files && importInput.files[0];
      importInput.value = '';
      if (!file) return;
      const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
      const mode = promptLedgerImportMode(isPro);
      if (!mode) return;
      if (mode === 'replace') {
        const ok = confirm('覆盖导入将清空当前账本并替换为文件内容。\n请确认你已导出备份。\n\n继续覆盖？');
        if (!ok) return;
      }
      const result = await importDisciplineLedger(file, mode);
      if (!result.ok) {
        alert(result.error || '导入失败');
        return;
      }
      await refreshDisciplineUI();
      if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
      let msg = mode === 'merge' ? '已合并导入账本' : '已覆盖导入账本';
      if (result.monitorResult && result.monitorResult.ok) {
        msg += `\n监控：新增 ${result.monitorResult.added || 0} · 更新 ${result.monitorResult.updated || 0}`;
        if (result.monitorResult.skippedQuota) {
          msg += ` · 超额跳过 ${result.monitorResult.skippedQuota}`;
        }
      } else if (result.monitorResult && result.monitorResult.error) {
        msg += `\n监控未同步：${result.monitorResult.error}`;
      }
      alert(msg);
    };
  }
}

function bindDisciplineAnnualActions(annual) {
  const unlock = document.getElementById('discipline-unlock-annual');
  if (unlock) {
    unlock.onclick = () => {
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({ reason: 'reviewLong' });
      }
    };
  }
  const copy = document.getElementById('discipline-copy-annual');
  if (copy && annual) {
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(annual.reportText);
        copy.textContent = '已复制';
        setTimeout(() => { copy.textContent = '复制成绩单'; }, 1500);
      } catch (e) {
        prompt('复制以下成绩单：', annual.reportText);
      }
    };
  }
}

function bindDisciplineReviewUpgradeCtas() {
  const unlock = document.getElementById('discipline-unlock-review');
  if (unlock) {
    unlock.onclick = () => {
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({ reason: 'reviewLong' });
      }
    };
  }
}

function bindDisciplineReviewRange(trades, alerts, plans, isPro, rollups) {
  if (!isPro) return;
  document.querySelectorAll('.discipline-range-btn[data-review-days]').forEach((btn) => {
    btn.onclick = () => {
      const days = Number(btn.getAttribute('data-review-days')) || 7;
      _disciplineReviewDays = days;
      renderDisciplineReview(trades, alerts, plans, { isPro: true, days, monthlyRollups: rollups });
    };
  });
}

/**
 * 复盘结构化摘要（UI / 复制周报 / AI 注入共用）
 * @param {object[]} trades
 * @param {object[]} alerts
 * @param {object[]} plans
 * @param {{ days?: number, highlightForce?: boolean }} [options]
 */
function buildDisciplineWeeklyReview(trades, alerts, plans, options) {
  const opts = options || {};
  const days = Math.max(1, Number(opts.days) || 7);
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const weekTrades = (trades || []).filter((t) => t.timestamp >= since);
  const weekAlerts = (alerts || []).filter(
    (a) => a.timestamp >= since && a.ruleId !== 'ok' && (a.level === 'critical' || a.level === 'warning')
  );
  const critical = weekAlerts.filter((a) => a.level === 'critical').length;
  const warning = weekAlerts.filter((a) => a.level === 'warning').length;
  const forcedTrades = weekTrades.filter((t) => t.forcedOverride);
  const forced = forcedTrades.length;
  const openPlans = (plans || []).filter((p) => isDisciplinePlanOpen(p)).length;
  const health = window.DisciplineEngine.calcHealthScore(trades, alerts, 30);

  const motiveCount = {};
  let highEmotion = 0;
  let offHours = 0;
  weekTrades.forEach((t) => {
    motiveCount[t.motive] = (motiveCount[t.motive] || 0) + 1;
    if (Number(t.emotion) >= 4) highEmotion += 1;
    if (t.marketSession === 'afterHours' || t.marketSession === 'preMarket') offHours += 1;
  });
  const motiveLines = Object.keys(motiveCount)
    .sort((a, b) => motiveCount[b] - motiveCount[a])
    .map((k) => `${window.DisciplineEngine.MOTIVE_LABELS[k] || k} ${motiveCount[k]}次`)
    .join(' · ') || '无';
  const topMotive = Object.keys(motiveCount).sort((a, b) => motiveCount[b] - motiveCount[a])[0];
  const topMotiveLabel = topMotive
    ? (window.DisciplineEngine.MOTIVE_LABELS[topMotive] || topMotive)
    : null;
  const tradeCount = weekTrades.length;
  const highEmotionPct = tradeCount ? Math.round((highEmotion / tradeCount) * 100) : 0;
  const offHoursPct = tradeCount ? Math.round((offHours / tradeCount) * 100) : 0;

  const forcedIds = {};
  forcedTrades.forEach((t) => { if (t.id) forcedIds[t.id] = true; });

  const levelRank = { critical: 0, warning: 1 };
  const topViolations = weekAlerts
    .slice()
    .sort((a, b) => {
      const lr = (levelRank[a.level] ?? 9) - (levelRank[b.level] ?? 9);
      if (lr !== 0) return lr;
      return b.timestamp - a.timestamp;
    })
    .slice(0, 5)
    .map((a) => Object.assign({}, a, {
      forced: !!(a.ruleId === 'forcedOverride' || (a.tradeId && forcedIds[a.tradeId]))
    }));

  let conclusion;
  if (tradeCount === 0) {
    conclusion = `近 ${days} 日暂无成交。先写计划、再落账一笔，复盘才会有意义。`;
  } else {
    const parts = [];
    if (forced > 0) parts.push(`${forced} 次强制突破门禁`);
    if (critical > 0) parts.push(`${critical} 条 critical`);
    if (highEmotionPct >= 30) parts.push(`高情绪交易占 ${highEmotionPct}%`);
    if (topMotiveLabel === '追涨' || topMotive === 'chase') parts.push('动机偏「追涨」');
    else if (topMotiveLabel) parts.push(`主动机「${topMotiveLabel}」`);
    if (offHoursPct >= 40) parts.push(`盘外交易占 ${offHoursPct}%`);
    if (parts.length === 0) {
      conclusion = `近 ${days} 日 ${tradeCount} 笔，纪律整体可控。保持计划先行，避免情绪抬升时加仓。`;
    } else {
      conclusion = `近 ${days} 日 ${tradeCount} 笔：${parts.join('、')}。优先改最严重的一条，而不是增加交易次数。`;
    }
  }

  const reportText = [
    `【美股纪律执行器 · 近 ${days} 日周报】`,
    conclusion,
    '',
    `成交 ${tradeCount} 笔 · critical ${critical} · warning ${warning} · 强制突破 ${forced}`,
    `高情绪(≥4) ${highEmotionPct}% · 盘外 ${offHoursPct}% · 有效计划 ${openPlans}`,
    `健康度（近30笔） ${health.score}（${health.label}）样本 ${health.sampleSize}`,
    `动机：${motiveLines}`,
    '',
    'Top 违规：',
    ...(topViolations.length
      ? topViolations.map((a, i) =>
        `${i + 1}. [${a.level}] ${a.title}${a.symbol ? ' · ' + a.symbol : ''}${a.forced ? ' 〔强制突破〕' : ''} — ${a.message}`
      )
      : ['（无）']),
    '',
    '强制突破明细：',
    ...(forcedTrades.length
      ? forcedTrades.map((t, i) =>
        `${i + 1}. ${new Date(t.timestamp).toLocaleString()} ${t.symbol} ${t.direction} ${t.positionPct}%`
      )
      : ['（无）']),
    '',
    '生成于 ' + new Date().toLocaleString()
  ].join('\n');

  return {
    days,
    since,
    tradeCount,
    critical,
    warning,
    forced,
    forcedTrades: forcedTrades.slice(0, 10),
    openPlans,
    highEmotionPct,
    offHoursPct,
    motiveLines,
    topMotive,
    topMotiveLabel,
    topViolations,
    health,
    conclusion,
    reportText
  };
}


async function refreshDisciplinePlanHint() {
  const el = document.getElementById('discipline-plan-hint');
  const symbolInput = document.getElementById('discipline-symbol');
  if (!el || !symbolInput) return;
  const symbol = String(symbolInput.value || '').trim().toUpperCase();
  if (!symbol) {
    el.textContent = '';
    return;
  }
  const state = await loadDisciplineState();
  const open = (state.plans || []).find(
    (p) => isDisciplinePlanOpen(p) && String(p.symbol).toUpperCase() === symbol
  );
  if (open) {
    const dir = open.direction === 'any' ? '不限' : (open.direction === 'buy' ? '买' : '卖');
    el.textContent = `已匹配计划：${open.symbol} ${dir} / 仓位≤${open.maxPositionPct}% / 情绪≤${open.maxEmotion}`;
    el.className = 'discipline-plan-hint ok';
  } else if (state.rules.requireTradePlan !== false) {
    el.textContent = `尚无 ${symbol} 的有效计划 — 请先到「计划」页创建，否则将被硬拦截`;
    el.className = 'discipline-plan-hint warn';
  } else {
    el.textContent = '';
  }
}

let _disciplinePendingTrade = null;
let _disciplineGateTimer = null;

function hideDisciplineGate() {
  const gate = document.getElementById('discipline-gate');
  if (gate) gate.hidden = true;
  _disciplinePendingTrade = null;
  if (_disciplineGateTimer) {
    clearInterval(_disciplineGateTimer);
    _disciplineGateTimer = null;
  }
}

function showDisciplineGate(trade, previewResult) {
  const gate = document.getElementById('discipline-gate');
  const body = document.getElementById('discipline-gate-body');
  const timerEl = document.getElementById('discipline-gate-timer');
  const ack = document.getElementById('discipline-gate-ack');
  const forceBtn = document.getElementById('discipline-gate-force');
  if (!gate || !body) return;

  _disciplinePendingTrade = trade;
  const criticals = (previewResult.alerts || []).filter((a) => a.level === 'critical');
  body.innerHTML = '<ul>' + criticals.map((a) =>
    `<li class="discipline-alert-critical"><strong>${disciplineEscapeHtml(a.title)}</strong><div>${disciplineEscapeHtml(a.message)}</div></li>`
  ).join('') + '</ul>' +
    `<div class="discipline-gate-pro-hint" id="discipline-gate-pro-hint">
      Free 冷静秒数等为系统固定模板。若这是你的规则阈值，拦截结果可能不同。
      <button type="button" id="discipline-gate-upgrade">升级自定义规则</button>
    </div>`;

  const seconds = Math.max(0, Number(previewResult._confirmSeconds != null
    ? previewResult._confirmSeconds
    : 15));
  let left = seconds;
  ack.checked = false;
  ack.disabled = left > 0;
  forceBtn.disabled = true;
  timerEl.textContent = String(left);
  gate.hidden = false;

  const gateUpgrade = document.getElementById('discipline-gate-upgrade');
  if (gateUpgrade) {
    gateUpgrade.onclick = () => {
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({
          reason: 'customRules',
          detail: '你正被 critical 门禁拦住。Pro 可把冷静秒数、仓位/情绪阈值改成你愿意遵守的版本——刚才若按你的规则，放行/拦截可能不同。'
        });
      }
    };
  }

  if (_disciplineGateTimer) clearInterval(_disciplineGateTimer);
  if (left <= 0) {
    ack.disabled = false;
  } else {
    _disciplineGateTimer = setInterval(() => {
      left -= 1;
      timerEl.textContent = String(Math.max(0, left));
      if (left <= 0) {
        clearInterval(_disciplineGateTimer);
        _disciplineGateTimer = null;
        ack.disabled = false;
      }
    }, 1000);
  }

  ack.onchange = () => {
    forceBtn.disabled = !(ack.checked && !ack.disabled);
  };
}

async function refreshDisciplineUI() {
  const raw = await loadDisciplineState();
  const state = filterStateForActiveMarket(raw);
  const priceMap = await loadMonitoredPriceMap();
  const license = typeof getLicenseStatus === 'function'
    ? await getLicenseStatus()
    : { isPro: false };
  renderDisciplineHealth(state.trades, state.alerts);
  renderDisciplinePositions(state.positions, state.userSectorMap, state.builtinSectorMap, priceMap);
  renderDisciplineTrades(state.trades);
  renderDisciplineAlerts(state.alerts, state);
  renderDisciplinePlans(state.plans);
  renderDisciplineReview(state.trades, state.alerts, state.plans, {
    isPro: !!license.isPro,
    days: license.isPro ? (_disciplineReviewDays || 7) : 7,
    monthlyRollups: state.monthlyRollups || {}
  });
  // 表单展示：Pro 看用户配置；Free 看生效默认（模板锁）
  fillDisciplineRulesForm(license.isPro ? (state.storedRules || state.rules) : state.rules);
  applyDisciplineLicenseGates(license);
  refreshDisciplinePlanHint();
}

function applyDisciplineLicenseGates(status) {
  const isPro = !!(status && status.isPro);
  const hint = document.getElementById('discipline-rules-tier-hint');
  const banner = document.getElementById('discipline-rules-pro-banner');
  if (hint) {
    hint.textContent = isPro
      ? 'Pro：可自定义规则模板（冷静秒数、仓位/行业、情绪等）。建议保持硬拦截与「必须先有计划」开启。'
      : 'Free 使用系统固定规则模板。主权益是「改成你的规则 + 30/90 日复盘」；点下方锁定区可看刚才若用你的阈值会怎样。';
  }
  if (banner) banner.hidden = isPro;
  document.querySelectorAll('.rule-pro-field').forEach((el) => {
    el.disabled = !isPro;
  });
  const block = document.getElementById('discipline-rules-pro-block');
  if (block) {
    if (isPro) block.classList.remove('is-locked');
    else block.classList.add('is-locked');
  }
}

async function applyDisciplineLicenseGatesAsync() {
  const status = typeof getLicenseStatus === 'function'
    ? await getLicenseStatus()
    : { isPro: false };
  applyDisciplineLicenseGates(status);
}


function autoFillMarketSession() {
  const select = document.getElementById('discipline-market-session');
  if (!select || !window.DisciplineTime) return;
  const market = getActiveDisciplineMarket();
  const api = window.DisciplineTime.getTimeApiForMarket
    ? window.DisciplineTime.getTimeApiForMarket(market)
    : window.DisciplineTime;
  if (api && api.detectMarketSession) {
    const session = api.detectMarketSession(Date.now());
    const allowed = Array.from(select.options).map((o) => o.value);
    select.value = allowed.indexOf(session) >= 0 ? session : 'regular';
  }
}

/**
 * 市场切换后刷新纪律壳文案/时段选项（不整页重建，避免丢掉事件以外的临时状态时由 remount 处理）
 */
function applyDisciplineMarketChrome() {
  const pack = getActiveMarketPack();
  const badge = document.getElementById('discipline-market-badge');
  if (badge) badge.textContent = pack.label || '美股';
  const tagline = document.getElementById('discipline-executor-tagline');
  if (tagline) tagline.textContent = pack.executorTagline || tagline.textContent;
  const sym = document.getElementById('discipline-symbol');
  if (sym) sym.placeholder = pack.symbolPlaceholder || '如 AAPL';
  const planSym = document.getElementById('plan-symbol');
  if (planSym) planSym.placeholder = pack.planSymbolPlaceholder || 'AAPL';
  const costLabel = document.getElementById('pos-edit-cost-label');
  if (costLabel) {
    const input = costLabel.querySelector('input');
    costLabel.childNodes[0].textContent = (pack.costEditLabel || '成本价 $（可空）') + '\n';
    // 更稳妥：重写 label 文本节点
    costLabel.innerHTML = `${disciplineEscapeHtml(pack.costEditLabel || '成本价 $（可空）')}<input type="number" id="pos-edit-cost" step="0.001" min="0" placeholder="可留空">`;
    if (input && input.value) {
      const newInput = document.getElementById('pos-edit-cost');
      if (newInput) newInput.value = input.value;
    }
  }
  const sessionLabel = document.getElementById('discipline-session-label');
  const sessionSelect = document.getElementById('discipline-market-session');
  if (sessionLabel && sessionSelect) {
    const prev = sessionSelect.value;
    const opts = pack.sessionOptions || [];
    sessionLabel.childNodes[0].textContent = (pack.sessionLabel || '市场时段') + '\n';
    sessionSelect.innerHTML = opts
      .map((o) => `<option value="${disciplineEscapeHtml(o.value)}">${disciplineEscapeHtml(o.label)}</option>`)
      .join('');
    const allowed = opts.map((o) => o.value);
    sessionSelect.value = allowed.indexOf(prev) >= 0 ? prev : (allowed[0] || 'regular');
    // 修复 label 结构：保留 select
    sessionLabel.innerHTML = `${disciplineEscapeHtml(pack.sessionLabel || '市场时段')}<select id="discipline-market-session" style="height: 38px;">${sessionSelect.innerHTML}</select>`;
    const restored = document.getElementById('discipline-market-session');
    if (restored) restored.value = allowed.indexOf(prev) >= 0 ? prev : (allowed[0] || 'regular');
  }
  autoFillMarketSession();
}

/**
 * 切换市场时重建纪律壳并重新绑定（保证时段选项/文案一致）
 */
async function remountDisciplineForMarket() {
  const container = document.getElementById('discipline-container');
  if (!container || !window.DisciplineEngine) return;
  const tab = document.querySelector('.discipline-tab.active');
  const tabName = tab ? tab.getAttribute('data-tab') : 'record';
  container.innerHTML = buildDisciplineShellHtml();
  autoFillMarketSession();
  bindDisciplineEvents();
  await refreshDisciplineUI();
  if (tabName) switchDisciplineTab(tabName);
  if (typeof window.initAiAssistant === 'function') {
    window.initAiAssistant();
  }
}

async function updateDisciplineSectorUI() {
  const symbolInput = document.getElementById('discipline-symbol');
  const sectorRow = document.getElementById('discipline-sector-row');
  const sectorSelect = document.getElementById('discipline-sector-manual');
  const knownEl = document.getElementById('discipline-sector-known');
  if (!symbolInput || !sectorRow) return;

  const symbol = String(symbolInput.value || '').trim().toUpperCase();
  if (!symbol) {
    sectorRow.hidden = true;
    if (knownEl) knownEl.textContent = '';
    return;
  }

  const state = await loadDisciplineState();
  const resolved = window.DisciplineEngine.resolveSector(
    symbol,
    state.userSectorMap,
    state.builtinSectorMap
  );

  if (resolved.source === 'fallback') {
    sectorRow.hidden = false;
    if (knownEl) knownEl.textContent = '';
  } else {
    sectorRow.hidden = true;
    if (sectorSelect) sectorSelect.value = '';
    const src = resolved.source === 'user'
      ? '自定义'
      : (resolved.source === 'cnEtfMeta' ? 'ETF主题库' : '内置');
    const kind = getActiveDisciplineMarket() === 'cn' ? '主题' : '行业';
    if (knownEl) knownEl.textContent = `${kind}：${resolved.sector}（${src}）`;
  }
  refreshDisciplinePlanHint();
}

function bindDisciplineEvents() {
  document.querySelectorAll('.discipline-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      switchDisciplineTab(tab);
      if (tab === 'alerts') {
        refreshDisciplineUI();
      }
    });
  });

  const form = document.getElementById('discipline-trade-form');
  const hint = document.getElementById('discipline-form-hint');
  const symbolInput = document.getElementById('discipline-symbol');

  symbolInput.addEventListener('blur', () => {
    updateDisciplineSectorUI();
  });
  symbolInput.addEventListener('change', () => {
    updateDisciplineSectorUI();
  });

  document.getElementById('discipline-direction').addEventListener('change', async (e) => {
    if (e.target.value !== 'sell') {
      hint.textContent = '';
      return;
    }
    const state = await loadDisciplineState();
    const symbol = String(document.getElementById('discipline-symbol').value || '').trim().toUpperCase();
    if (symbol && !state.positions[symbol]) {
      hint.textContent = '当前未支持空头仓位记录，V1 版本仅支持多头交易记录。请先有该标的多头持仓再卖出。';
    } else {
      hint.textContent = '';
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideDisciplineGate();
    const symbol = disciplineNormalizeSymbol(document.getElementById('discipline-symbol').value);
    const direction = document.getElementById('discipline-direction').value;
    const priceRaw = document.getElementById('discipline-price').value;
    const positionPct = roundDisciplinePct(document.getElementById('discipline-position-pct').value);
    const motive = document.getElementById('discipline-motive').value;
    const emotion = Number(document.getElementById('discipline-emotion').value);
    const marketSession = document.getElementById('discipline-market-session').value;
    const sectorRow = document.getElementById('discipline-sector-row');
    const sectorManual = document.getElementById('discipline-sector-manual').value;

    if (!disciplineIsValidSymbol(symbol) || !positionPct || positionPct <= 0) {
      hint.textContent = '请填写有效股票代码（1–12 位）和仓位占比（最多 2 位小数）';
      return;
    }

    await updateDisciplineSectorUI();
    if (!sectorRow.hidden && !sectorManual) {
      hint.textContent = '该股票代码不在内置行业表中，请先选择行业分类';
      return;
    }

    const trade = {
      symbol,
      direction,
      price: priceRaw === '' ? null : roundDisciplinePrice(Number(priceRaw)),
      positionPct,
      motive,
      emotion,
      marketSession,
      timestamp: Date.now(),
      sectorManual: (!sectorRow.hidden && sectorManual) ? sectorManual : null
    };

    const submitBtn = document.getElementById('discipline-submit');
    submitBtn.disabled = true;
    try {
      const preview = await previewDisciplineTrade(trade);
      const engineResult = preview.result;
      const state = preview.state;

      if (engineResult.positionError) {
        hint.textContent = engineResult.positionError;
        showDisciplineSubmitResult(
          window.DisciplineEngine.buildAlertRecords(engineResult.alerts, preview.trade)
        );
        return;
      }

      if (engineResult.hardBlocked) {
        hint.textContent = '预检未通过：存在 critical，已拦截落账';
        showDisciplineSubmitResult(
          window.DisciplineEngine.buildAlertRecords(engineResult.alerts, preview.trade)
        );
        engineResult._confirmSeconds = state.rules.confirmCooldownSeconds;
        showDisciplineGate(trade, engineResult);
        return;
      }

      const result = await commitDisciplineTrade(trade, {
        forceOverride: false
      });
      if (!result.ok) {
        hint.textContent = result.error;
        showDisciplineSubmitResult(result.alerts);
      } else {
        const mon = result.monitor;
        let monHint = '';
        if (mon && mon.added) monHint = '，已加入价格监控';
        else if (mon && mon.updated) monHint = '，已更新监控成本';
        else if (mon && mon.reason === 'quota') monHint = '（监控已满 3 只，升级 Pro 可继续自动加入）';
        else if (mon && mon.reason === 'error') monHint = '（自动加入监控失败，请手动添加）';
        hint.textContent = (result.sector
          ? `已落账（行业：${result.sector}）`
          : '已落账') + monHint;
        showDisciplineSubmitResult(result.alerts);
        form.reset();
        document.getElementById('discipline-emotion').value = '2';
        document.getElementById('discipline-sector-row').hidden = true;
        document.getElementById('discipline-sector-known').textContent = '';
        autoFillMarketSession();
      }
      await refreshDisciplineUI();
    } catch (err) {
      console.error('discipline submit failed', err);
      hint.textContent = '提交失败，请重试';
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('discipline-gate-cancel').addEventListener('click', () => {
    hideDisciplineGate();
    hint.textContent = '已取消强制提交';
  });

  document.getElementById('discipline-gate-force').addEventListener('click', async () => {
    if (!_disciplinePendingTrade) return;
    const forceBtn = document.getElementById('discipline-gate-force');
    forceBtn.disabled = true;
    try {
      const result = await commitDisciplineTrade(_disciplinePendingTrade, {
        forceOverride: true,
        overrideNote: '冷静期后强制突破 critical 门禁'
      });
      hideDisciplineGate();
      if (result.ok) {
        const mon = result.monitor;
        let monHint = '';
        if (mon && mon.added) monHint = '，已加入价格监控';
        else if (mon && mon.updated) monHint = '，已更新监控成本';
        else if (mon && mon.reason === 'quota') monHint = '（监控已满 3 只，升级 Pro 可继续自动加入）';
        else if (mon && mon.reason === 'error') monHint = '（自动加入监控失败，请手动添加）';
        hint.textContent = '已强制落账（计入违规）' + monHint;
        showDisciplineSubmitResult(result.alerts);
        form.reset();
        document.getElementById('discipline-emotion').value = '2';
        autoFillMarketSession();
      } else {
        hint.textContent = result.error || '强制提交失败';
      }
      await refreshDisciplineUI();
    } catch (err) {
      console.error(err);
      hint.textContent = '强制提交失败';
    }
  });

  const planForm = document.getElementById('discipline-plan-form');
  if (planForm) {
    planForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const symbol = disciplineNormalizeSymbol(document.getElementById('plan-symbol').value);
      const maxPositionPct = roundDisciplinePct(document.getElementById('plan-max-pct').value);
      if (!disciplineIsValidSymbol(symbol) || !maxPositionPct) {
        alert('请填写有效股票代码与仓位上限（最多 2 位小数）');
        return;
      }
      const editId = String((document.getElementById('plan-editing-id') || {}).value || '').trim();
      const payload = {
        symbol,
        direction: document.getElementById('plan-direction').value,
        maxPositionPct,
        maxEmotion: Number(document.getElementById('plan-max-emotion').value) || 3,
        note: document.getElementById('plan-note').value.trim()
      };
      if (editId) payload.id = editId;
      const result = await saveDisciplinePlan(payload);
      if (!result || !result.ok) {
        alert(result && result.error === 'not_found' ? '计划不存在或已关闭' : '保存计划失败');
        return;
      }
      resetDisciplinePlanForm();
      await refreshDisciplineUI();
      switchDisciplineTab('record');
      document.getElementById('discipline-symbol').value = symbol;
      refreshDisciplinePlanHint();
    });
  }

  const planCancelEdit = document.getElementById('plan-cancel-edit');
  if (planCancelEdit) {
    planCancelEdit.addEventListener('click', () => {
      resetDisciplinePlanForm();
    });
  }

  document.getElementById('discipline-plans-list').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('.discipline-plan-edit');
    if (editBtn) {
      const planId = editBtn.getAttribute('data-plan-id');
      if (!planId) return;
      const state = await loadDisciplineState();
      const plan = (state.plans || []).find((p) => p && p.id === planId && isDisciplinePlanOpen(p));
      if (!plan) {
        alert('计划不存在或已关闭');
        return;
      }
      fillDisciplinePlanForm(plan);
      switchDisciplineTab('plan');
      const symInput = document.getElementById('plan-symbol');
      if (symInput) symInput.focus();
      return;
    }

    const btn = e.target.closest('.discipline-plan-close');
    if (!btn) return;
    const result = await closeDisciplinePlan(btn.getAttribute('data-plan-id'));
    if (!result.ok) {
      if (result.error !== 'cancelled') alert('关闭计划失败');
      return;
    }
    await refreshDisciplineUI();
    if (result.stillHolding) {
      switchDisciplineTab('alerts');
      alert(`${result.symbol} 计划已关闭，已写入「再评估」告警。请先再评估或重建计划。`);
    }
  });

  const posEditForm = document.getElementById('discipline-position-edit-form');
  if (posEditForm) {
    posEditForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const symbol = String((document.getElementById('pos-editing-symbol') || {}).value || '').trim().toUpperCase();
      if (!symbol) {
        alert('请先从持仓列表点「修改」');
        return;
      }
      const positionPct = roundDisciplinePct(document.getElementById('pos-edit-pct').value);
      const costRaw = String((document.getElementById('pos-edit-cost') || {}).value || '').trim();
      const saveBtn = document.getElementById('pos-edit-submit');
      if (saveBtn) saveBtn.disabled = true;
      try {
        const result = await updateDisciplinePosition(symbol, {
          positionPct,
          avgCost: costRaw === '' ? null : costRaw
        });
        if (!result.ok) {
          const msg = result.error === 'bad_pct'
            ? '仓位占比须为 0.01–100，支持两位小数'
            : (result.error === 'bad_cost'
              ? '成本价无效'
              : (result.error === 'not_found' ? '持仓不存在' : '保存失败'));
          alert(msg);
          return;
        }
        resetDisciplinePositionForm();
        await refreshDisciplineUI();
        if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
      } catch (err) {
        console.error(err);
        alert('保存失败，请重试');
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }

  const posCancelEdit = document.getElementById('pos-edit-cancel');
  if (posCancelEdit) {
    posCancelEdit.addEventListener('click', () => {
      resetDisciplinePositionForm();
    });
  }

  const positionsList = document.getElementById('discipline-positions-list');
  if (positionsList) {
    positionsList.addEventListener('click', async (e) => {
      const editBtn = e.target.closest('.discipline-position-edit');
      if (editBtn) {
        const symbol = String(editBtn.getAttribute('data-symbol') || '').trim().toUpperCase();
        if (!symbol) return;
        const state = await loadDisciplineState();
        const position = state.positions && state.positions[symbol];
        if (!position) {
          alert('持仓不存在');
          return;
        }
        fillDisciplinePositionForm(Object.assign({}, position, { symbol }));
        const fold = document.getElementById('discipline-positions-fold');
        if (fold) fold.open = true;
        const pctInput = document.getElementById('pos-edit-pct');
        if (pctInput) pctInput.focus();
        return;
      }

      const reevalBtn = e.target.closest('.discipline-position-reeval');
      if (reevalBtn) {
        const symbol = reevalBtn.getAttribute('data-symbol');
        if (!symbol) return;
        reevalBtn.disabled = true;
        try {
          const result = await markPositionForReevaluation(symbol);
          if (!result.ok) {
            if (result.error !== 'cancelled') {
              alert(result.error === 'not_found' ? '持仓不存在' : '标记失败');
            }
            return;
          }
          await refreshDisciplineUI();
          switchDisciplineTab('alerts');
        } catch (err) {
          console.error(err);
          alert('标记失败，请重试');
        } finally {
          reevalBtn.disabled = false;
        }
        return;
      }

      const btn = e.target.closest('.discipline-position-remove');
      if (!btn) return;
      const symbol = btn.getAttribute('data-symbol');
      if (!symbol) return;
      const ok = confirm(
        `确定移除 ${symbol}？\n\n将删除：模拟持仓、该标的全部交易记录与告警；open 计划会保留。\n价格监控中由纪律自动加入的 ${symbol} 会移除（手动添加的监控保留）。`
      );
      if (!ok) return;
      btn.disabled = true;
      try {
        const result = await removeDisciplinePosition(symbol);
        if (!result.ok) {
          alert(result.error === 'not_found' ? '持仓不存在或已移除' : '移除失败');
          return;
        }
        const editing = String((document.getElementById('pos-editing-symbol') || {}).value || '').trim().toUpperCase();
        if (editing === String(symbol).toUpperCase()) resetDisciplinePositionForm();
        await refreshDisciplineUI();
      } catch (err) {
        console.error(err);
        alert('移除失败，请重试');
      } finally {
        btn.disabled = false;
      }
    });
  }

  document.getElementById('discipline-rules-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
    const partial = {
      hardBlockOnCritical: document.getElementById('rule-hardBlockOnCritical').checked,
      requireTradePlan: document.getElementById('rule-requireTradePlan').checked
    };
    if (isPro) {
      Object.assign(partial, {
        singlePositionCapPct: Number(document.getElementById('rule-singlePositionCapPct').value),
        sectorCapPct: Number(document.getElementById('rule-sectorCapPct').value),
        stopLossPct: Number(document.getElementById('rule-stopLossPct').value),
        takeProfitPct: Number(document.getElementById('rule-takeProfitPct').value),
        emotionAlertThreshold: Number(document.getElementById('rule-emotionAlertThreshold').value),
        cooldownHours: Number(document.getElementById('rule-cooldownHours').value),
        afterHoursSizeWarningPct: Number(document.getElementById('rule-afterHoursSizeWarningPct').value),
        averagingDownDropPct: Number(document.getElementById('rule-averagingDownDropPct').value),
        revengeTradeCooldownMinutes: Number(document.getElementById('rule-revengeTradeCooldownMinutes').value),
        maxDailyTrades: Number(document.getElementById('rule-maxDailyTrades').value),
        pdtAccountEquity: Number(document.getElementById('rule-pdtAccountEquity').value),
        pdtLookbackTradingDays: Number(document.getElementById('rule-pdtLookbackTradingDays').value),
        confirmCooldownSeconds: Number(document.getElementById('rule-confirmCooldownSeconds').value),
        isMarginAccount: document.getElementById('rule-isMarginAccount').checked,
        pdtEnabled: document.getElementById('rule-pdtEnabled').checked
      });
    }
    await saveDisciplineRules(partial);
    const saved = document.getElementById('discipline-rules-saved');
    saved.hidden = false;
    saved.textContent = isPro ? '已保存 Pro 规则模板' : '已保存（模板类规则需 Pro 才能自定义）';
    setTimeout(() => { saved.hidden = true; }, 2200);
  });

  const rulesUpgrade = document.getElementById('discipline-rules-upgrade');
  if (rulesUpgrade) {
    rulesUpgrade.addEventListener('click', () => {
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({ reason: 'customRules' });
      }
    });
  }

  const presetHost = document.getElementById('discipline-preset-buttons');
  if (presetHost) {
    presetHost.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-preset-id]');
      if (!btn) return;
      const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
      if (!isPro) {
        if (typeof openLicenseUpgradeModal === 'function') {
          openLicenseUpgradeModal({ reason: 'customRules', detail: '应用规则模板需要 Pro。' });
        }
        return;
      }
      const preset = window.DisciplineEngine.getRulePreset(btn.getAttribute('data-preset-id'));
      if (!preset) return;
      const rulesToSave = Object.assign({}, preset.rules || {});
      if (getActiveDisciplineMarket() === 'cn') {
        rulesToSave.pdtEnabled = false;
      }
      await saveDisciplineRules(rulesToSave);
      setDisciplineActivePreset(preset.id);
      fillDisciplineRulesForm(window.DisciplineEngine.getMergedRules(rulesToSave));
      setDisciplineActivePreset(preset.id);
      const saved = document.getElementById('discipline-rules-saved');
      if (saved) {
        saved.hidden = false;
        saved.textContent = `已应用模板「${preset.label}」，可再微调后保存`;
        setTimeout(() => { saved.hidden = true; }, 2500);
      }
    });
  }

  const saveUserPresetBtn = document.getElementById('discipline-save-user-preset');
  if (saveUserPresetBtn) {
    saveUserPresetBtn.addEventListener('click', async () => {
      await saveCurrentFormAsUserRulePreset();
    });
  }

  const updateUserPresetBtn = document.getElementById('discipline-update-user-preset');
  if (updateUserPresetBtn) {
    updateUserPresetBtn.addEventListener('click', async () => {
      await updateSelectedUserRulePresetFromForm();
    });
  }

  const userPresetHost = document.getElementById('discipline-user-preset-buttons');
  if (userPresetHost) {
    userPresetHost.addEventListener('click', async (e) => {
      const applyBtn = e.target.closest('[data-user-preset-apply]');
      if (applyBtn) {
        const id = applyBtn.getAttribute('data-user-preset-apply');
        const result = await applyUserRulePreset(id);
        if (result && result.ok) {
          const saved = document.getElementById('discipline-rules-saved');
          if (saved) {
            saved.hidden = false;
            saved.textContent = `已应用我的规则「${result.preset.label}」`;
            setTimeout(() => { saved.hidden = true; }, 2500);
          }
        }
        return;
      }
      const renameBtn = e.target.closest('[data-user-preset-rename]');
      if (renameBtn) {
        await renameUserRulePreset(renameBtn.getAttribute('data-user-preset-rename'));
        return;
      }
      const deleteBtn = e.target.closest('[data-user-preset-delete]');
      if (deleteBtn) {
        await deleteUserRulePreset(deleteBtn.getAttribute('data-user-preset-delete'));
      }
    });
  }

  const exportRulesBtn = document.getElementById('discipline-export-rules');
  if (exportRulesBtn) {
    exportRulesBtn.addEventListener('click', async () => {
      const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
      if (!isPro) {
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal({ reason: 'customRules' });
        return;
      }
      exportDisciplineRuleTemplate();
    });
  }

  const importRulesInput = document.getElementById('discipline-import-rules');
  if (importRulesInput) {
    importRulesInput.addEventListener('change', async () => {
      const file = importRulesInput.files && importRulesInput.files[0];
      importRulesInput.value = '';
      if (!file) return;
      const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
      if (!isPro) {
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal({ reason: 'customRules' });
        return;
      }
      try {
        const data = JSON.parse(await file.text());
        const rules = (data && data.rules) || data;
        const picked = window.DisciplineEngine.pickProRuleFields(rules);
        if (!Object.keys(picked).length) {
          alert('未识别到规则字段');
          return;
        }
        await saveDisciplineRules(picked);
        await refreshDisciplineUI();
        alert('已导入规则模板');
      } catch (err) {
        alert('导入失败：JSON 无效');
      }
    });
  }

  const cocreateBtn = document.getElementById('discipline-cocreate-rules');
  if (cocreateBtn) {
    cocreateBtn.addEventListener('click', async () => {
      const msg = await buildRuleCocreateMessage();
      try {
        await navigator.clipboard.writeText(msg);
        cocreateBtn.textContent = '已复制共创消息';
        setTimeout(() => { cocreateBtn.textContent = '复制规则共创消息'; }, 1800);
      } catch (e) {
        prompt('复制以下共创消息发给作者：', msg);
      }
      if (typeof openLicenseUpgradeModal === 'function') {
        const isPro = typeof isProLicense === 'function' ? await isProLicense() : false;
        if (!isPro) openLicenseUpgradeModal({ reason: 'ruleCocreate' });
      }
    });
  }

  const rulesBlock = document.getElementById('discipline-rules-pro-block');
  if (rulesBlock) {
    rulesBlock.addEventListener('click', async (e) => {
      if (!rulesBlock.classList.contains('is-locked')) return;
      if (e.target.closest('button')) return;
      if (typeof openLicenseUpgradeModal === 'function') {
        openLicenseUpgradeModal({
          reason: 'customRules',
          detail: '你点到了 Pro 规则字段。Free 只能用系统模板；升级后可改冷静秒数、仓位/行业/情绪等——触达瞬间最适合决定要不要买约束力。'
        });
      }
    });
  }

  document.getElementById('discipline-mark-read').addEventListener('click', async () => {
    await markDisciplineAlertsRead();
    await refreshDisciplineUI();
  });

  const alertsList = document.getElementById('discipline-alerts-list');
  if (alertsList) {
    alertsList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-alert-action]');
      if (!btn) return;
      e.preventDefault();
      await handlePriceMonitorAlertAction(
        btn.getAttribute('data-alert-action'),
        btn.getAttribute('data-symbol'),
        btn.getAttribute('data-alert-id'),
        { motive: btn.getAttribute('data-motive') }
      );
    });
  }
}

async function initDisciplineModule() {
  const container = document.getElementById('discipline-container');
  if (!container) return;
  if (!window.DisciplineEngine || !window.DisciplineTime) {
    console.error('Discipline modules not loaded');
    container.innerHTML = '<h2>纪律执行器</h2><p>模块加载失败</p>';
    return;
  }
  const m = getDisciplineMarket();
  if (m) {
    await m.loadActiveMarket();
    try {
      await m.loadCnEtfMeta();
    } catch (e) {
      console.warn('cnEtfMeta load failed', e);
    }
  }
  await loadDisciplineBuiltinSectorMap();
  container.innerHTML = buildDisciplineShellHtml();
  autoFillMarketSession();
  bindDisciplineEvents();
  await refreshDisciplineUI();
  if (typeof window.initAiAssistant === 'function') {
    window.initAiAssistant();
  }
}

if (typeof window !== 'undefined') {
  window.buildDisciplineWeeklyReview = buildDisciplineWeeklyReview;
  window.isDisciplinePlanOpen = isDisciplinePlanOpen;
  window.applyDisciplineLicenseGates = applyDisciplineLicenseGates;
  window.refreshDisciplineUI = refreshDisciplineUI;
  window.switchDisciplineTab = switchDisciplineTab;
  window.remountDisciplineForMarket = remountDisciplineForMarket;
  window.applyDisciplineMarketChrome = applyDisciplineMarketChrome;
  window.handlePriceMonitorAlertAction = handlePriceMonitorAlertAction;
  window.buildPriceMonitorAiPrompt = buildPriceMonitorAiPrompt;
  window.buildPositionReevalAiPrompt = buildPositionReevalAiPrompt;
  window.buildMonthlyInterceptionReport = buildMonthlyInterceptionReport;
  window.loadDisciplineState = loadDisciplineState;
  window.importDisciplinePlansSnapshot = importDisciplinePlansSnapshot;
}

document.addEventListener('DOMContentLoaded', initDisciplineModule);
