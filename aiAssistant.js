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

const AI_SYSTEM_PROMPT = `你是专业的美股投资与交易纪律顾问。请基于用户问题，并结合下方提供的「模拟持仓」与「交易纪律」数据进行分析。
要求：
1. 结合持仓集中度、仓位、近期操作动机与情绪、纪律告警给出具体建议
2. 指出可能的情绪化交易、过度交易、PDT/Wash Sale 等风险（如数据中有）
3. 回答简洁、可执行，使用中文，适当分点
4. 这不是投资建议，请提醒用户自行决策并注意风险`;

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
  const data = await aiStorageGet([p.storageKey], 'sync');
  return data[p.storageKey] || null;
}

async function setAiApiKey(providerId, apiKey) {
  const p = AI_PROVIDERS[providerId];
  if (!p) return false;
  await aiStorageSet({ [p.storageKey]: apiKey }, 'sync');
  return true;
}

/**
 * 汇总持仓 + 纪律交易/告警，注入到 prompt
 */
async function buildAiPortfolioDisciplineContext() {
  const local = await aiStorageGet([
    'disciplinePositions',
    'disciplineTrades',
    'disciplineAlerts',
    'disciplineRules'
  ], 'local');
  const sync = await aiStorageGet(['monitoredStocks'], 'sync');

  const positions = local.disciplinePositions || {};
  const trades = (local.disciplineTrades || []).slice().sort((a, b) => b.timestamp - a.timestamp).slice(0, 15);
  const alerts = (local.disciplineAlerts || [])
    .filter((a) => a.level === 'critical' || a.level === 'warning')
    .slice(0, 10);
  const monitored = sync.monitoredStocks || [];
  const rules = local.disciplineRules || {};

  const posLines = Object.keys(positions).length
    ? Object.keys(positions).map((sym) => {
      const p = positions[sym];
      const cost = p.avgCost != null ? `，成本约 $${Number(p.avgCost).toFixed(2)}` : '';
      return `- ${sym}: 仓位 ${Number(p.positionPct).toFixed(1)}%${cost}`;
    }).join('\n')
    : '- （暂无纪律模块模拟持仓）';

  const tradeLines = trades.length
    ? trades.map((t) => {
      const when = new Date(t.timestamp).toLocaleString();
      const price = t.price != null ? ` @$${t.price}` : '';
      return `- ${when} ${t.symbol} ${t.direction} ${t.positionPct}%${price} 动机=${t.motive} 情绪=${t.emotion} 时段=${t.marketSession}`;
    }).join('\n')
    : '- （暂无交易记录）';

  const alertLines = alerts.length
    ? alerts.map((a) => {
      const when = new Date(a.timestamp).toLocaleString();
      return `- [${a.level}] ${when} ${a.title}: ${a.message}`;
    }).join('\n')
    : '- （近期无 critical/warning 纪律告警）';

  const monitorLines = monitored.length
    ? monitored.map((s) => {
      const cost = s.costPrice != null ? `成本 $${s.costPrice}` : '无成本';
      return `- ${s.symbol}（监控） ${cost} 上阈 ${s.upperThreshold}% / 下阈 ${s.lowerThreshold}%`;
    }).join('\n')
    : '- （暂无价格监控标的）';

  const ruleHint = [
    `单标的上限 ${rules.singlePositionCapPct ?? 20}%`,
    `行业上限 ${rules.sectorCapPct ?? 30}%`,
    `单日笔数上限 ${rules.maxDailyTrades ?? 5}`,
    `保证金账户 ${rules.isMarginAccount ? '是' : '否'}`,
    `账户净值 $${rules.pdtAccountEquity ?? 25000}`
  ].join('；');

  return [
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
  ].join('\n');
}

async function buildAiUserPrompt(userQuestion) {
  const context = await buildAiPortfolioDisciplineContext();
  return `以下是我的持仓与交易纪律数据（请据此分析）：\n\n${context}\n\n---\n用户问题：${userQuestion}`;
}

async function callOpenAiCompatible(apiUrl, apiKey, model, systemPrompt, userPrompt) {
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

async function callDeepSeekAPI(userPrompt, systemPrompt) {
  const apiKey = await getAiApiKey('deepseek');
  if (!apiKey) throw new Error('DeepSeek API key not configured');
  return callOpenAiCompatible(
    'https://api.deepseek.com/v1/chat/completions',
    apiKey,
    'deepseek-chat',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt
  );
}

async function callChatGptAPI(userPrompt, systemPrompt) {
  const apiKey = await getAiApiKey('chatgpt');
  if (!apiKey) throw new Error('ChatGPT API key not configured');
  return callOpenAiCompatible(
    'https://api.openai.com/v1/chat/completions',
    apiKey,
    'gpt-4o-mini',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt
  );
}

async function callGrokAPI(userPrompt, systemPrompt) {
  const apiKey = await getAiApiKey('grok');
  if (!apiKey) throw new Error('Grok API key not configured');
  return callOpenAiCompatible(
    'https://api.x.ai/v1/chat/completions',
    apiKey,
    'grok-3-mini',
    systemPrompt || AI_SYSTEM_PROMPT,
    userPrompt
  );
}

async function callClaudeAPI(userPrompt, systemPrompt) {
  const apiKey = await getAiApiKey('claude');
  if (!apiKey) throw new Error('Claude API key not configured');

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
      messages: [{ role: 'user', content: userPrompt }]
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

async function callGeminiAPI(userPrompt, systemPrompt) {
  const apiKey = await getAiApiKey('gemini');
  if (!apiKey) throw new Error('Gemini API key not configured');

  const model = 'gemini-2.0-flash';
  const API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const fullPrompt = `${systemPrompt || AI_SYSTEM_PROMPT}\n\n${userPrompt}`;

  const response = await fetch(`${API_URL}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: fullPrompt }] }],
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

async function callAiProvider(providerId, userPrompt, systemPrompt) {
  switch (providerId) {
    case 'deepseek': return callDeepSeekAPI(userPrompt, systemPrompt);
    case 'gemini': return callGeminiAPI(userPrompt, systemPrompt);
    case 'claude': return callClaudeAPI(userPrompt, systemPrompt);
    case 'chatgpt': return callChatGptAPI(userPrompt, systemPrompt);
    case 'grok': return callGrokAPI(userPrompt, systemPrompt);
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

function formatAiSimpleMarkdown(text) {
  let html = escapeAiHtml(text);
  html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\n/g, '<br>');
  return html;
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
    const text = e.ok ? 'Configured ✅' : 'Not configured';
    return `<div>${e.label}: <span style="color:${color}">${text}</span></div>`;
  }).join('');
}

function buildAiAssistantShellHtml() {
  const options = Object.keys(AI_PROVIDERS).map((id) =>
    `<option value="${id}">${AI_PROVIDERS[id].label}</option>`
  ).join('');

  const compareChecks = Object.keys(AI_PROVIDERS).map((id, idx) =>
    `<label class="ai-compare-label">
      <input type="checkbox" class="ai-compare-check" value="${id}" ${idx < 2 ? 'checked' : ''}>
      ${AI_PROVIDERS[id].label}
    </label>`
  ).join('');

  return `
    <div id="ai-assistant-container" class="ai-assistant-container">
      <h2>Finance Assistant</h2>
      <div id="api-key-section" class="ai-api-section">
        <div class="ai-api-row">
          <label for="api-type-select">配置 API Key：</label>
          <select id="api-type-select">${options}</select>
        </div>
        <div class="ai-api-row">
          <input type="password" id="api-key-input" placeholder="Enter API key..." style="flex:1; min-width:200px;">
          <button type="button" id="save-api-key">Save</button>
          <button type="button" id="test-api-key">Test</button>
        </div>
        <div id="api-status" class="ai-api-status"></div>
      </div>

      <div class="ai-compare-section">
        <div class="ai-compare-title">对比模型（勾选 1–3 个）</div>
        <div class="ai-compare-checks">${compareChecks}</div>
        <div id="ai-compare-hint" class="ai-compare-hint">已选 2/3（可对比 1–3 个模型）</div>
        <p class="ai-context-hint">发送时会自动附带：纪律模拟持仓、最近交易、纪律告警、价格监控列表。</p>
      </div>

      <div id="chat-messages" class="ai-chat-messages"></div>
      <div class="ai-chat-input-row">
        <input type="text" id="chat-input" placeholder="结合持仓与纪律，问一个问题…">
        <button type="button" id="send-chat">Send</button>
      </div>
    </div>
  `;
}

async function runAiCompare(userQuestion) {
  const providers = getSelectedCompareProviders();
  if (providers.length < 1 || providers.length > 3) {
    throw new Error('请勾选 1–3 个模型进行对比');
  }

  const userPrompt = await buildAiUserPrompt(userQuestion);
  const results = await Promise.all(
    providers.map(async (id) => {
      try {
        const text = await callAiProvider(id, userPrompt, AI_SYSTEM_PROMPT);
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
  return results;
}

function renderAiCompareResults(results) {
  const cols = results.map((r) => {
    const body = r.ok
      ? `<div class="ai-compare-body">${formatAiSimpleMarkdown(r.text)}</div>`
      : `<div class="ai-compare-error">❌ ${escapeAiHtml(r.text)}</div>`;
    return `<div class="ai-compare-col">
      <div class="ai-compare-col-title">${escapeAiHtml(r.label)}</div>
      ${body}
    </div>`;
  }).join('');
  return `<div class="ai-compare-grid" style="grid-template-columns: repeat(${results.length}, minmax(0, 1fr));">${cols}</div>`;
}

function initAiAssistant() {
  if (document.getElementById('ai-assistant-container')) return;

  const wrap = document.createElement('div');
  wrap.innerHTML = buildAiAssistantShellHtml();
  document.body.appendChild(wrap.firstElementChild);

  const apiTypeSelect = document.getElementById('api-type-select');
  const apiKeyInput = document.getElementById('api-key-input');
  const messagesContainer = document.getElementById('chat-messages');

  function syncKeyPlaceholder() {
    const id = apiTypeSelect.value;
    apiKeyInput.placeholder = `Enter ${AI_PROVIDERS[id].label} API key (${AI_PROVIDERS[id].placeholder})`;
  }

  async function loadSelectedKey() {
    const id = apiTypeSelect.value;
    syncKeyPlaceholder();
    apiKeyInput.value = (await getAiApiKey(id)) || '';
  }

  apiTypeSelect.addEventListener('change', loadSelectedKey);

  document.querySelectorAll('.ai-compare-check').forEach((el) => {
    el.addEventListener('change', () => {
      const checked = document.querySelectorAll('.ai-compare-check:checked');
      if (checked.length === 0) {
        el.checked = true;
        alert('至少选择 1 个模型');
      }
      updateCompareCheckboxLimit();
    });
  });
  updateCompareCheckboxLimit();

  document.getElementById('save-api-key').addEventListener('click', async () => {
    const id = apiTypeSelect.value;
    const key = apiKeyInput.value.trim();
    if (!key) {
      alert(`请输入 ${AI_PROVIDERS[id].label} API key`);
      return;
    }
    await setAiApiKey(id, key);
    await refreshAllAiStatus();
    alert(`${AI_PROVIDERS[id].label} API key 已保存`);
  });

  document.getElementById('test-api-key').addEventListener('click', async () => {
    const id = apiTypeSelect.value;
    const key = apiKeyInput.value.trim();
    if (key) await setAiApiKey(id, key);
    try {
      const prompt = await buildAiUserPrompt('用一句话确认你已收到我的持仓与纪律上下文，并做极简健康点评。');
      const text = await callAiProvider(id, prompt, AI_SYSTEM_PROMPT);
      await refreshAllAiStatus();
      alert(`${AI_PROVIDERS[id].label} 测试成功 ✅\n\n${text.slice(0, 280)}`);
    } catch (err) {
      alert(`${AI_PROVIDERS[id].label} 测试失败 ❌\n${err.message}`);
    }
  });

  async function sendMessage() {
    const input = document.getElementById('chat-input');
    const userMessage = input.value.trim();
    if (!userMessage) return;

    const providers = getSelectedCompareProviders();
    if (providers.length < 1 || providers.length > 3) {
      alert('请勾选 1–3 个模型');
      return;
    }

    messagesContainer.innerHTML += `
      <div class="ai-user-bubble"><strong>You:</strong> ${escapeAiHtml(userMessage)}</div>
    `;
    input.value = '';

    const loadingId = 'ai-loading-' + Date.now();
    messagesContainer.innerHTML += `
      <div id="${loadingId}" class="ai-loading">⌛ 正在用 ${providers.map((p) => AI_PROVIDERS[p].label).join(' / ')} 分析（已附带持仓与纪律）…</div>
    `;
    messagesContainer.scrollTop = messagesContainer.scrollHeight;

    try {
      const results = await runAiCompare(userMessage);
      const loadingEl = document.getElementById(loadingId);
      if (loadingEl) loadingEl.remove();
      messagesContainer.innerHTML += renderAiCompareResults(results);
    } catch (err) {
      const loadingEl = document.getElementById(loadingId);
      if (loadingEl) loadingEl.remove();
      messagesContainer.innerHTML += `
        <div class="ai-error-bubble"><strong>Error:</strong> ${escapeAiHtml(err.message)}</div>
      `;
    }
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  document.getElementById('send-chat').addEventListener('click', sendMessage);
  document.getElementById('chat-input').addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendMessage();
    }
  });

  loadSelectedKey();
  refreshAllAiStatus();
}

// 兼容旧代码可能直接调用的函数名
async function getStoredApiKey(type) {
  return getAiApiKey(type === 'gemini' ? 'gemini' : (type || 'deepseek'));
}

async function setStoredApiKey(apiKey, type) {
  return setAiApiKey(type || 'deepseek', apiKey);
}

if (typeof window !== 'undefined') {
  window.AI_PROVIDERS = AI_PROVIDERS;
  window.initAiAssistant = initAiAssistant;
  window.callDeepSeekAPI = callDeepSeekAPI;
  window.callGeminiAPI = callGeminiAPI;
  window.callClaudeAPI = callClaudeAPI;
  window.callChatGptAPI = callChatGptAPI;
  window.callGrokAPI = callGrokAPI;
  window.buildAiUserPrompt = buildAiUserPrompt;
  window.getStoredApiKey = getStoredApiKey;
  window.setStoredApiKey = setStoredApiKey;
}
