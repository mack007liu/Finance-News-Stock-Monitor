// 纪律检测规则引擎（纯函数，与 UI 解耦）
// 阶段一实现：规则 4 / 5 / 6 / 9
// 阶段二：规则 8 / 10
// 阶段三：规则 1 / 2 / 3 / 11
// TODO(V2): 期权到期日集中度、相关性集中度、财报窗口期加仓预警

const DISCIPLINE_DEFAULT_RULES = {
  singlePositionCapPct: 20,
  sectorCapPct: 30,
  stopLossPct: -15,
  takeProfitPct: 20,
  cooldownHours: 24,
  averagingDownDropPct: -10,
  emotionAlertThreshold: 4,
  afterHoursSizeWarningPct: 5,
  maxDailyTrades: 5,
  revengeTradeCooldownMinutes: 30,
  pdtEnabled: true,
  pdtAccountEquity: 25000,
  pdtLookbackTradingDays: 5,
  pdtMaxDayTrades: 3,
  // 账户是否为保证金账户（PDT 判断用）
  isMarginAccount: false,
  // —— 执行器模式 ——
  // critical 告警默认硬拦截，需明确确认后才能落账
  hardBlockOnCritical: true,
  // 是否要求先有该标的的有效交易计划
  requireTradePlan: true,
  // 硬拦截确认冷静秒数
  confirmCooldownSeconds: 15
};

const DISCIPLINE_MOTIVE_LABELS = {
  dip: '逢低',
  chase: '追涨',
  stopLoss: '止损',
  takeProfit: '止盈',
  news: '消息驱动',
  rebalance: '再平衡'
};

const DISCIPLINE_SECTOR_OPTIONS = [
  '科技', '医疗', '金融', '能源', '消费', '工业', '通讯', '公用事业', '房地产', '原材料', '其他'
];

/**
 * 内置规则模板（仅 Pro 字段；门禁开关仍由用户自定）
 * group:
 *  - style：风格起点（产品内沉淀）
 *  - classic：有公开交易文献/监管依据、可映射到本产品字段的纪律模板
 * 说明：classic 是「行为约束参数包」，不是荐股策略，也不保证收益。
 */
const DISCIPLINE_RULE_PRESETS = [
  {
    id: 'conservative',
    group: 'style',
    label: '保守持仓',
    origin: '产品沉淀',
    blurb: '小仓位、长冷静、严情绪。适合长期持有、怕冲动加仓。',
    rules: {
      confirmCooldownSeconds: 30,
      singlePositionCapPct: 12,
      sectorCapPct: 25,
      stopLossPct: -12,
      takeProfitPct: 25,
      emotionAlertThreshold: 3,
      cooldownHours: 48,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -8,
      revengeTradeCooldownMinutes: 60,
      maxDailyTrades: 3,
      pdtEnabled: true
    }
  },
  {
    id: 'swing',
    group: 'style',
    label: '波段克制',
    origin: '产品沉淀',
    blurb: '中等仓位与冷静期。适合按计划波段、减少追涨。',
    rules: {
      confirmCooldownSeconds: 20,
      singlePositionCapPct: 18,
      sectorCapPct: 30,
      stopLossPct: -15,
      takeProfitPct: 20,
      emotionAlertThreshold: 4,
      cooldownHours: 24,
      afterHoursSizeWarningPct: 5,
      averagingDownDropPct: -10,
      revengeTradeCooldownMinutes: 45,
      maxDailyTrades: 4,
      pdtEnabled: true
    }
  },
  {
    id: 'intraday',
    group: 'style',
    label: '日内纪律',
    origin: '产品沉淀',
    blurb: '更紧的单日笔数与报复冷静。适合日内，但仍要求计划先行。',
    rules: {
      confirmCooldownSeconds: 15,
      singlePositionCapPct: 15,
      sectorCapPct: 28,
      stopLossPct: -8,
      takeProfitPct: 12,
      emotionAlertThreshold: 3,
      cooldownHours: 4,
      afterHoursSizeWarningPct: 2,
      averagingDownDropPct: -5,
      revengeTradeCooldownMinutes: 90,
      maxDailyTrades: 6,
      pdtEnabled: true
    }
  },
  {
    id: 'oneil-cut8',
    group: 'classic',
    label: '欧尼尔式止损',
    origin: 'William O\'Neil / CAN SLIM',
    blurb: '经典「亏损约 7–8% 先砍」映射：紧止损、中等止盈、严情绪，减少扛单。',
    rules: {
      confirmCooldownSeconds: 20,
      singlePositionCapPct: 15,
      sectorCapPct: 30,
      stopLossPct: -8,
      takeProfitPct: 20,
      emotionAlertThreshold: 3,
      cooldownHours: 24,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -8,
      revengeTradeCooldownMinutes: 60,
      maxDailyTrades: 4,
      pdtEnabled: true
    }
  },
  {
    id: 'livermore-cut',
    group: 'classic',
    label: '利弗莫尔：快砍慢盈',
    origin: 'Jesse Livermore',
    blurb: '「截断亏损、让利润奔跑」的纪律化：止损更紧、止盈更宽、报复冷静更长。',
    rules: {
      confirmCooldownSeconds: 25,
      singlePositionCapPct: 12,
      sectorCapPct: 28,
      stopLossPct: -7,
      takeProfitPct: 30,
      emotionAlertThreshold: 3,
      cooldownHours: 36,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -12,
      revengeTradeCooldownMinutes: 120,
      maxDailyTrades: 3,
      pdtEnabled: true
    }
  },
  {
    id: 'risk-2pct',
    group: 'classic',
    label: '经典 2% 风险',
    origin: '常见风控教材（2% rule）',
    blurb: '单笔风险宜小：低单票上限 + 明确止损带 + 少日笔数，已被大量交易教育验证为「先活下来」。',
    rules: {
      confirmCooldownSeconds: 30,
      singlePositionCapPct: 10,
      sectorCapPct: 25,
      stopLossPct: -10,
      takeProfitPct: 20,
      emotionAlertThreshold: 3,
      cooldownHours: 48,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -10,
      revengeTradeCooldownMinutes: 90,
      maxDailyTrades: 3,
      pdtEnabled: true
    }
  },
  {
    id: 'graham-diversify',
    group: 'classic',
    label: '格雷厄姆式分散',
    origin: 'Benjamin Graham',
    blurb: '偏防御：更低单票/行业集中度、长冷静、严情绪；强调分散与少冲动，而非择时。',
    rules: {
      confirmCooldownSeconds: 30,
      singlePositionCapPct: 8,
      sectorCapPct: 20,
      stopLossPct: -15,
      takeProfitPct: 25,
      emotionAlertThreshold: 3,
      cooldownHours: 72,
      afterHoursSizeWarningPct: 2,
      averagingDownDropPct: -15,
      revengeTradeCooldownMinutes: 120,
      maxDailyTrades: 2,
      pdtEnabled: true
    }
  },
  {
    id: 'turtle-system',
    group: 'classic',
    label: '海龟式系统',
    origin: 'Turtle Traders（系统化传统）',
    blurb: '强调规则先行与情绪隔离：长确认冷静、限制补仓、严报复交易冷静。',
    rules: {
      confirmCooldownSeconds: 45,
      singlePositionCapPct: 12,
      sectorCapPct: 30,
      stopLossPct: -10,
      takeProfitPct: 25,
      emotionAlertThreshold: 3,
      cooldownHours: 48,
      afterHoursSizeWarningPct: 2,
      averagingDownDropPct: -15,
      revengeTradeCooldownMinutes: 180,
      maxDailyTrades: 3,
      pdtEnabled: true
    }
  },
  {
    id: 'pdt-floor',
    group: 'classic',
    label: 'PDT 监管底线',
    origin: 'FINRA Pattern Day Trader',
    blurb: '美股保证金账户常见监管约束映射：开启 PDT 检查、控制日笔数，先守住合规底线。',
    rules: {
      confirmCooldownSeconds: 20,
      singlePositionCapPct: 15,
      sectorCapPct: 30,
      stopLossPct: -12,
      takeProfitPct: 18,
      emotionAlertThreshold: 4,
      cooldownHours: 24,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -10,
      revengeTradeCooldownMinutes: 60,
      maxDailyTrades: 3,
      pdtEnabled: true,
      pdtAccountEquity: 25000,
      pdtLookbackTradingDays: 5,
      pdtMaxDayTrades: 3
    }
  },
  {
    id: 'cn-dca-broad',
    group: 'classic',
    markets: ['cn'],
    label: '定投宽基克制',
    origin: '定投常识 / 宽基 ETF',
    blurb: '小仓位、长冷静、严情绪。适合 510300/159915 等宽基定投，减少择时与报复加仓。',
    rules: {
      confirmCooldownSeconds: 25,
      singlePositionCapPct: 15,
      sectorCapPct: 35,
      stopLossPct: -12,
      takeProfitPct: 25,
      emotionAlertThreshold: 3,
      cooldownHours: 72,
      afterHoursSizeWarningPct: 5,
      averagingDownDropPct: -10,
      revengeTradeCooldownMinutes: 120,
      maxDailyTrades: 2,
      pdtEnabled: false
    }
  },
  {
    id: 'cn-theme-crowd',
    group: 'classic',
    markets: ['cn'],
    label: '主题拥挤减仓',
    origin: '主题 ETF 行为纪律',
    blurb: '紧单票与主题集中度、紧止损。适合半导体/新能源等主题 ETF，防追高拥挤。',
    rules: {
      confirmCooldownSeconds: 30,
      singlePositionCapPct: 10,
      sectorCapPct: 20,
      stopLossPct: -8,
      takeProfitPct: 18,
      emotionAlertThreshold: 3,
      cooldownHours: 48,
      afterHoursSizeWarningPct: 3,
      averagingDownDropPct: -6,
      revengeTradeCooldownMinutes: 90,
      maxDailyTrades: 3,
      pdtEnabled: false
    }
  },
  {
    id: 'cn-t1-impulse',
    group: 'classic',
    markets: ['cn'],
    label: 'T+1 冲动刹车',
    origin: 'A 股 T+1 交易制度',
    blurb: '拉长报复冷静与单日笔数上限。当日买入不能卖出，减少情绪化连打。',
    rules: {
      confirmCooldownSeconds: 40,
      singlePositionCapPct: 12,
      sectorCapPct: 25,
      stopLossPct: -10,
      takeProfitPct: 20,
      emotionAlertThreshold: 3,
      cooldownHours: 24,
      afterHoursSizeWarningPct: 4,
      averagingDownDropPct: -8,
      revengeTradeCooldownMinutes: 180,
      maxDailyTrades: 2,
      pdtEnabled: false
    }
  }
];

function getDisciplineRulePreset(id) {
  return DISCIPLINE_RULE_PRESETS.find((p) => p.id === id) || null;
}

/**
 * @param {string} [group]
 * @param {'us'|'cn'|string} [market]
 */
function listDisciplineRulePresets(group, market) {
  let list = DISCIPLINE_RULE_PRESETS.slice();
  if (group) list = list.filter((p) => p.group === group);
  if (market) {
    const m = market === 'cn' ? 'cn' : 'us';
    list = list.filter((p) => {
      if (Array.isArray(p.markets) && p.markets.length) {
        return p.markets.indexOf(m) >= 0;
      }
      // 未标注：风格模板两端可用；美股监管/经典默认仅美股
      if (p.group === 'style') return true;
      return m === 'us';
    });
  }
  return list;
}

/**
 * 复盘经典案例（教学用，非真实账本）
 * 对齐规则页「大师 / 验证沉淀」：告诉用户周报里常见坏味道该怎么读、改什么。
 */
const DISCIPLINE_REVIEW_CASES = [
  {
    id: 'revenge-after-stop',
    tag: '报复性交易',
    origin: 'Jesse Livermore / 行为金融常见陷阱',
    title: '止损后立刻翻本',
    scenario: '上午按计划止损卖出；下午情绪≥4、动机「追涨」再买回同标的，并点了强制突破。',
    signals: ['强制突破 ≥1', '高情绪占比偏高', 'Top 违规含报复性交易'],
    lesson: '复盘只盯「最严重一条」：先拉长报复冷静期，再谈下一笔计划。翻本冲动不是策略。',
    action: '对照规则模板「利弗莫尔：快砍慢盈」或加长 revengeTradeCooldownMinutes。'
  },
  {
    id: 'oneil-held-too-long',
    tag: '扛单',
    origin: 'William O\'Neil / CAN SLIM',
    scenario: '浮亏已过约 8% 仍未减仓；周报里止损参考告警反复出现，动机却是「逢低」。',
    title: '亏损过线仍不砍',
    signals: ['止损参考 warning 多次', '主动机偏「逢低/摊平」', '健康度下滑'],
    lesson: '经典复盘问句：若当时砍在 −8%，本周分数会怎样？扛单常伪装成「定投信念」。',
    action: '试用「欧尼尔式止损」模板；计划页写死止损线，破线只允许卖出计划。'
  },
  {
    id: 'chase-fomo-week',
    tag: '追涨',
    origin: '常见交易教育 / 情绪纪律',
    title: '一周追涨占多数',
    scenario: '近 7 日成交里「追涨」占比最高，且多笔盘中情绪 4–5，仓位逐步抬到上限附近。',
    signals: ['主动机=追涨', '高情绪 ≥30%', '单票仓位逼近上限'],
    lesson: '周报结论若写「动机偏追涨」，优先减频次与仓位上限，而不是找下一个更热的标的。',
    action: '降 singlePositionCapPct / emotionAlertThreshold；每笔先写计划再执行。'
  },
  {
    id: 'averaging-down-trap',
    tag: '摊平',
    origin: 'Benjamin Graham（投资 vs 投机）',
    title: '越跌越补把风险滚大',
    scenario: '已有浮亏持仓，连续买入摊平；行业集中度也超限，账本显示同板块多票同向加仓。',
    signals: ['越跌越补 warning', '行业集中度超限', '强制突破或跳过冷静期'],
    lesson: '格雷厄姆式复盘：补仓是否仍满足「安全边际与分散」？否则只是把单笔错误放大成组合错误。',
    action: '对照「格雷厄姆式分散」；收紧 averagingDownDropPct 与 sectorCapPct。'
  },
  {
    id: 'turtle-break-rules',
    tag: '破系统',
    origin: 'Turtle Traders（系统化传统）',
    title: '有规则却周周破门禁',
    scenario: '规则很严，但强制突破次数接近成交笔数；周报强制突破明细很长。',
    signals: ['强制突破偏多', 'critical 不低', '计划存在但落账常偏离'],
    lesson: '海龟教训：系统有效的前提是遵守。复盘优先级是「少破门」，不是「多交易」。',
    action: '本周目标：强制突破归零；确认冷静秒数加长；破门禁的计划先关闭再建。'
  },
  {
    id: 'pdt-near-limit',
    tag: '合规',
    origin: 'FINRA Pattern Day Trader',
    title: '保证金账户逼近 PDT',
    scenario: '净值 < $25k 的保证金账户，回看窗口内 day trade 次数逼近上限，出现 PDT warning→critical。',
    signals: ['PDT warning/critical', '单日笔数偏高', '同标的同日买卖'],
    lesson: '合规是复盘硬底线：先数清 day trade，再谈策略。破限可能影响继续日内交易的能力。',
    action: '套用「PDT 监管底线」模板；减少同日买卖；必要时降 maxDailyTrades。'
  },
  {
    id: 'cn-chase-theme-etf',
    markets: ['cn'],
    tag: '追涨',
    origin: '主题 ETF 行为纪律',
    title: '主题 ETF 追高拥挤',
    scenario: '半导体/新能源主题 ETF 连续上涨后，情绪≥4、动机「追涨」加仓；主题集中度逼近上限。',
    signals: ['主动机=追涨', '高情绪', '主题/行业集中度超限'],
    lesson: '主题拥挤时优先降仓位上限，而不是换下一个更热的主题代码。',
    action: '对照「主题拥挤减仓」模板；计划页写死主题上限后再执行。'
  },
  {
    id: 'cn-dca-revenge',
    markets: ['cn'],
    tag: '定投中断',
    origin: '定投常识 / T+1',
    title: '定投中断后报复加仓',
    scenario: '宽基定投计划被跳过后，次日情绪化加倍买入；单日笔数与报复冷静告警同时出现。',
    signals: ['报复性交易', '单日笔数偏高', '计划偏离'],
    lesson: '定投的复盘重点是「节奏」：补的是计划内份额，不是情绪翻本。',
    action: '套用「定投宽基克制」或「T+1 冲动刹车」；先恢复计划频率。'
  }
];

function getDisciplineReviewCase(id) {
  return DISCIPLINE_REVIEW_CASES.find((c) => c.id === id) || null;
}

/**
 * @param {'us'|'cn'|string} [market]
 */
function listDisciplineReviewCases(market) {
  if (!market) return DISCIPLINE_REVIEW_CASES.slice();
  const m = market === 'cn' ? 'cn' : 'us';
  return DISCIPLINE_REVIEW_CASES.filter((c) => {
    if (Array.isArray(c.markets) && c.markets.length) {
      return c.markets.indexOf(m) >= 0;
    }
    // 未标注的旧案例默认美股语境
    return m === 'us';
  });
}

function pickDisciplineProRuleFields(rules) {
  const src = rules || {};
  const out = {};
  const keys = [
    'confirmCooldownSeconds',
    'singlePositionCapPct',
    'sectorCapPct',
    'stopLossPct',
    'takeProfitPct',
    'emotionAlertThreshold',
    'cooldownHours',
    'afterHoursSizeWarningPct',
    'averagingDownDropPct',
    'revengeTradeCooldownMinutes',
    'maxDailyTrades',
    'pdtAccountEquity',
    'pdtLookbackTradingDays',
    'isMarginAccount',
    'pdtEnabled'
  ];
  keys.forEach((k) => {
    if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
  });
  return out;
}

/**
 * 合并用户规则与默认值
 * @param {object} [userRules]
 * @returns {object}
 */
function getDisciplineMergedRules(userRules) {
  return Object.assign({}, DISCIPLINE_DEFAULT_RULES, userRules || {});
}

/**
 * 解析标的行业：优先用户自定义映射，再查内置表，都没有则「其他」
 * @param {string} symbol
 * @param {object} [userSectorMap]
 * @param {object} [builtinSectorMap]
 * @returns {{ sector: string, source: 'user'|'builtin'|'fallback' }}
 */
function resolveDisciplineSector(symbol, userSectorMap, builtinSectorMap) {
  const marketApi = getDisciplineMarketApi();
  if (marketApi && typeof marketApi.resolveCnAwareSector === 'function') {
    return marketApi.resolveCnAwareSector(symbol, userSectorMap, builtinSectorMap);
  }
  const sym = String(symbol || '').toUpperCase();
  const userMap = userSectorMap || {};
  const builtin = builtinSectorMap || {};
  if (userMap[sym]) return { sector: userMap[sym], source: 'user' };
  if (builtin[sym]) return { sector: builtin[sym], source: 'builtin' };
  return { sector: '其他', source: 'fallback' };
}

/**
 * 是否已有已知行业（用户或内置），用于判断是否需要弹出行业选择
 */
function hasDisciplineKnownSector(symbol, userSectorMap, builtinSectorMap) {
  const resolved = resolveDisciplineSector(symbol, userSectorMap, builtinSectorMap);
  return resolved.source !== 'fallback';
}

/**
 * 股价金额统一保留 3 位小数
 */
function roundDisciplineEnginePrice(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  return Math.round(v * 1000) / 1000;
}

/**
 * 加权平均成本：sum(price × positionPct) / sum(positionPct)，跳过无 price 的 buy
 * @param {string} symbol
 * @param {object[]} trades
 * @returns {number|null}
 */
function calcDisciplineWeightedAvgCost(symbol, trades) {
  const sym = String(symbol || '').toUpperCase();
  let weightedSum = 0;
  let weight = 0;
  (trades || []).forEach((t) => {
    if (String(t.symbol).toUpperCase() !== sym || t.direction !== 'buy') return;
    const price = t.price == null || t.price === '' ? null : Number(t.price);
    const pct = Number(t.positionPct);
    if (price == null || isNaN(price) || !pct || isNaN(pct)) return;
    weightedSum += price * pct;
    weight += pct;
  });
  if (weight <= 0) return null;
  return roundDisciplineEnginePrice(weightedSum / weight);
}

/**
 * 获取时区工具（浏览器 window / Node require）
 */
function getDisciplineTimeHelpers() {
  if (typeof window !== 'undefined' && window.DisciplineTime) return window.DisciplineTime;
  if (typeof self !== 'undefined' && self.DisciplineTime) return self.DisciplineTime;
  if (typeof require !== 'undefined') {
    try {
      return require('./disciplineTime.js');
    } catch (e) {
      return null;
    }
  }
  return null;
}

/**
 * 按标的市场取时间 API（CN → 上海，US → 纽约）
 * @param {string} [symbol]
 * @param {'us'|'cn'} [market]
 */
function getDisciplineTimeHelpersForTrade(symbol, market) {
  const base = getDisciplineTimeHelpers();
  if (!base) return null;
  let m = market;
  if (!m && typeof DisciplineMarket !== 'undefined' && DisciplineMarket && DisciplineMarket.detectMarket) {
    m = DisciplineMarket.detectMarket(symbol);
  } else if (!m && typeof self !== 'undefined' && self.DisciplineMarket) {
    m = self.DisciplineMarket.detectMarket(symbol);
  } else if (!m && typeof window !== 'undefined' && window.DisciplineMarket) {
    m = window.DisciplineMarket.detectMarket(symbol);
  }
  if (base.getTimeApiForMarket) return base.getTimeApiForMarket(m || 'us');
  return base;
}

function getDisciplineMarketApi() {
  if (typeof window !== 'undefined' && window.DisciplineMarket) return window.DisciplineMarket;
  if (typeof self !== 'undefined' && self.DisciplineMarket) return self.DisciplineMarket;
  if (typeof DisciplineMarket !== 'undefined') return DisciplineMarket;
  return null;
}

/**
 * 为历史交易建立轻量索引，避免规则重复全表扫描
 * @param {object[]} trades
 * @returns {{ bySymbol: object, bySymbolDay: object, sorted: object[] }}
 */
function buildDisciplineTradeIndex(trades, timeApi) {
  const bySymbol = {};
  const bySymbolDay = {};
  const sorted = (trades || []).slice().sort((a, b) => a.timestamp - b.timestamp);
  const getDay = timeApi
    ? (ts) => timeApi.getNyTradingDayKey(ts)
    : (ts) => new Date(ts).toISOString().slice(0, 10);

  sorted.forEach((t) => {
    const sym = String(t.symbol || '').toUpperCase();
    if (!bySymbol[sym]) bySymbol[sym] = [];
    bySymbol[sym].push(t);

    const dayKey = getDay(t.timestamp);
    const key = sym + '|' + dayKey;
    if (!bySymbolDay[key]) {
      bySymbolDay[key] = { symbol: sym, dayKey, hasBuy: false, hasSell: false, trades: [] };
    }
    const bucket = bySymbolDay[key];
    bucket.trades.push(t);
    if (t.direction === 'buy') bucket.hasBuy = true;
    if (t.direction === 'sell') bucket.hasSell = true;
  });

  return { bySymbol, bySymbolDay, sorted };
}

/**
 * 返回某笔交易相对计划的全部偏差告警
 */
function checkTradePlanAll(trade, plans, rules) {
  const sym = String(trade.symbol || '').toUpperCase();
  const openPlans = (plans || []).filter(
    (p) => p.status !== 'closed' && String(p.symbol).toUpperCase() === sym
  );
  const out = [];
  const requirePlan = !!rules.requireTradePlan;

  if (openPlans.length === 0) {
    if (requirePlan) {
      out.push({
        priority: 0.5,
        ruleId: 'planRequired',
        level: 'critical',
        title: '缺少交易计划',
        message: `${sym} 尚无有效计划单。执行器模式要求先写计划再下单记录，避免情绪化即兴操作`
      });
    }
    return out;
  }

  const plan = openPlans.sort((a, b) => b.createdAt - a.createdAt)[0];

  if (plan.direction && plan.direction !== 'any' && plan.direction !== trade.direction) {
    out.push({
      priority: 0.6,
      ruleId: 'planDirectionMismatch',
      level: 'critical',
      title: '偏离计划方向',
      message: `计划方向为 ${plan.direction === 'buy' ? '买入' : '卖出'}，本次为 ${trade.direction === 'buy' ? '买入' : '卖出'}`
    });
  }
  if (plan.maxPositionPct != null && Number(trade.positionPct) > Number(plan.maxPositionPct)) {
    out.push({
      priority: 0.6,
      ruleId: 'planSizeMismatch',
      level: 'critical',
      title: '仓位超过计划上限',
      message: `本次 ${Number(trade.positionPct).toFixed(2)}% 超过计划上限 ${Number(plan.maxPositionPct).toFixed(2)}%`
    });
  }
  if (plan.maxEmotion != null && Number(trade.emotion) > Number(plan.maxEmotion)) {
    out.push({
      priority: 0.7,
      ruleId: 'planEmotionMismatch',
      level: 'warning',
      title: '情绪高于计划上限',
      message: `计划情绪上限 ${plan.maxEmotion}，本次自评 ${trade.emotion}`
    });
  }
  if (Array.isArray(plan.allowedMotives) && plan.allowedMotives.length > 0) {
    if (plan.allowedMotives.indexOf(trade.motive) === -1) {
      out.push({
        priority: 0.7,
        ruleId: 'planMotiveMismatch',
        level: 'warning',
        title: '动机不在计划白名单',
        message: `本次动机「${DISCIPLINE_MOTIVE_LABELS[trade.motive] || trade.motive}」不在计划允许列表中`
      });
    }
  }
  return out;
}

/**
 * 规则 1：PDT（Pattern Day Trader）
 * margin 且净值 < 25000 时，统计 lookback 交易日内的 day trade 次数
 * 仅当本次操作使该标的在当日形成 buy+sell 回转时告警
 */
function checkPdtRule(trade, trades, rules, timeApi) {
  if (!rules.pdtEnabled || !rules.isMarginAccount) return null;
  if (Number(rules.pdtAccountEquity) >= 25000) return null;
  if (!timeApi) return null;

  const lookback = Number(rules.pdtLookbackTradingDays) || 5;
  const maxDt = Number(rules.pdtMaxDayTrades) || 3;
  const allTrades = (trades || []).concat([trade]);
  const index = buildDisciplineTradeIndex(allTrades, timeApi);
  const dayKeys = timeApi.getNyLookbackTradingDayKeys(trade.timestamp, lookback);

  const sym = String(trade.symbol || '').toUpperCase();
  const todayKey = timeApi.getNyTradingDayKey(trade.timestamp);
  const todayBucket = index.bySymbolDay[sym + '|' + todayKey];
  // 本次未形成当日回转则不报 PDT
  if (!todayBucket || !(todayBucket.hasBuy && todayBucket.hasSell)) return null;

  let dayTradeCount = 0;
  Object.keys(index.bySymbolDay).forEach((k) => {
    const bucket = index.bySymbolDay[k];
    if (!dayKeys.has(bucket.dayKey)) return;
    if (bucket.hasBuy && bucket.hasSell) dayTradeCount += 1;
  });

  if (dayTradeCount >= maxDt) {
    return {
      priority: 1,
      ruleId: 'pdtCritical',
      level: 'critical',
      title: 'PDT 限制风险',
      message: `再次进行当日回转交易可能导致账户被标记为 Pattern Day Trader，交易权限可能被限制 90 天（本周期已计 ${dayTradeCount} 次 day trade，上限 ${maxDt}）`
    };
  }
  if (dayTradeCount === maxDt - 1) {
    return {
      priority: 1,
      ruleId: 'pdtWarning',
      level: 'warning',
      title: 'PDT 接近上限',
      message: `您本周期内已完成 ${dayTradeCount} 次当日回转交易，再进行 1 次将可能触发 PDT 限制`
    };
  }
  return null;
}

/**
 * 规则 2：越跌越补仓（Averaging Down）
 */
function checkAveragingDown(trade, positions, trades, rules) {
  if (trade.direction !== 'buy') return null;
  const sym = String(trade.symbol || '').toUpperCase();
  const existing = positions && positions[sym];
  if (!existing || !(existing.positionPct > 0)) return null;

  const price = trade.price == null || trade.price === '' ? null : Number(trade.price);
  if (price == null || isNaN(price)) return null;

  let avgCost = existing.avgCost != null ? Number(existing.avgCost) : null;
  if (avgCost == null || isNaN(avgCost)) {
    avgCost = calcDisciplineWeightedAvgCost(sym, trades);
  }
  if (avgCost == null || avgCost <= 0) return null;

  const pnlPct = ((price - avgCost) / avgCost) * 100;
  const threshold = Number(rules.averagingDownDropPct);
  if (pnlPct <= threshold) {
    return {
      priority: 2,
      ruleId: 'averagingDown',
      level: 'warning',
      title: '越跌越补仓',
      message: `${sym} 当前浮亏已达 ${pnlPct.toFixed(1)}%，此次仍在加仓，请确认这是计划内的分批建仓，而非摊平亏损的冲动操作`
    };
  }
  return null;
}

/**
 * 规则 3：报复性交易（Revenge Trading）
 */
function checkRevengeTrading(trade, trades, rules) {
  if (trade.direction !== 'buy') return null;
  const history = (trades || []).slice().sort((a, b) => b.timestamp - a.timestamp);
  if (history.length === 0) return null;
  const last = history[0];
  if (!(last.direction === 'sell' && last.motive === 'stopLoss')) return null;

  const cooldownMin = Number(rules.revengeTradeCooldownMinutes);
  const elapsedMs = trade.timestamp - last.timestamp;
  if (elapsedMs < 0 || elapsedMs > cooldownMin * 60 * 1000) return null;

  const emotionHot = Number(trade.emotion) >= Number(rules.emotionAlertThreshold);
  const chase = trade.motive === 'chase';
  if (!emotionHot && !chase) return null;

  const mins = Math.max(1, Math.round(elapsedMs / 60000));
  return {
    priority: 3,
    ruleId: 'revengeTrade',
    level: 'critical',
    title: '疑似报复性交易',
    message: `距离上一次止损仅 ${mins} 分钟，这次操作看起来像是想快速回本，建议先冷静一下`
  };
}

/**
 * 判断一笔 sell 是否为亏损卖出（相对卖出前的加权成本）
 */
function isDisciplineLosingSell(sellTrade, trades) {
  if (!sellTrade || sellTrade.direction !== 'sell') return false;
  const price = sellTrade.price == null || sellTrade.price === '' ? null : Number(sellTrade.price);
  if (price == null || isNaN(price)) return false;
  const prior = (trades || []).filter(
    (t) =>
      String(t.symbol).toUpperCase() === String(sellTrade.symbol).toUpperCase() &&
      t.timestamp < sellTrade.timestamp
  );
  const avgCost = calcDisciplineWeightedAvgCost(sellTrade.symbol, prior);
  if (avgCost == null) return false;
  return price < avgCost;
}

/**
 * 规则 11：Wash Sale（洗售）提醒
 * - 亏损卖出时：检查过去 30 美东自然日内是否有同标的买入
 * - 买入时：检查过去 30 美东自然日内是否有同标的亏损卖出
 */
function checkWashSale(trade, trades, timeApi) {
  if (!timeApi) return null;
  const sym = String(trade.symbol || '').toUpperCase();
  const index = buildDisciplineTradeIndex(trades, timeApi);
  const symbolTrades = index.bySymbol[sym] || [];

  if (trade.direction === 'sell') {
    if (!isDisciplineLosingSell(trade, trades)) return null;
    const hasRecentBuy = symbolTrades.some(
      (t) =>
        t.direction === 'buy' &&
        t.timestamp < trade.timestamp &&
        timeApi.isWithinNyCalendarDays(t.timestamp, trade.timestamp, 30)
    );
    if (hasRecentBuy) {
      return {
        priority: 11,
        ruleId: 'washSale',
        level: 'info',
        title: 'Wash Sale 税务提醒',
        message: `此次卖出为亏损平仓，若在前后30天内买回 ${sym} 或高度相似标的，此笔亏损可能因 Wash Sale 规则无法用于抵税，建议咨询税务顾问确认`
      };
    }
    // 卖出时若过去 30 天无买入，仍给出前瞻提示（info），避免用户忽略后续买回风险
    // 按需求：匹配上才触发；过去无 buy 则不报，等下次 buy 时回溯
    return null;
  }

  if (trade.direction === 'buy') {
    const hasLosingSell = symbolTrades.some((t) => {
      if (t.direction !== 'sell') return false;
      if (!timeApi.isWithinNyCalendarDays(t.timestamp, trade.timestamp, 30)) return false;
      return isDisciplineLosingSell(t, trades);
    });
    if (hasLosingSell) {
      return {
        priority: 11,
        ruleId: 'washSale',
        level: 'info',
        title: 'Wash Sale 税务提醒',
        message: `检测到过去30天内存在 ${sym} 的亏损卖出，此次买回可能使该笔亏损因 Wash Sale 规则无法用于抵税，建议咨询税务顾问确认`
      };
    }
  }
  return null;
}

/**
 * 根据本次操作计算操作后的模拟持仓（仅多头；不支持卖空）
 * TODO(V2): 支持 short selling
 * @param {object} positions - { [symbol]: { symbol, positionPct, avgCost?, updatedAt } }
 * @param {object} trade
 * @returns {{ nextPositions: object, error: string|null, projectedPct: number }}
 */
function applyDisciplineTradeToPositions(positions, trade) {
  const next = Object.assign({}, positions || {});
  const symbol = String(trade.symbol || '').toUpperCase();
  const dir = trade.direction;
  const pct = Number(trade.positionPct) || 0;
  const price = trade.price == null || trade.price === '' ? null : Number(trade.price);
  const existing = next[symbol] ? Object.assign({}, next[symbol]) : null;

  if (dir === 'sell') {
    if (!existing || existing.positionPct <= 0) {
      return {
        nextPositions: next,
        error: '当前未支持空头仓位记录，V1 版本仅支持多头交易记录',
        projectedPct: 0
      };
    }
    const remain = existing.positionPct - pct;
    if (remain <= 0.0001) {
      delete next[symbol];
      return { nextPositions: next, error: null, projectedPct: 0 };
    }
    existing.positionPct = Math.round(remain * 100) / 100;
    existing.updatedAt = trade.timestamp;
    next[symbol] = existing;
    return { nextPositions: next, error: null, projectedPct: existing.positionPct };
  }

  // buy = 开仓/加仓多头
  if (!existing) {
    next[symbol] = {
      symbol,
      positionPct: pct,
      avgCost: price != null && !isNaN(price) ? roundDisciplineEnginePrice(price) : null,
      costWeightPct: price != null && !isNaN(price) ? pct : 0,
      updatedAt: trade.timestamp
    };
    return { nextPositions: next, error: null, projectedPct: pct };
  }

  const prevPct = existing.positionPct;
  const newPct = prevPct + pct;
  // 加权平均成本：仅当本次有 price 时更新
  if (price != null && !isNaN(price)) {
    const prevWeight = existing.costWeightPct || 0;
    const prevAvg = existing.avgCost;
    if (prevAvg != null && prevWeight > 0) {
      existing.avgCost = roundDisciplineEnginePrice((prevAvg * prevWeight + price * pct) / (prevWeight + pct));
      existing.costWeightPct = prevWeight + pct;
    } else {
      existing.avgCost = roundDisciplineEnginePrice(price);
      existing.costWeightPct = pct;
    }
  }
  existing.positionPct = Math.round(newPct * 100) / 100;
  existing.updatedAt = trade.timestamp;
  next[symbol] = existing;
  return { nextPositions: next, error: null, projectedPct: existing.positionPct };
}

/**
 * 规则 4：单一标的仓位超限
 */
function checkSinglePositionCap(trade, projectedPct, rules) {
  const cap = Number(rules.singlePositionCapPct);
  if (projectedPct > cap) {
    return {
      priority: 4,
      ruleId: 'singlePositionCap',
      level: 'critical',
      title: '单一标的仓位超限',
      message: `${trade.symbol} 操作后仓位将达到 ${projectedPct.toFixed(2)}%，超过你设置的单标的上限 ${cap}%`
    };
  }
  return null;
}

/**
 * 规则 5：情绪化追涨
 */
function checkEmotionalChase(trade, rules) {
  const threshold = Number(rules.emotionAlertThreshold);
  if (trade.motive === 'chase' && Number(trade.emotion) >= threshold) {
    return {
      priority: 5,
      ruleId: 'emotionalChase',
      level: 'critical',
      title: '情绪化追涨',
      message: `动机为追涨且情绪自评为 ${trade.emotion}/5（阈值 ${threshold}），请确认这不是冲动追高`
    };
  }
  return null;
}

/**
 * 规则 6：加仓冷静期
 */
function checkBuyCooldown(trade, trades, rules) {
  if (trade.direction !== 'buy') return null;
  const hours = Number(rules.cooldownHours);
  const cooldownMs = hours * 60 * 60 * 1000;
  const symbol = String(trade.symbol || '').toUpperCase();
  const history = (trades || []).filter(
    (t) => String(t.symbol).toUpperCase() === symbol && t.direction === 'buy' && t.timestamp < trade.timestamp
  );
  if (history.length === 0) return null;
  history.sort((a, b) => b.timestamp - a.timestamp);
  const lastBuy = history[0];
  const elapsed = trade.timestamp - lastBuy.timestamp;
  if (elapsed < cooldownMs) {
    const remainH = ((cooldownMs - elapsed) / (60 * 60 * 1000)).toFixed(1);
    return {
      priority: 6,
      ruleId: 'buyCooldown',
      level: 'warning',
      title: '加仓冷静期',
      message: `${symbol} 距上次买入不足 ${hours} 小时（还剩约 ${remainH} 小时），请确认是否在冷静期内追加买入`
    };
  }
  return null;
}

/**
 * 规则 7：单日交易频次过高（Overtrading）
 * 按美东自然日统计（含本次），超过 maxDailyTrades 时 warning
 */
function checkOvertrading(trade, trades, rules, timeApi) {
  if (!timeApi) return null;
  const maxDaily = Number(rules.maxDailyTrades);
  if (!maxDaily || maxDaily <= 0) return null;

  const dayKey = timeApi.getNyTradingDayKey(trade.timestamp);
  let count = 1; // 含本次
  (trades || []).forEach((t) => {
    if (t.timestamp >= trade.timestamp) return;
    if (timeApi.getNyTradingDayKey(t.timestamp) === dayKey) count += 1;
  });

  if (count > maxDaily) {
    return {
      priority: 7,
      ruleId: 'overtrading',
      level: 'warning',
      title: '单日交易频次过高',
      message: `你今天已经完成 ${count} 笔交易，交易频率明显高于平时，容易陷入情绪化操作（上限 ${maxDaily} 笔）`
    };
  }
  return null;
}

/**
 * 规则 9：盘前盘后大仓位预警
 */
function checkAfterHoursSize(trade, rules) {
  const warnPct = Number(rules.afterHoursSizeWarningPct);
  if (trade.marketSession !== 'regular' && Number(trade.positionPct) > warnPct) {
    const sessionLabel =
      trade.marketSession === 'preMarket' ? '盘前' : '盘后';
    return {
      priority: 9,
      ruleId: 'afterHoursSize',
      level: 'warning',
      title: '盘前盘后大仓位预警',
      message: `当前为${sessionLabel}时段，本次仓位 ${Number(trade.positionPct).toFixed(2)}% 超过建议上限 ${warnPct}%；盘前盘后流动性较差，滑点风险更高`
    };
  }
  return null;
}

/**
 * 规则 8：止损/止盈线参考（加权平均成本）
 * 用当前 price 与历史 buy 加权成本比较；无可用成本或无当前价则跳过
 */
function checkStopTakeProfit(trade, trades, rules, market) {
  const price = trade.price == null || trade.price === '' ? null : Number(trade.price);
  if (price == null || isNaN(price)) return null;

  const avgCost = calcDisciplineWeightedAvgCost(trade.symbol, trades);
  if (avgCost == null || avgCost <= 0) return null;

  const pnlPct = ((price - avgCost) / avgCost) * 100;
  const stopLoss = Number(rules.stopLossPct);
  const takeProfit = Number(rules.takeProfitPct);
  const marketApi = getDisciplineMarketApi();
  const cur = marketApi && marketApi.currencySymbol
    ? marketApi.currencySymbol(trade.symbol)
    : (market === 'cn' ? '¥' : '$');

  if (pnlPct <= stopLoss) {
    return {
      priority: 8,
      ruleId: 'stopLossRef',
      level: 'warning',
      title: '触及止损参考线',
      message: `${trade.symbol} 相对加权成本 ${cur}${Number(avgCost).toFixed(3)} 浮亏 ${pnlPct.toFixed(1)}%，已达到止损参考线 ${stopLoss}%（提醒，非强制）`
    };
  }
  if (pnlPct >= takeProfit) {
    return {
      priority: 8,
      ruleId: 'takeProfitRef',
      level: 'warning',
      title: '触及止盈参考线',
      message: `${trade.symbol} 相对加权成本 ${cur}${Number(avgCost).toFixed(3)} 浮盈 ${pnlPct.toFixed(1)}%，已达到止盈参考线 ${takeProfit}%（提醒，非强制）`
    };
  }
  return null;
}

/**
 * 规则 10：行业集中度超限
 * @param {object} nextPositions 操作后持仓
 * @param {string} sector 本次标的所属行业
 * @param {object} userSectorMap
 * @param {object} builtinSectorMap
 * @param {object} rules
 */
function checkSectorConcentration(nextPositions, sector, userSectorMap, builtinSectorMap, rules) {
  const cap = Number(rules.sectorCapPct);
  let sectorPct = 0;
  Object.keys(nextPositions || {}).forEach((sym) => {
    const pos = nextPositions[sym];
    const resolved = resolveDisciplineSector(sym, userSectorMap, builtinSectorMap);
    if (resolved.sector === sector) {
      sectorPct += Number(pos.positionPct) || 0;
    }
  });
  sectorPct = Math.round(sectorPct * 100) / 100;
  if (sectorPct > cap) {
    return {
      priority: 10,
      ruleId: 'sectorCap',
      level: 'warning',
      title: '行业集中度超限',
      message: `你的${sector}板块合计仓位将达到 ${sectorPct.toFixed(2)}%，超过设定的 ${cap}% 上限，组合集中度偏高`
    };
  }
  return null;
}

/**
 * 运行纪律检测（按优先级排序）
 * @param {{ trade: object, positions: object, trades: object[], rules: object, userSectorMap?: object, builtinSectorMap?: object }} input
 * @returns {{ alerts: object[], projectedPct: number, positionError: string|null, nextPositions: object, sector: string }}
 */
function runDisciplineChecks(input) {
  const trade = input.trade;
  const positions = input.positions || {};
  const trades = input.trades || [];
  const rules = getDisciplineMergedRules(input.rules);
  const userSectorMap = input.userSectorMap || {};
  const builtinSectorMap = input.builtinSectorMap || {};
  const sectorInfo = resolveDisciplineSector(trade.symbol, userSectorMap, builtinSectorMap);
  const marketApi = getDisciplineMarketApi();
  const tradeMarket = (trade && trade.market)
    || (marketApi ? marketApi.detectMarket(trade.symbol) : 'us');
  const timeApi = getDisciplineTimeHelpersForTrade(trade.symbol, tradeMarket);
  const plans = input.plans || [];
  const pack = marketApi && marketApi.getPack ? marketApi.getPack(tradeMarket) : null;
  const features = (pack && pack.features) || { pdt: true, washSale: true, afterHoursSize: true };

  const applied = applyDisciplineTradeToPositions(positions, trade);
  const alerts = [];

  if (applied.error) {
    return {
      alerts: [{
        priority: 0,
        ruleId: 'longOnlyGuard',
        level: 'critical',
        title: '不支持空头记录',
        message: applied.error
      }],
      projectedPct: 0,
      positionError: applied.error,
      nextPositions: positions,
      sector: sectorInfo.sector,
      hardBlocked: true
    };
  }

  // 计划门禁 + 规则 1–11
  checkTradePlanAll(trade, plans, rules).forEach((a) => alerts.push(a));

  const marketRules = Object.assign({}, rules);
  if (!features.pdt) marketRules.pdtEnabled = false;

  const checkers = [
    () => (features.pdt ? checkPdtRule(trade, trades, marketRules, timeApi) : null),
    () => checkAveragingDown(trade, positions, trades, rules),
    () => checkRevengeTrading(trade, trades, rules),
    () => checkSinglePositionCap(trade, applied.projectedPct, rules),
    () => checkEmotionalChase(trade, rules),
    () => checkBuyCooldown(trade, trades, rules),
    () => checkOvertrading(trade, trades, rules, timeApi),
    () => checkStopTakeProfit(trade, trades, rules, tradeMarket),
    () => (features.afterHoursSize ? checkAfterHoursSize(trade, rules) : null),
    () => checkSectorConcentration(
      applied.nextPositions,
      sectorInfo.sector,
      userSectorMap,
      builtinSectorMap,
      rules
    ),
    () => (features.washSale ? checkWashSale(trade, trades, timeApi) : null)
  ];

  checkers.forEach((fn) => {
    const result = fn();
    if (result) alerts.push(result);
  });

  alerts.sort((a, b) => a.priority - b.priority);

  if (alerts.length === 0) {
    alerts.push({
      priority: 99,
      ruleId: 'ok',
      level: 'info',
      title: '纪律检查通过',
      message: `${trade.symbol} ${trade.direction === 'buy' ? '买入' : '卖出'} ${Number(trade.positionPct).toFixed(2)}% 未触发纪律告警`
    });
  }

  const hasCritical = alerts.some((a) => a.level === 'critical');
  const hardBlocked = !!rules.hardBlockOnCritical && hasCritical;

  return {
    alerts,
    projectedPct: applied.projectedPct,
    positionError: null,
    nextPositions: applied.nextPositions,
    sector: sectorInfo.sector,
    hardBlocked,
    hasCritical
  };
}

/**
 * 将引擎告警转为可持久化记录
 */
function buildDisciplineAlertRecords(engineAlerts, trade) {
  const now = Date.now();
  return (engineAlerts || []).map((a, idx) => ({
    id: `da_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
    level: a.level,
    title: a.title,
    message: a.message,
    ruleId: a.ruleId,
    priority: a.priority,
    symbol: trade.symbol,
    tradeId: trade.id,
    timestamp: now,
    read: false
  }));
}

/**
 * 纪律健康度：基于最近 N 笔交易中触发 critical/warning 的比例
 * 分数越低说明近期纪律偏离越多；无样本时返回 100
 * @param {object[]} trades
 * @param {object[]} alerts
 * @param {number} [lookback=30]
 * @returns {{ score: number, sampleSize: number, badCount: number, label: string }}
 */
function calcDisciplineHealthScore(trades, alerts, lookback) {
  const n = lookback == null ? 30 : lookback;
  const recent = (trades || []).slice().sort((a, b) => b.timestamp - a.timestamp).slice(0, n);
  if (recent.length === 0) {
    return { score: 100, sampleSize: 0, badCount: 0, label: '暂无交易样本' };
  }

  const tradeIds = {};
  recent.forEach((t) => {
    if (t.id) tradeIds[t.id] = true;
  });

  const badTradeIds = {};
  (alerts || []).forEach((a) => {
    if (!a || !a.tradeId || !tradeIds[a.tradeId]) return;
    if (a.ruleId === 'ok') return;
    if (a.level === 'critical' || a.level === 'warning') {
      badTradeIds[a.tradeId] = true;
    }
  });

  const badCount = Object.keys(badTradeIds).length;
  const score = Math.max(0, Math.min(100, Math.round(100 * (1 - badCount / recent.length))));
  let label = '纪律良好';
  if (score < 40) label = '纪律偏弱，建议复盘';
  else if (score < 70) label = '有待改善';
  else if (score < 90) label = '整体可控';

  return { score, sampleSize: recent.length, badCount, label };
}

/**
 * 按现价把账面仓位折算为市值占比（其余资产不变的近似）
 * livePct = bookPct * (price / avgCost)
 * @returns {{ bookPct: number, livePct: number|null, pnlPct: number|null, currentPrice: number|null }}
 */
function calcDisciplineLivePositionMetrics(position, currentPrice) {
  const bookPct = Math.round((Number(position && position.positionPct) || 0) * 100) / 100;
  const cost = position && position.avgCost != null ? Number(position.avgCost) : null;
  const price = currentPrice != null && currentPrice !== '' ? Number(currentPrice) : null;
  if (!(bookPct > 0) || !(cost > 0) || !(price > 0)) {
    return { bookPct, livePct: null, pnlPct: null, currentPrice: price > 0 ? price : null };
  }
  const livePct = Math.round(bookPct * (price / cost) * 100) / 100;
  const pnlPct = Math.round(((price - cost) / cost) * 1000) / 10;
  return { bookPct, livePct, pnlPct, currentPrice: price };
}

/**
 * 股价触及阈值时的纪律分叉：越跌越买 vs 止损离场（或止盈 vs 持有）
 * 纯函数；不荐股，只对照计划动机与规则阈值。
 */
function analyzePriceDecisionFork(input) {
  const opts = input || {};
  const sym = String(opts.symbol || '').trim().toUpperCase();
  const kind = String(opts.kind || '');
  const isDown = kind === 'dayDn' || kind === 'costDn';
  const isUp = kind === 'dayUp' || kind === 'costUp';
  const rules = getDisciplineMergedRules(opts.rules || {});
  const price = opts.currentPrice != null ? Number(opts.currentPrice) : null;
  let avgCost = opts.avgCost != null ? Number(opts.avgCost) : null;
  if (!(avgCost > 0) && opts.costPrice != null) avgCost = Number(opts.costPrice);

  let pnlPct = null;
  if (price > 0 && avgCost > 0) {
    pnlPct = Math.round(((price - avgCost) / avgCost) * 1000) / 10;
  } else if (opts.pct != null && (kind === 'costDn' || kind === 'costUp')) {
    pnlPct = Math.round(Number(opts.pct) * 10) / 10;
  }

  const plans = opts.plans || [];
  const openPlan = plans.find((p) =>
    p && String(p.symbol || '').toUpperCase() === sym && p.status !== 'closed'
  ) || null;
  const motives = openPlan && Array.isArray(openPlan.allowedMotives)
    ? openPlan.allowedMotives
    : null;
  const allowsDip = !motives || motives.indexOf('dip') >= 0;
  const allowsStop = !motives || motives.indexOf('stopLoss') >= 0;
  const allowsTakeProfit = !motives || motives.indexOf('takeProfit') >= 0;
  const planSellOk = !openPlan || openPlan.direction === 'sell' || openPlan.direction === 'any';
  const planBuyOk = !openPlan || openPlan.direction === 'buy' || openPlan.direction === 'any';

  const stopLoss = Number(rules.stopLossPct);
  const takeProfit = Number(rules.takeProfitPct);
  const avgDown = Number(rules.averagingDownDropPct);

  let recommendation = 'ambiguous';
  let label = '需对照计划再决定';
  const reasons = [];
  let preferredMotive = null;
  let preferredDirection = null;

  if (isDown) {
    const atStop = pnlPct != null && Number.isFinite(stopLoss) && pnlPct <= stopLoss;
    const atAvgDown = pnlPct != null && Number.isFinite(avgDown) && pnlPct <= avgDown;

    if (atStop) {
      recommendation = 'stopExit';
      label = '倾向：止损离场';
      preferredMotive = 'stopLoss';
      preferredDirection = 'sell';
      reasons.push(`相对成本浮亏约 ${pnlPct}% ，已达止损参考线 ${stopLoss}%`);
      if (!planSellOk) reasons.push('当前 open 计划方向不含卖出，建议先改计划再落账');
      else if (!allowsStop) reasons.push('计划允许动机未含「止损」，建议先改计划或关闭后重建');
      if (allowsDip && atAvgDown) {
        reasons.push('虽也触及「越跌越补」阈值，但止损线优先：先离场再谈是否另开逢低计划');
      }
    } else if (allowsDip && planBuyOk && (atAvgDown || kind === 'dayDn' || kind === 'costDn')) {
      recommendation = 'dipBuy';
      label = '倾向：计划内越跌越买（需再过门禁）';
      preferredMotive = 'dip';
      preferredDirection = 'buy';
      if (atAvgDown) reasons.push(`相对成本约 ${pnlPct}% ，已达越跌越补参考阈值 ${avgDown}%`);
      else reasons.push('下跌阈值已触发；若计划允许「逢低」，可评估小仓加仓，但须过仓位/情绪门禁');
      if (!openPlan) reasons.push('尚无 open 计划：加仓前建议先建「逢低」计划');
      if (pnlPct != null && Number.isFinite(stopLoss) && pnlPct > stopLoss) {
        reasons.push(`尚未触及止损线 ${stopLoss}%；若信念不足，也可选减仓而非加仓`);
      }
    } else if (allowsStop && planSellOk) {
      recommendation = 'stopExit';
      label = '倾向：减仓/止损复盘';
      preferredMotive = 'stopLoss';
      preferredDirection = 'sell';
      reasons.push('下跌已破监控阈值，且计划更支持卖出/止损动机');
    } else {
      recommendation = 'ambiguous';
      label = '分叉未决：先对齐计划';
      reasons.push('下跌已触发监控，但 open 计划未明确支持「逢低加仓」或「止损卖出」');
      reasons.push('请到「计划」补允许动机，再到「执行」落账，勿口头决定');
    }
  } else if (isUp) {
    const atTp = pnlPct != null && Number.isFinite(takeProfit) && pnlPct >= takeProfit;
    if (atTp) {
      recommendation = 'takeProfit';
      label = allowsTakeProfit && planSellOk
        ? '倾向：按计划止盈落账'
        : '倾向：止盈复盘（核对计划）';
      preferredMotive = 'takeProfit';
      preferredDirection = 'sell';
      reasons.push(
        pnlPct != null
          ? `相对成本浮盈约 ${pnlPct}% ，已达止盈参考线 ${takeProfit}%`
          : `已达止盈参考线 ${takeProfit}%`
      );
      if (!allowsTakeProfit || !planSellOk) {
        reasons.push('请确认计划允许止盈卖出后再落账');
      }
    } else {
      recommendation = 'holdPlan';
      label = '倾向：持有并核对仓位上限';
      reasons.push('上涨阈值触发，但未到止盈参考线；优先防追涨加仓');
    }
  } else {
    reasons.push('未知波动类型，请人工对照计划');
  }

  if (!reasons.length) reasons.push('请打开告警对照计划后，到执行页落账');

  return {
    symbol: sym,
    kind,
    recommendation,
    label,
    reasons,
    preferredMotive,
    preferredDirection,
    pnlPct,
    avgCost: avgCost > 0 ? avgCost : null,
    currentPrice: price > 0 ? price : null,
    stopLossPct: stopLoss,
    takeProfitPct: takeProfit,
    averagingDownDropPct: avgDown,
    hasOpenPlan: !!openPlan,
    openPlanId: openPlan ? openPlan.id : null
  };
}

const DisciplineEngineApi = {
  DEFAULT_RULES: DISCIPLINE_DEFAULT_RULES,
  MOTIVE_LABELS: DISCIPLINE_MOTIVE_LABELS,
  SECTOR_OPTIONS: DISCIPLINE_SECTOR_OPTIONS,
  RULE_PRESETS: DISCIPLINE_RULE_PRESETS,
  REVIEW_CASES: DISCIPLINE_REVIEW_CASES,
  getRulePreset: getDisciplineRulePreset,
  listRulePresets: listDisciplineRulePresets,
  getReviewCase: getDisciplineReviewCase,
  listReviewCases: listDisciplineReviewCases,
  pickProRuleFields: pickDisciplineProRuleFields,
  getMergedRules: getDisciplineMergedRules,
  resolveSector: resolveDisciplineSector,
  hasKnownSector: hasDisciplineKnownSector,
  calcWeightedAvgCost: calcDisciplineWeightedAvgCost,
  calcLivePositionMetrics: calcDisciplineLivePositionMetrics,
  analyzePriceDecisionFork: analyzePriceDecisionFork,
  buildTradeIndex: buildDisciplineTradeIndex,
  isLosingSell: isDisciplineLosingSell,
  applyTradeToPositions: applyDisciplineTradeToPositions,
  checkTradePlanAll: checkTradePlanAll,
  runChecks: runDisciplineChecks,
  buildAlertRecords: buildDisciplineAlertRecords,
  calcHealthScore: calcDisciplineHealthScore
};

if (typeof window !== 'undefined') {
  window.DisciplineEngine = DisciplineEngineApi;
}
if (typeof self !== 'undefined' && typeof window === 'undefined') {
  self.DisciplineEngine = DisciplineEngineApi;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DisciplineEngineApi;
}
