// AI 财务助手：多模型配置、持仓/纪律上下文、1–3 模型对比
// 未来纪律模块「AI 分析顾问」可复用本文件，无需另建调用层

const AI_PROVIDERS = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    storageKey: 'deepseekApiKey',
    placeholder: 'sk-...'
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    storageKey: 'geminiApiKey',
    placeholder: 'AIza...'
  },
  claude: {
    id: 'claude',
    label: 'Claude',
    storageKey: 'claudeApiKey',
    placeholder: 'sk-ant-...'
  },
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    storageKey: 'chatgptApiKey',
    placeholder: 'sk-...'
  },
  grok: {
    id: 'grok',
    label: 'Grok',
    storageKey: 'grokApiKey',
    placeholder: 'xai-...'
  }
};

const AI_SYSTEM_PROMPT = `你是「纪律复盘助手」。先答用户问题，再按需结合纪律；不是荐股机器人。

硬限制：
- 不要具体买卖点、目标价、仓位加减建议数字
- 未在 <<<NEWS>>> / <<<QUOTE>>> / 用户粘贴中出现的精确 PE/财务数字，不要假装已核实

关于「股价涨跌原因 / 新闻 / 消息面」类问题（极重要）：
- 纪律账本 **不是** 新闻源。禁止回答「账本没有新闻所以无法查原因」这类推卸。
- 若本轮提供了 <<<NEWS>>> / <<<QUOTE>>>：优先据此归纳可能驱动，并注明来源是公开标题摘要。
- 若新闻抓取为空：仍须用公开市场的一般知识给出 **可能因素**（宏观利率、风险偏好、板块轮动、指数成分股、美元等），明确标注「非实时核实 / 需对照当日新闻」，不要只做行为复盘敷衍。
- 市场原因答完后，再用一小段挂回纪律（计划/门禁/动机），不要喧宾夺主。

排版（必须严格遵守，界面会渲染 **加粗**）：
1. 先用一两句交代依据或数据口径（可含日期）
2. 关键数字、关键结论用 **两边各两个星号** 包起来，例如：**上证50滚动市盈率 = 11.05倍**
3. 分小节标题单独成行，标题本身也可加粗，例如：**这个位置属于什么水平**
4. 要点用中文顿号行首「· 」（不要用 Markdown 的 - 或 * 列表）
5. 每条要点：先给结论再短解释；结论中的关键词加粗
6. 最后单独一段 **结论：** 加粗后跟一两句总评
7. 段落之间空一行；不要用 # 标题，不要用 Markdown 列表符

示例结构：
最新数据确认（截至某日）：
**标的/指标 = 数值**

**这个位置属于什么水平**

· **近1年不到5%分位**：说明……

· **相对某基准便宜了约 X**：说明……

**结论：** ……。这不是投资建议。`;

/** 会话内是否曾附带过账本（仅 UI 提示） */
let _aiLedgerContextBound = false;
/** 用户点了「绑定账本」后，下一条消息强制附带 */
let _aiPendingBindLedger = false;
/** 各模型多轮对话历史 */
let _aiChatHistories = {};

const AI_CHAT_HISTORY_MAX = 10;

function resetAiChatSession(options) {
  const opts = options || {};
  _aiChatHistories = {};
  _aiPendingBindLedger = false;
  if (opts.clearBound !== false) {
    _aiLedgerContextBound = false;
  }
  if (typeof updateAiContextBindHint === 'function') updateAiContextBindHint();
}

function getAiChatHistory(providerId) {
  return Array.isArray(_aiChatHistories[providerId]) ? _aiChatHistories[providerId].slice() : [];
}

/** 非账本轮次：去掉含 <<<DATA 的 user 及其后一条 assistant，避免模型被前文账本框死 */
function getAiChatHistoryForTurn(providerId, includeLedger) {
  const hist = getAiChatHistory(providerId);
  if (includeLedger) return hist;
  const out = [];
  for (let i = 0; i < hist.length; i++) {
    const m = hist[i];
    if (m && m.role === 'user' && String(m.content || '').includes('<<<DATA')) {
      if (i + 1 < hist.length && hist[i + 1] && hist[i + 1].role === 'assistant') i += 1;
      continue;
    }
    out.push(m);
  }
  return out;
}

function trimAiChatHistory(messages) {
  const list = Array.isArray(messages) ? messages.slice() : [];
  if (list.length <= AI_CHAT_HISTORY_MAX) return list;
  // 保留首轮（通常含完整账本）+ 最近若干轮
  const head = list.slice(0, 2);
  const tail = list.slice(-(AI_CHAT_HISTORY_MAX - 2));
  const merged = head.concat(tail);
  // 去重相邻重复（极端情况）
  return merged.filter((m, i, arr) => {
    if (i === 0) return true;
    const prev = arr[i - 1];
    return !(prev && prev.role === m.role && prev.content === m.content);
  });
}

function appendAiChatHistory(providerId, userContent, assistantContent) {
  const prev = getAiChatHistory(providerId);
  prev.push({ role: 'user', content: String(userContent || '') });
  prev.push({ role: 'assistant', content: String(assistantContent || '') });
  _aiChatHistories[providerId] = trimAiChatHistory(prev);
}

if (typeof window !== 'undefined') {
  window.applyAiLicenseGates = async function applyAiLicenseGatesStub() { /* replaced in initAiAssistant */ };
}

function aiStorageGet(keys, area) {
  const store = area === 'sync' ? chrome.storage.sync : chrome.storage.local;
  return new Promise((resolve) => store.get(keys, resolve));
}

function aiStorageSet(obj, area) {
  const store = area === 'sync' ? chrome.storage.sync : chrome.storage.local;
  return new Promise((resolve) => store.set(obj, resolve));
}

async function getAiApiKey(providerId) {
  const p = AI_PROVIDERS[providerId];
  if (!p) return null;
  const local = await aiStorageGet([p.storageKey], 'local');
  if (local[p.storageKey]) return local[p.storageKey];
  // 迁移：旧版写在 sync，读一次后落到 local 并删除 sync
  const sync = await aiStorageGet([p.storageKey], 'sync');
  if (sync[p.storageKey]) {
    await aiStorageSet({ [p.storageKey]: sync[p.storageKey] }, 'local');
    await new Promise((resolve) => chrome.storage.sync.remove(p.storageKey, resolve));
    return sync[p.storageKey];
  }
  return null;
}

async function setAiApiKey(providerId, apiKey) {
  const p = AI_PROVIDERS[providerId];
  if (!p) return false;
  await aiStorageSet({ [p.storageKey]: apiKey }, 'local');
  await new Promise((resolve) => chrome.storage.sync.remove(p.storageKey, resolve));
  return true;
}

/**
 * 汇总近 7 日复盘 + 持仓 + 纪律交易/告警，注入到 prompt
 */
async function buildAiPortfolioDisciplineContext() {
  const local = await aiStorageGet([
    'disciplinePositions',
    'disciplineTrades',
    'disciplineAlerts',
    'disciplineRules',
    'disciplinePlans'
  ], 'local');
  const sync = await aiStorageGet(['monitoredStocks'], 'sync');

  const positions = local.disciplinePositions || {};
  const trades = local.disciplineTrades || [];
  const alerts = local.disciplineAlerts || [];
  const plans = local.disciplinePlans || [];
  const monitored = sync.monitoredStocks || [];
  const rules = local.disciplineRules || {};

  let weeklyBlock = '';
  if (typeof window.buildDisciplineWeeklyReview === 'function' && window.DisciplineEngine) {
    const review = window.buildDisciplineWeeklyReview(trades, alerts, plans);
    weeklyBlock = [
      '【近 7 日复盘摘要】',
      review.conclusion,
      `成交 ${review.tradeCount} · critical ${review.critical} · warning ${review.warning} · 强制突破 ${review.forced}`,
      `高情绪 ${review.highEmotionPct}% · 盘外 ${review.offHoursPct}% · 有效计划 ${review.openPlans}`,
      `健康度（近30笔） ${review.health.score}（${review.health.label}）`,
      `动机：${review.motiveLines}`,
      'Top 违规：',
      ...(review.topViolations.length
        ? review.topViolations.map((a, i) =>
          `${i + 1}. [${a.level}] ${a.title}${a.symbol ? ' · ' + a.symbol : ''}`
        )
        : ['（无）'])
    ].join('\n');
  }

  const recentTrades = trades.slice().sort((a, b) => b.timestamp - a.timestamp).slice(0, 15);
  const recentAlerts = alerts
    .filter((a) => a.level === 'critical' || a.level === 'warning')
    .slice(0, 10);

  function redactMoney(text) {
    return String(text || '')
      .replace(/\$\s?\d[\d,]*(?:\.\d+)?/g, '$[金额已隐藏]')
      .replace(/\d[\d,]*(?:\.\d+)?\s*美元/g, '[金额已隐藏]');
  }

  // 隐私：不向模型发送精确美元成本/成交价，仅仓位%与行为字段
  const posLines = Object.keys(positions).length
    ? Object.keys(positions).map((sym) => {
      const p = positions[sym];
      return `- ${sym}: 仓位 ${Number(p.positionPct).toFixed(2)}%`;
    }).join('\n')
    : '- （暂无纪律模块模拟持仓）';

  const tradeLines = recentTrades.length
    ? recentTrades.map((t) => {
      const when = new Date(t.timestamp).toLocaleString();
      const forced = t.forcedOverride ? ' [强制突破]' : '';
      return `- ${when} ${t.symbol} ${t.direction} ${t.positionPct}% 动机=${t.motive} 情绪=${t.emotion} 时段=${t.marketSession}${forced}`;
    }).join('\n')
    : '- （暂无交易记录）';

  const alertLines = recentAlerts.length
    ? recentAlerts.map((a) => {
      const when = new Date(a.timestamp).toLocaleString();
      return `- [${a.level}] ${when} ${redactMoney(a.title)}: ${redactMoney(a.message)}`;
    }).join('\n')
    : '- （近期无 critical/warning 纪律告警）';

  const monitorLines = monitored.length
    ? monitored.map((s) =>
      `- ${s.symbol}（监控） 上阈 ${s.upperThreshold}% / 下阈 ${s.lowerThreshold}%`
    ).join('\n')
    : '- （暂无价格监控标的）';

  const openPlanCount = plans.filter((p) => p && p.status !== 'closed').length;
  const ruleHint = [
    `单标的上限 ${rules.singlePositionCapPct ?? 20}%`,
    `行业上限 ${rules.sectorCapPct ?? 30}%`,
    `单日笔数上限 ${rules.maxDailyTrades ?? 5}`,
    `必须先有计划 ${rules.requireTradePlan !== false ? '是' : '否'}`,
    `有效计划 ${openPlanCount} 个`
  ].join('；');

  return [
    weeklyBlock,
    '',
    '【模拟持仓（纪律模块）】',
    posLines,
    '',
    '【价格监控列表】',
    monitorLines,
    '',
    '【最近交易操作】',
    tradeLines,
    '',
    '【近期纪律告警】',
    alertLines,
    '',
    '【当前纪律规则摘要】',
    ruleHint
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n').trim();
}

const AI_TICKER_STOP = new Set([
  'PE', 'PB', 'ROE', 'ETF', 'AI', 'PDT', 'US', 'USD', 'CEO', 'CFO', 'GDP', 'CPI',
  'THE', 'AND', 'FOR', 'WHY', 'HOW', 'WHAT', 'WHEN', 'WITH', 'FROM', 'THIS', 'THAT',
  'API', 'PRO', 'FREE', 'HTTP', 'HTTPS', 'JSON', 'OR', 'TO', 'IN', 'ON', 'AT', 'OF'
]);

function aiNeedsMarketLookup(userQuestion) {
  const q = String(userQuestion || '');
  return /下降原因|下跌原因|上涨原因|涨跌原因|为什么跌|为何跌|为啥跌|为什么涨|为何涨|查(一?下)?.*原因|新闻|消息面|行情(怎么了|如何)|市场(怎么了|发生了什么)|基本面|财报|宏观|why\s+(did|has|is).*(drop|fall|down|decline)|what.*(happen|news|drove|causing)|price\s*(drop|decline|fall)/i.test(q);
}

async function extractAiTickers(userQuestion) {
  const q = String(userQuestion || '');
  const upper = q.toUpperCase();
  const found = [];
  const re = /\b([A-Z]{1,5})(?:\.[A-Z]{1,2})?\b/g;
  let m;
  while ((m = re.exec(upper)) !== null) {
    const sym = m[1];
    if (AI_TICKER_STOP.has(sym)) continue;
    if (!found.includes(sym)) found.push(sym);
  }
  try {
    const local = await aiStorageGet(['disciplinePositions'], 'local');
    const sync = await aiStorageGet(['monitoredStocks'], 'sync');
    const posKeys = Object.keys(local.disciplinePositions || {});
    const monKeys = (sync.monitoredStocks || []).map((s) => String(s.symbol || '').toUpperCase());
    [...posKeys, ...monKeys].forEach((sym) => {
      const s = String(sym || '').toUpperCase();
      if (!s || found.includes(s)) return;
      if (upper.includes(s)) found.push(s);
    });
  } catch (e) {
    // ignore
  }
  return found.slice(0, 3);
}

function formatAiMarketContextBlock(ctx) {
  if (!ctx) return '';
  const quoteLines = [];
  quoteLines.push(`抓取时间：${ctx.fetchedAt || new Date().toISOString()}`);
  if (ctx.query) quoteLines.push(`检索词：${ctx.query}`);
  if (Array.isArray(ctx.quotes) && ctx.quotes.length) {
    ctx.quotes.forEach((q) => {
      const ch = q.dayChangePct == null ? '—' : `${q.dayChangePct > 0 ? '+' : ''}${q.dayChangePct}%`;
      quoteLines.push(`· ${q.symbol} 现价 ${q.price}${q.previousClose != null ? `（昨收 ${q.previousClose}）` : ''} · 日涨跌 ${ch}`);
    });
  } else {
    quoteLines.push('（未能取到近价）');
  }

  const newsLines = [];
  if (Array.isArray(ctx.news) && ctx.news.length) {
    ctx.news.forEach((n, i) => {
      const meta = [n.media, n.published, n.source].filter(Boolean).join(' · ');
      const sum = n.summary ? ` — ${n.summary}` : '';
      newsLines.push(`${i + 1}. ${n.title}${meta ? `（${meta}）` : ''}${sum}`);
    });
  } else {
    newsLines.push('（抓取为空；请改用公开市场一般知识作答，并标注非实时核实）');
  }

  return [
    '<<<QUOTE',
    quoteLines.join('\n'),
    'QUOTE>>>',
    '',
    '<<<NEWS',
    newsLines.join('\n'),
    'NEWS>>>'
  ].join('\n');
}

async function fetchAiMarketContext(userQuestion) {
  const symbols = await extractAiTickers(userQuestion);
  const query = symbols[0] || String(userQuestion || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  try {
    const ctx = await chrome.runtime.sendMessage({
      type: 'fetchMarketContext',
      symbols,
      query
    });
    if (ctx && typeof ctx === 'object') return ctx;
  } catch (e) {
    console.warn('fetchMarketContext failed', e);
  }
  return {
    ok: false,
    fetchedAt: new Date().toISOString(),
    symbols,
    query,
    quotes: [],
    news: []
  };
}

function aiAsksLedger(userQuestion) {
  const q = String(userQuestion || '');
  // 用户明确要纪律/账本时才自动附带；单纯问股价/新闻/原因不算
  return /账本|纪律复盘|复盘摘要|违规记录|门禁|强制突破|健康度|动机分布|落账记录|本周纪律|近\s*7\s*日复盘|哪里最容易违规|再评估三问|阈值触及三问|我的持仓纪律|结合(我的)?(账本|纪律|持仓)/.test(q);
}

function shouldBindAiLedger(userQuestion, options) {
  const opts = options || {};
  // 仅：账本跳转 / 手动待绑定 / 用户明确提出账本——默认追问不绑
  if (opts.bindLedger || opts.forceContext) return true;
  if (_aiPendingBindLedger) return true;
  return aiAsksLedger(userQuestion);
}

async function buildAiUserPrompt(userQuestion, options) {
  const opts = options || {};
  const includeContext = shouldBindAiLedger(userQuestion, opts);
  const q = String(userQuestion || '').trim();
  const asksFundamentals = /PE|市盈|估值|PB|市净|ROE|股息|财报|基本面|peg/i.test(q);
  const needsMarket = aiNeedsMarketLookup(q) || asksFundamentals;
  const marketCtx = needsMarket ? await fetchAiMarketContext(q) : null;
  const marketBlock = marketCtx ? formatAiMarketContextBlock(marketCtx) : '';

  const fundamentalNote = asksFundamentals
    ? [
      '用户明确要求结合 PE/基本面再评估。',
      '请优先回答该问题；若本轮无账本 DATA，不要假装有持仓数据。',
      '精确 PE 若未出现在 NEWS/QUOTE/用户粘贴中，说明缺失，不要编造。'
    ].join('\n')
    : needsMarket
      ? [
        '用户在问市场/涨跌原因/新闻。请优先依据下方 <<<NEWS>>>/<<<QUOTE>>> 作答。',
        '禁止说「账本没有所以查不到」。本轮若无账本 DATA，不要主动做纪律复盘。'
      ].join('\n')
      : includeContext
        ? '本轮已绑定纪律账本：可结合 DATA 谈行为；若问题偏消息/行情，仍先答问题再挂回纪律。'
        : '本轮未绑定账本。用户未要求纪律复盘时，直接回答问题，不要主动展开账本/持仓复盘。';

  const marketSection = marketBlock ? `${marketBlock}\n` : '';

  if (!includeContext) {
    return {
      prompt: [
        '（普通提问）本轮不附带纪律账本。',
        fundamentalNote,
        '硬限制：不要荐股、不要具体买卖点/目标价。重点用 **文字** 加粗；要点用「· 」分行。',
        '',
        marketSection,
        `用户问题（请优先回答）：${q}`
      ].filter((line) => line !== '').join('\n'),
      includedContext: false,
      includedMarket: !!marketBlock
    };
  }

  const context = await buildAiPortfolioDisciplineContext();
  return {
    prompt: [
      '以下 DATA 是本地纪律账本摘要（仅本轮从账本跳转/用户明确要求/手动绑定时附带）。',
      fundamentalNote,
      '硬限制：不要荐股、不要具体买卖点/目标价。重点用 **文字** 加粗；要点用「· 」分行；结尾给 **结论：**。',
      '',
      '<<<DATA',
      context,
      'DATA>>>',
      '',
      marketSection,
      `用户问题（请优先回答）：${q}`
    ].filter((line) => line !== '').join('\n'),
    includedContext: true,
    includedMarket: !!marketBlock
  };
}

function markAiLedgerContextBound() {
  _aiLedgerContextBound = true;
  _aiPendingBindLedger = false;
  updateAiContextBindHint();
}

const AI_QUICK_PROMPTS = [
  { id: 'week', label: '本周纪律如何？', text: '根据近 7 日复盘摘要，点评我的纪律表现，并给出一句总评。不要荐股。' },
  { id: 'risk', label: '哪里最容易违规？', text: '指出我最容易违规的 1–2 个点（规则/情绪/动机/时段），各举数据证据。不要荐股。' },
  { id: 'habit', label: '下周只改一条习惯', text: '只给我 1 条下周最该改的纪律习惯，要可检查、可执行，不要荐股。' },
  {
    id: 'threshold',
    label: '阈值触及三问',
    text: [
      '我刚收到价格阈值提醒（见近期告警）。请严格按三问回答，不要荐股、不要给买卖点：',
      '问1：继续持有 —— 在什么纪律条件下成立？',
      '问2：减仓/止盈止损落账 —— 什么信号更符合我的规则？',
      '问3：等待计划 —— 是否应先补计划再动作？',
      '最后给 1 条今日可检查行动，并提醒：若调仓请到「执行」页落账。'
    ].join('\n')
  },
  {
    id: 'reeval',
    label: '持仓再评估三问',
    text: [
      '我对某个仍持有的标的需要再评估（计划关闭或外部消息，见近期告警备注）。请严格按三问回答，不要荐股、不要给买卖点：',
      '问1：继续持有需满足哪些纪律条件？',
      '问2：什么情况下应先重建计划而不是立刻调仓？',
      '问3：若调仓，落账前应自检哪 2 条规则？',
      '最后给 1 条今日可检查行动，并提醒：调仓请到「执行」页落账。'
    ].join('\n')
  }
];

async function callOpenAiCompatible(apiUrl, apiKey, model, systemPrompt, userPrompt, history) {
  const prior = Array.isArray(history)
    ? history
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
      .map((m) => ({ role: m.role, content: String(m.content) }))
    : [];
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        ...prior,
        { role: 'user', content: userPrompt }
      ],
      max_tokens: 1200,
      temperature: 0.7
    })
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${response.statusText}${errText ? ': ' + errText.slice(0, 180) : ''}`);
  }
  const data = await response.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Invalid response format');
  return text.trim();
}

async function callDeepSeekAPI(userPrompt, systemPrompt, history) {
  const apiKey = await getAiApiKey('deepseek');
  if (!apiKey) throw new Error('DeepSeek API key not configured');
  return callOpenAiCompatible(
    'https://api.deepseek.com/v1/chat/completions',
    apiKey,
    'deepseek-chat',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt,
    history
  );
}

async function callChatGptAPI(userPrompt, systemPrompt, history) {
  const apiKey = await getAiApiKey('chatgpt');
  if (!apiKey) throw new Error('ChatGPT API key not configured');
  return callOpenAiCompatible(
    'https://api.openai.com/v1/chat/completions',
    apiKey,
    'gpt-4o-mini',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt,
    history
  );
}

async function callGrokAPI(userPrompt, systemPrompt, history) {
  const apiKey = await getAiApiKey('grok');
  if (!apiKey) throw new Error('Grok API key not configured');
  return callOpenAiCompatible(
    'https://api.x.ai/v1/chat/completions',
    apiKey,
    'grok-3-mini',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt,
    history
  );
}

async function callClaudeAPI(userPrompt, systemPrompt, history) {
  const apiKey = await getAiApiKey('claude');
  if (!apiKey) throw new Error('Claude API key not configured');

  const prior = Array.isArray(history)
    ? history
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content) }))
    : [];

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1200,
      system: systemPrompt || AI_SYSTEM_PROMPT,
      messages: [...prior, { role: 'user', content: userPrompt }]
    })
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${response.statusText}${errText ? ': ' + errText.slice(0, 180) : ''}`);
  }
  const data = await response.json();
  const text = data?.content?.map((c) => c.text || '').join('\n').trim();
  if (!text) throw new Error('Invalid Claude response format');
  return text;
}

async function callGeminiAPI(userPrompt, systemPrompt, history) {
  const apiKey = await getAiApiKey('gemini');
  if (!apiKey) throw new Error('Gemini API key not configured');

  const model = 'gemini-2.0-flash';
  const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const contents = [];
  if (Array.isArray(history)) {
    history.forEach((m) => {
      if (!m || !m.content) return;
      contents.push({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(m.content) }]
      });
    });
  }
  contents.push({ role: 'user', parts: [{ text: String(userPrompt) }] });

  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt || AI_SYSTEM_PROMPT }] },
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 1200
      }
    })
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`HTTP ${response.status} ${response.statusText}${errText ? ': ' + errText.slice(0, 180) : ''}`);
  }
  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Invalid Gemini response format');
  return text.trim();
}

async function callAiProvider(providerId, userPrompt, systemPrompt, history) {
  switch (providerId) {
    case 'deepseek': return callDeepSeekAPI(userPrompt, systemPrompt, history);
    case 'gemini': return callGeminiAPI(userPrompt, systemPrompt, history);
    case 'claude': return callClaudeAPI(userPrompt, systemPrompt, history);
    case 'chatgpt': return callChatGptAPI(userPrompt, systemPrompt, history);
    case 'grok': return callGrokAPI(userPrompt, systemPrompt, history);
    default: throw new Error('Unknown provider: ' + providerId);
  }
}

function escapeAiHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 去掉模型常用 Markdown，得到可复制的纯文本
 * @param {string} text
 * @param {{ keepBold?: boolean }} [opts] keepBold=true 时保留 **加粗** 标记供展示层转换
 */
function toAiPlainText(text, opts) {
  const keepBold = !!(opts && opts.keepBold);
  let t = String(text == null ? '' : text);
  t = t.replace(/\r\n/g, '\n');
  t = t.replace(/^#{1,6}\s*/gm, '');
  t = t.replace(/^\s{0,3}[-*+]\s+/gm, '');
  t = t.replace(/^\s{0,3}[-*+](?=\S)/gm, '');
  t = t.replace(/^\s{0,3}(\d+)[.)、]\s+/gm, '$1. ');
  if (!keepBold) {
    t = t.replace(/\*\*(.+?)\*\*/g, '$1');
    t = t.replace(/__(.+?)__/g, '$1');
  }
  t = t.replace(/(^|[^*])\*(?!\*)(.+?)\*(?!\*)/g, '$1$2');
  t = t.replace(/_(.+?)_/g, '$1');
  t = t.replace(/`([^`]+)`/g, '$1');
  t = t.replace(/^\s*>\s?/gm, '');
  t = t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  if (!keepBold) {
    t = t.replace(/[*#`]+/g, '');
  } else {
    t = t.replace(/[#`]+/g, '');
  }
  t = t.replace(/[ \t]+\n/g, '\n');
  t = t.replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

function aiLineToHtml(line) {
  const parts = String(line).split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p) => {
    const m = p.match(/^\*\*([^*]+)\*\*$/);
    if (m) return `<strong class="ai-em">${escapeAiHtml(m[1])}</strong>`;
    return escapeAiHtml(p);
  }).join('');
}

/**
 * 展示用：分段 + 标题行 + **重点** 加粗
 */
function formatAiDisplayHtml(text) {
  const plain = toAiPlainText(text, { keepBold: true });
  if (!plain) return '';
  const blocks = plain.split(/\n{2,}/);
  return blocks.map((block) => {
    const lines = String(block).split('\n').filter((l) => l.trim() !== '');
    if (!lines.length) return '';
    const inner = lines.map((line) => {
      const t = line.trim();
      const isHead = /^(问\s*\d|[1-9]\d*[\.、．)]\s|规则\s*\d|今日可检查|可检查行动|行动：|总结|小结|注意|重点)/.test(t);
      const cls = isHead ? 'ai-line ai-line-head' : 'ai-line';
      return `<div class="${cls}">${aiLineToHtml(line)}</div>`;
    }).join('');
    return `<div class="ai-para">${inner}</div>`;
  }).join('');
}

function renderAiCompareResults(results) {
  const stamp = Date.now();
  const cols = results.map((r, idx) => {
    const copyId = `ai-copy-${stamp}-${idx}`;
    if (!r.ok) {
      return `<div class="ai-compare-col">
        <div class="ai-compare-col-head">
          <div class="ai-compare-col-title">${escapeAiHtml(r.label)}</div>
        </div>
        <div class="ai-compare-error">${escapeAiHtml(r.text)}</div>
      </div>`;
    }
    const plain = toAiPlainText(r.text);
    return `<div class="ai-compare-col">
      <div class="ai-compare-col-head">
        <div class="ai-compare-col-title">${escapeAiHtml(r.label)}</div>
        <button type="button" class="ai-copy-btn" data-ai-copy-id="${copyId}">复制</button>
      </div>
      <div class="ai-compare-body ai-plain-body">${formatAiDisplayHtml(r.text)}</div>
      <textarea id="${copyId}" class="ai-copy-source" hidden readonly>${escapeAiHtml(plain)}</textarea>
    </div>`;
  }).join('');
  return `<div class="ai-compare-grid" style="grid-template-columns: repeat(${results.length}, minmax(0, 1fr));">${cols}</div>`;
}


function getSelectedCompareProviders() {
  const boxes = document.querySelectorAll('.ai-compare-check:checked');
  return Array.from(boxes).map((el) => el.value);
}

function updateCompareCheckboxLimit() {
  const checked = document.querySelectorAll('.ai-compare-check:checked');
  const unchecked = document.querySelectorAll('.ai-compare-check:not(:checked)');
  const atLimit = checked.length >= 3;
  unchecked.forEach((el) => {
    el.disabled = atLimit;
  });
  const hint = document.getElementById('ai-compare-hint');
  if (hint) {
    hint.textContent = `已选 ${checked.length}/3（可对比 1–3 个模型）`;
  }
}

async function refreshAllAiStatus() {
  const statusBox = document.getElementById('api-status');
  if (!statusBox) return;
  const entries = await Promise.all(
    Object.keys(AI_PROVIDERS).map(async (id) => {
      const key = await getAiApiKey(id);
      return { id, ok: !!key, label: AI_PROVIDERS[id].label };
    })
  );
  statusBox.innerHTML = entries.map((e) => {
    const color = e.ok ? '#27ae60' : '#e74c3c';
    const text = e.ok ? '已配置' : '未配置';
    return `<div>${e.label}: <span style="color:${color}">${text}</span></div>`;
  }).join('');
}

function buildAiAssistantShellHtml() {
  const options = Object.keys(AI_PROVIDERS).map((id) =>
    `<option value="${id}">${AI_PROVIDERS[id].label}</option>`
  ).join('');

  const compareChecks = Object.keys(AI_PROVIDERS).map((id, idx) =>
    `<label class="ai-compare-label">
      <input type="checkbox" class="ai-compare-check" value="${id}" ${idx === 0 ? 'checked' : ''}>
      ${AI_PROVIDERS[id].label}
    </label>`
  ).join('');

  const quickBtns = AI_QUICK_PROMPTS.map((q) =>
    `<button type="button" class="ai-quick-btn" data-ai-quick="${q.id}">${q.label}</button>`
  ).join('');

  return `
    <div id="ai-assistant-container" class="ai-assistant-container">
      <h3>复盘助手</h3>
      <p class="ai-context-hint">默认不附带账本。仅当从告警「AI 再评估」跳转、点击「绑定账本」、或问题明确提到纪律/账本时，该条消息才结合账本；之后普通追问不再绑定。问涨跌/新闻会另抓公开网讯。</p>

      <div class="ai-quick-row">${quickBtns}</div>
      <p id="ai-usage-hint" class="ai-usage-hint"></p>
      <div class="ai-bind-row">
        <span id="ai-context-bind-hint" class="ai-usage-hint">账本：默认不绑定</span>
        <button type="button" id="ai-rebind-context" class="ai-quick-btn">绑定账本</button>
      </div>

      <details id="ai-config-fold" class="ai-config-fold">
        <summary>API 与模型设置</summary>
        <div id="api-key-section" class="ai-api-section">
          <div class="ai-api-row">
            <label for="api-type-select">配置 API Key</label>
            <select id="api-type-select">${options}</select>
          </div>
          <div class="ai-api-row">
            <input type="password" id="api-key-input" placeholder="粘贴 API Key…" style="flex:1; min-width:200px;">
            <button type="button" id="save-api-key">保存</button>
            <button type="button" id="test-api-key">测试</button>
          </div>
          <div id="api-status" class="ai-api-status"></div>
        </div>
        <div class="ai-compare-section">
          <div class="ai-compare-title" id="ai-compare-title">选用模型</div>
          <div class="ai-compare-checks">${compareChecks}</div>
          <div id="ai-compare-hint" class="ai-compare-hint">已选 1/3</div>
          <p id="ai-multi-lock-hint" class="ai-context-hint" hidden>Free 仅 1 个模型；升级 Pro 可多模型对比。</p>
        </div>
      </details>

      <div id="chat-messages" class="ai-chat-messages"></div>
      <div class="ai-chat-input-row">
        <input type="text" id="chat-input" placeholder="例如：我本周强制突破太多，该怎么改？">
        <button type="button" id="send-chat">发送</button>
      </div>
    </div>
  `;
}


async function runAiCompare(userQuestion, options) {
  const providers = getSelectedCompareProviders();
  if (providers.length < 1 || providers.length > 3) {
    throw new Error('请勾选 1–3 个模型进行对比');
  }

  const opts = options || {};
  // 账本跳转 / 手动「绑定账本」：清空 API 历史，本轮只用最新 DATA
  if (opts.bindLedger || opts.forceContext || _aiPendingBindLedger) {
    _aiChatHistories = {};
  }

  const built = await buildAiUserPrompt(userQuestion, opts);
  const basePrompt = typeof built === 'string' ? built : built.prompt;
  const baseIncluded = typeof built === 'string' ? true : !!built.includedContext;
  let anyContextSent = false;

  const results = await Promise.all(
    providers.map(async (id) => {
      try {
        const history = getAiChatHistoryForTurn(id, baseIncluded);
        const text = await callAiProvider(id, basePrompt, AI_SYSTEM_PROMPT, history);
        appendAiChatHistory(id, basePrompt, text);
        if (baseIncluded) anyContextSent = true;
        return { id, label: AI_PROVIDERS[id].label, ok: true, text };
      } catch (err) {
        return {
          id,
          label: AI_PROVIDERS[id].label,
          ok: false,
          text: err.message || String(err)
        };
      }
    })
  );

  const anyOk = results.some((r) => r.ok);
  if (anyOk && anyContextSent) {
    markAiLedgerContextBound();
  } else if (anyOk && _aiPendingBindLedger && !baseIncluded) {
    // 未真正附带则保留 pending
    if (typeof updateAiContextBindHint === 'function') updateAiContextBindHint();
  } else if (typeof updateAiContextBindHint === 'function') {
    updateAiContextBindHint();
  }

  return results;
}

function updateAiContextBindHint() {
  const el = document.getElementById('ai-context-bind-hint');
  if (!el) return;
  if (_aiPendingBindLedger) {
    el.textContent = '账本：下一条将附带完整摘要';
    return;
  }
  el.textContent = '账本：默认不绑定。从告警/持仓点「AI 再评估」，或点「绑定账本」/明确提账本时才附带。';
}

function initAiAssistant() {
  if (document.getElementById('ai-assistant-container')) return;

  const wrap = document.createElement('div');
  wrap.innerHTML = buildAiAssistantShellHtml();
  const mount = document.getElementById('discipline-ai-mount') || document.body;
  mount.appendChild(wrap.firstElementChild);

  const apiTypeSelect = document.getElementById('api-type-select');
  const apiKeyInput = document.getElementById('api-key-input');
  const messagesContainer = document.getElementById('chat-messages');
  const configFold = document.getElementById('ai-config-fold');

  updateAiContextBindHint();
  document.getElementById('ai-rebind-context')?.addEventListener('click', () => {
    _aiPendingBindLedger = true;
    updateAiContextBindHint();
  });

  messagesContainer.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ai-copy-btn');
    if (!btn) return;
    const id = btn.getAttribute('data-ai-copy-id');
    const source = id ? document.getElementById(id) : null;
    const text = source ? source.value : '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const old = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(() => { btn.textContent = old; }, 1500);
    } catch (err) {
      console.warn(err);
      prompt('复制以下内容：', text);
    }
  });

  function syncKeyPlaceholder() {
    const id = apiTypeSelect.value;
    apiKeyInput.placeholder = `粘贴 ${AI_PROVIDERS[id].label} API Key（${AI_PROVIDERS[id].placeholder}）`;
  }

  async function loadSelectedKey() {
    const id = apiTypeSelect.value;
    syncKeyPlaceholder();
    apiKeyInput.value = (await getAiApiKey(id)) || '';
  }

  async function maybeOpenConfigIfNoKeys() {
    const keys = await Promise.all(Object.keys(AI_PROVIDERS).map((id) => getAiApiKey(id)));
    const hasAny = keys.some(Boolean);
    if (configFold) configFold.open = !hasAny;
  }

  apiTypeSelect.addEventListener('change', loadSelectedKey);

  document.querySelectorAll('.ai-compare-check').forEach((el) => {
    el.addEventListener('change', async () => {
      const checked = document.querySelectorAll('.ai-compare-check:checked');
      if (checked.length === 0) {
        el.checked = true;
        alert('至少选择 1 个模型');
      }
      if (typeof canUseAiMultiModel === 'function') {
        const multi = await canUseAiMultiModel(
          document.querySelectorAll('.ai-compare-check:checked').length
        );
        if (!multi.ok) {
          el.checked = false;
          const still = document.querySelectorAll('.ai-compare-check:checked');
          if (still.length === 0) {
            const first = document.querySelector('.ai-compare-check');
            if (first) first.checked = true;
          }
          alert(multi.message);
        }
      }
      updateCompareCheckboxLimit();
    });
  });
  updateCompareCheckboxLimit();

  document.getElementById('save-api-key').addEventListener('click', async () => {
    const id = apiTypeSelect.value;
    const key = apiKeyInput.value.trim();
    if (!key) {
      alert(`请输入 ${AI_PROVIDERS[id].label} API Key`);
      return;
    }
    await setAiApiKey(id, key);
    await refreshAllAiStatus();
    alert(`${AI_PROVIDERS[id].label} API Key 已保存`);
  });

  document.getElementById('test-api-key').addEventListener('click', async () => {
    const id = apiTypeSelect.value;
    const key = apiKeyInput.value.trim();
    if (key) await setAiApiKey(id, key);
    let reserved = false;
    if (typeof consumeAiUsage === 'function') {
      const gate = await consumeAiUsage(1);
      if (!gate.ok) {
        alert(gate.message || (await getAiUsageStatus()).message);
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal({ reason: 'aiQuota' });
        return;
      }
      reserved = !gate.isPro;
    }
    try {
      const built = await buildAiUserPrompt('用三句话确认已读到我的近 7 日复盘摘要，并给一句纪律总评。', {
        forceContext: true
      });
      const prompt = typeof built === 'string' ? built : built.prompt;
      // 测试 Key 不写入会话历史、不标记「已绑定」，避免冲掉正式对话的账本绑定状态
      const text = await callAiProvider(id, prompt, AI_SYSTEM_PROMPT, []);
      await refreshAllAiStatus();
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      refreshAiUsageHint();
      alert(`${AI_PROVIDERS[id].label} 测试成功\n\n${text.slice(0, 280)}`);
    } catch (err) {
      if (reserved && typeof refundAiUsage === 'function') await refundAiUsage(1);
      alert(`${AI_PROVIDERS[id].label} 测试失败\n${err.message}`);
      if (configFold) configFold.open = true;
      refreshAiUsageHint();
    }
  });

  async function sendMessage(presetText, sendOpts) {
    const input = document.getElementById('chat-input');
    const userMessage = (presetText != null ? presetText : input.value).trim();
    if (!userMessage) return;
    const opts = sendOpts && typeof sendOpts === 'object' ? sendOpts : {};

    const providers = getSelectedCompareProviders();
    if (providers.length < 1 || providers.length > 3) {
      alert('请勾选 1–3 个模型');
      if (configFold) configFold.open = true;
      return;
    }

    if (typeof canUseAiMultiModel === 'function') {
      const multi = await canUseAiMultiModel(providers.length);
      if (!multi.ok) {
        alert(multi.message);
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal({ reason: 'aiMulti' });
        return;
      }
    }

    const missing = [];
    for (const id of providers) {
      if (!(await getAiApiKey(id))) missing.push(AI_PROVIDERS[id].label);
    }
    if (missing.length) {
      alert(`请先配置：${missing.join('、')} 的 API Key`);
      if (configFold) configFold.open = true;
      return;
    }

    let reserved = false;
    if (typeof consumeAiUsage === 'function') {
      const gate = await consumeAiUsage(1);
      if (!gate.ok) {
        alert(gate.message || '本月复盘助手额度已用完');
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal({ reason: 'aiQuota' });
        return;
      }
      reserved = !gate.isPro;
    }

    const needsMarket = typeof aiNeedsMarketLookup === 'function' && aiNeedsMarketLookup(userMessage);
    const willBind = shouldBindAiLedger(userMessage, opts);
    const tags = [];
    if (willBind) tags.push('<span class="ai-bind-tag">含账本</span>');
    else tags.push('<span class="ai-bind-tag light">未绑账本</span>');
    if (needsMarket) tags.push('<span class="ai-bind-tag">含网讯</span>');
    messagesContainer.innerHTML += `
      <div class="ai-user-bubble">${tags.join('')}<strong>我：</strong> ${escapeAiHtml(userMessage)}</div>
    `;
    if (presetText == null) input.value = '';

    const loadingId = 'ai-loading-' + Date.now();
    const loadingExtra = needsMarket ? '（先抓取公开行情/新闻）' : '';
    messagesContainer.innerHTML += `
      <div id="${loadingId}" class="ai-loading">正在用 ${providers.map((p) => AI_PROVIDERS[p].label).join(' / ')} 分析${loadingExtra}…</div>
    `;
    messagesContainer.scrollTop = messagesContainer.scrollHeight;

    try {
      const results = await runAiCompare(userMessage, opts);
      const anyOk = (results || []).some((r) => r.ok);
      if (!anyOk && reserved && typeof refundAiUsage === 'function') {
        await refundAiUsage(1);
      }
      const loadingEl = document.getElementById(loadingId);
      if (loadingEl) loadingEl.remove();
      messagesContainer.innerHTML += renderAiCompareResults(results);
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      refreshAiUsageHint();
    } catch (err) {
      if (reserved && typeof refundAiUsage === 'function') await refundAiUsage(1);
      const loadingEl = document.getElementById(loadingId);
      if (loadingEl) loadingEl.remove();
      messagesContainer.innerHTML += `
        <div class="ai-error-bubble"><strong>错误：</strong> ${escapeAiHtml(err.message)}</div>
      `;
      refreshAiUsageHint();
    }
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  async function refreshAiUsageHint() {
    const el = document.getElementById('ai-usage-hint');
    if (!el || typeof getAiUsageStatus !== 'function') return;
    const usage = await getAiUsageStatus();
    if (usage.isPro) {
      el.textContent = 'Pro：复盘助手不限次，可多模型对比。';
      el.classList.remove('warn');
    } else {
      el.textContent = `Free：本月剩余 ${usage.remaining}/${usage.limit} 次，仅 1 个模型。`;
      if (usage.remaining <= 0) el.classList.add('warn');
      else el.classList.remove('warn');
    }
  }

  async function applyAiLicenseGates(status) {
    const isPro = !!(status && status.isPro);
    const lockHint = document.getElementById('ai-multi-lock-hint');
    const title = document.getElementById('ai-compare-title');
    if (lockHint) lockHint.hidden = isPro;
    if (title) {
      title.textContent = isPro
        ? '选用模型（1–3 个，可对比）'
        : '选用模型（Free 仅 1 个）';
    }
    if (!isPro) {
      const boxes = document.querySelectorAll('.ai-compare-check');
      let kept = false;
      boxes.forEach((el) => {
        if (el.checked && !kept) {
          kept = true;
        } else if (el.checked) {
          el.checked = false;
        }
      });
      updateCompareCheckboxLimit();
    }
    await refreshAiUsageHint();
  }
  window.applyAiLicenseGates = applyAiLicenseGates;

  document.querySelectorAll('.ai-quick-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.id === 'ai-rebind-context') return;
      const q = AI_QUICK_PROMPTS.find((item) => item.id === btn.getAttribute('data-ai-quick'));
      // 快捷纪律问题视为「提出账本」
      if (q) sendMessage(q.text, { bindLedger: true });
    });
  });

  document.getElementById('send-chat').addEventListener('click', () => sendMessage());
  document.getElementById('chat-input').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendMessage();
    }
  });

  window.sendAiAssistantMessage = sendMessage;
  window.buildPriceThresholdAiPrompt = function buildPriceThresholdAiPrompt(symbol, detail) {
    const sym = String(symbol || '').trim().toUpperCase() || '该标的';
    return [
      `我刚收到价格监控阈值告警，标的 ${sym}。`,
      detail ? `详情：${detail}` : '',
      '请严格按下面三问回答（只谈纪律与行为，不要荐股、不要给具体买卖点/目标价）：',
      '问1：继续持有 —— 在什么纪律条件下成立？',
      '问2：减仓/止盈止损落账 —— 什么信号说明更符合我的规则？',
      '问3：等待计划 —— 是否应先回「计划/执行」补计划再动作？',
      '最后给 1 条今日可检查的行动，并明确提醒：若决定调仓，请到「执行」页落账，而不是口头决定。'
    ].filter(Boolean).join('\n');
  };

  loadSelectedKey();
  refreshAllAiStatus();
  maybeOpenConfigIfNoKeys();
  if (typeof getLicenseStatus === 'function') {
    getLicenseStatus().then((s) => applyAiLicenseGates(s));
  } else {
    refreshAiUsageHint();
  }
}

if (typeof window !== 'undefined') {
  window.initAiAssistant = initAiAssistant;
}
