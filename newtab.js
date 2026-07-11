// 美股纪律执行器 — 新标签页：价格监控（纪律模块见 discipline.js）

const STOCK_SYMBOL_RE = /^[A-Z0-9.^]{1,12}$/;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeStockSymbol(raw) {
  return String(raw || '').trim().toUpperCase();
}

function isValidStockSymbol(symbol) {
  return STOCK_SYMBOL_RE.test(symbol);
}

function safeCostPrice(cost) {
  const n = Number(cost);
  return n > 0 ? n : null;
}

function calcPnlPct(currentPrice, costPrice) {
  const cost = safeCostPrice(costPrice);
  if (!cost || !(currentPrice > 0)) return null;
  return ((currentPrice - cost) / cost) * 100;
}

function isMarketOpen() {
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
  const open = isMarketOpen();
  const statusColor = open ? '#27ae60' : '#e74c3c';
  const statusText = open ? '美东盘中 · 价格刷新中' : '美东休市 · 价格低频刷新';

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

function parseYahooPrice(data) {
  try {
    const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
    const price = meta && meta.regularMarketPrice;
    if (price && !isNaN(price) && price > 0) return Number(price);
  } catch (e) { /* ignore */ }
  return null;
}

/**
 * Free：与 background 一致，只保留前 N 只。
 * prune=true 时把超限项写回 storage，避免 Pro 过期后仍轮询全部。
 */
async function getEffectiveMonitoredStocks(options) {
  const prune = !!(options && options.prune);
  const data = await new Promise((resolve) => {
    chrome.storage.sync.get('monitoredStocks', resolve);
  });
  let full = Array.isArray(data.monitoredStocks) ? data.monitoredStocks.slice() : [];
  full = full.filter((s) => isValidStockSymbol(normalizeStockSymbol(s.symbol)));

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

  if (isPro || full.length <= limit) {
    return { list: full, truncated: false, isPro, limit };
  }

  const capped = full.slice(0, limit);
  if (prune) {
    await new Promise((resolve) => {
      chrome.storage.sync.set({ monitoredStocks: capped }, resolve);
    });
  }
  return { list: capped, truncated: true, isPro, limit };
}

/** 获取现价；失败返回 null（不再使用 mock） */
async function fetchStockPrice(symbol) {
  const sym = normalizeStockSymbol(symbol);
  if (!isValidStockSymbol(sym)) return null;

  const urls = [
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}`,
    `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}`
  ];

  for (const url of urls) {
    try {
      const response = await fetch(url, { credentials: 'omit' });
      if (!response.ok) continue;
      const data = await response.json();
      const price = parseYahooPrice(data);
      if (price) return price;
    } catch (e) {
      // try next
    }
  }
  return null;
}

async function updateRealTimeStockPrices() {
  const { list: monitoredStocks } = await getEffectiveMonitoredStocks({ prune: true });
  if (!monitoredStocks.length) return;

  for (const stock of monitoredStocks) {
    const sym = normalizeStockSymbol(stock.symbol);
    if (!isValidStockSymbol(sym)) continue;
    try {
      const currentPrice = await fetchStockPrice(sym);
      const priceElement = document.getElementById(`current-price-${sym}`);
      const profitLossElement = document.getElementById(`profit-loss-${sym}`);
      const stockItem = document.getElementById(`stock-${sym}`);

      if (!(currentPrice > 0)) {
        if (priceElement) {
          priceElement.innerHTML = '<span style="color: #e74c3c;">行情暂不可用</span>';
        }
        continue;
      }

      const pnl = calcPnlPct(currentPrice, stock.costPrice);
      const profitLossColor = pnl == null ? '#7f8c8d' : pnl >= 0 ? '#27ae60' : '#e74c3c';
      const profitLossSymbol = pnl == null ? '' : pnl >= 0 ? '↗' : '↘';
      const profitLossText =
        pnl == null ? 'N/A' : pnl >= 0 ? `+${pnl.toFixed(2)}%` : `${pnl.toFixed(2)}%`;

      if (priceElement) {
        priceElement.innerHTML = `
            Current: $${currentPrice.toFixed(2)}
            <span style="color: ${profitLossColor}; font-size: 0.9em;">
              ${profitLossSymbol} ${profitLossText}
            </span>
            <small style="display: block; color: #7f8c8d; font-size: 0.8em;">
              Last updated: ${new Date().toLocaleTimeString()}
            </small>
          `;
      }

      if (profitLossElement) {
        if (pnl == null) {
          profitLossElement.textContent = 'P&L: 成本价无效';
          profitLossElement.style.color = '#7f8c8d';
        } else {
          const cost = safeCostPrice(stock.costPrice);
          const amount = currentPrice - cost;
          const amountText = amount >= 0 ? `+$${amount.toFixed(2)}` : `-$${Math.abs(amount).toFixed(2)}`;
          profitLossElement.textContent = `P&L: ${amountText} (${profitLossText})`;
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
    } catch (error) {
      console.error(`Failed to update price for ${sym}:`, error);
      const priceElement = document.getElementById(`current-price-${sym}`);
      if (priceElement) {
        priceElement.innerHTML = '<span style="color: #e74c3c;">Error loading price</span>';
      }
    }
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
    const data = await new Promise((resolve) => {
      chrome.storage.sync.get('monitoredStocks', resolve);
    });
    const monitoredStocks = data.monitoredStocks || [];
    const existing = monitoredStocks.find((s) => normalizeStockSymbol(s.symbol) === symbol);

    if (existing) {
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

    const gate = await assertMonitorQuota(monitoredStocks.length);
    if (!gate.ok) {
      return { added: false, reason: 'quota', message: gate.message };
    }

    const costPrice = costFromTrade != null && costFromTrade > 0 ? costFromTrade : null;
    monitoredStocks.push({
      symbol,
      costPrice: costPrice != null ? costPrice : 0,
      upperThreshold: 5,
      lowerThreshold: 5,
      currentPrice: costPrice != null ? costPrice : 0,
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
}

async function addStockMonitor() {
  const symbol = normalizeStockSymbol(document.getElementById('stock-symbol').value);
  const costPrice = parseFloat(document.getElementById('cost-price').value);
  const upperThreshold = parseFloat(document.getElementById('upper-threshold').value);
  const lowerThreshold = parseFloat(document.getElementById('lower-threshold').value);

  if (!isValidStockSymbol(symbol)) {
    alert('请输入有效股票代码（1–12 位字母/数字，可含 . ^）');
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

  chrome.storage.sync.get('monitoredStocks', async (data) => {
    try {
      const monitoredStocks = data.monitoredStocks || [];

      const existingStock = monitoredStocks.find(
        (stock) => normalizeStockSymbol(stock.symbol) === symbol
      );
      if (existingStock) {
        alert(`${symbol} 已在监控列表中`);
        return;
      }

      let gate = null;
      if (typeof canAddMonitoredStock === 'function') {
        gate = await canAddMonitoredStock(monitoredStocks.length);
      } else {
        const limit = typeof LICENSE_FREE_MONITOR_LIMIT === 'number' ? LICENSE_FREE_MONITOR_LIMIT : 3;
        gate =
          monitoredStocks.length >= limit
            ? { ok: false, message: `Free 版最多监控 ${limit} 只股票。升级 Pro 可解除上限。` }
            : { ok: true };
      }
      if (!gate.ok) {
        alert(gate.message);
        if (typeof openLicenseUpgradeModal === 'function') openLicenseUpgradeModal();
        return;
      }

      const currentPrice = await fetchStockPrice(symbol);

      if (currentPrice && currentPrice > 0) {
        monitoredStocks.push({
          symbol,
          costPrice,
          upperThreshold,
          lowerThreshold,
          currentPrice,
          addedDate: new Date().toISOString()
        });

        chrome.storage.sync.set({ monitoredStocks }, () => {
          updateMonitoredStocksList();
          if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
          const profitLoss = ((currentPrice - costPrice) / costPrice) * 100;
          const profitLossText =
            profitLoss >= 0 ? `+${profitLoss.toFixed(2)}%` : `${profitLoss.toFixed(2)}%`;
          alert(
            `已添加 ${symbol}\n成本 $${costPrice.toFixed(2)} · 现价 $${currentPrice.toFixed(2)} · ${profitLossText}`
          );

          document.getElementById('stock-symbol').value = '';
          document.getElementById('cost-price').value = '';
          document.getElementById('upper-threshold').value = '5';
          document.getElementById('lower-threshold').value = '5';
        });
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
  });
}

function updateMonitoredStocksList() {
  (async () => {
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

      const costText = safeCostPrice(stock.costPrice)
        ? `$${Number(stock.costPrice).toFixed(2)}`
        : 'N/A';
      const upper = Number(stock.upperThreshold);
      const lower = Number(stock.lowerThreshold);
      const added = stock.addedDate ? new Date(stock.addedDate).toLocaleDateString() : 'Unknown';

      const stockInfo = document.createElement('div');
      stockInfo.innerHTML = `
        <strong>${escapeHtml(sym)}</strong> - Cost Price: ${escapeHtml(costText)}<br>
        <span id="current-price-${escapeHtml(sym)}" style="font-weight: bold; color: #2c3e50;">Loading...</span><br>
        <span id="profit-loss-${escapeHtml(sym)}" style="font-weight: bold;">P&L: Calculating...</span><br>
        Upper: ${escapeHtml(String(upper))}% | Lower: ${escapeHtml(String(lower))}%<br>
        <small>Added: ${escapeHtml(added)}</small>
      `;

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
      li.appendChild(removeButton);
      ul.appendChild(li);
    });

    setTimeout(() => {
      updateRealTimeStockPrices();
    }, 100);
    if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
  })().catch((err) => console.error('updateMonitoredStocksList failed', err));
}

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

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (sender && sender.id && sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false });
    return false;
  }
  if (request && request.type === 'updateRealTimePrices') {
    updateRealTimeStockPrices();
    sendResponse({ ok: true });
  } else if (request && request.type === 'updateMarketStatus') {
    updateMarketStatus();
    sendResponse({ ok: true });
  }
  return false;
});

document.addEventListener('DOMContentLoaded', () => {
  if (typeof initLicenseUi === 'function') initLicenseUi();
  updateMonitoredStocksList();
  updateMarketStatus();

  setTimeout(() => {
    updateRealTimeStockPrices();
    try {
      chrome.runtime.sendMessage({ type: 'refreshPricesNow' });
    } catch (e) { /* sw may be asleep */ }
  }, 1000);

  const addBtn = document.getElementById('add-stock');
  if (addBtn) addBtn.addEventListener('click', addStockMonitor);

  const refreshBtn = document.getElementById('refresh-prices');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      updateRealTimeStockPrices();
      try {
        chrome.runtime.sendMessage({ type: 'refreshPricesNow' });
      } catch (e) { /* ignore */ }
    });
  }
});

setInterval(() => {
  updateRealTimeStockPrices();
}, 30000);

setInterval(() => {
  updateMarketStatus();
}, 60000);
