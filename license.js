// 许可：Free / Pro（手动发码）。Pro = $7.9/月，Free 监控上限 3 只。

const LICENSE_STORAGE_KEY = 'appLicense';
const LICENSE_USED_CODES_KEY = 'appLicenseUsedCodes';

/** 与 tools/gen-license.js 保持一致；仅用于离线校验激活码 */
const LICENSE_SECRET = 'dx-discipline-executor-v1-manual-2026';

const LICENSE_PRODUCT = 'DX7';
const LICENSE_PRICE_LABEL = '$7.9/月';
const LICENSE_FREE_MONITOR_LIMIT = 3;
const LICENSE_FREE_AI_MONTHLY_LIMIT = 10;
const LICENSE_AI_USAGE_KEY = 'appAiUsage';

/** Free 不可自定义、始终用系统默认的规则字段 */
const LICENSE_PRO_RULE_KEYS = [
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

function getLicenseFeatures(isPro) {
  const pro = !!isPro;
  return {
    customRules: pro,
    reviewDaysOptions: pro ? [7, 30, 90] : [7],
    reviewExport: pro,
    reviewForceHighlight: pro,
    reviewLongRange: pro,
    aiMonthlyLimit: pro ? Infinity : LICENSE_FREE_AI_MONTHLY_LIMIT,
    aiMultiModel: pro,
    monitorLimit: pro ? Infinity : LICENSE_FREE_MONITOR_LIMIT
  };
}

function licenseStorageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function licenseStorageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

async function licenseSha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function normalizeLicenseCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/—/g, '-')
    .replace(/–/g, '-');
}

function parseLicenseCode(raw) {
  const code = normalizeLicenseCode(raw);
  const parts = code.split('-');
  if (parts.length !== 4) return null;
  const [product, ymd, nonce, checksum] = parts;
  if (product !== LICENSE_PRODUCT) return null;
  if (!/^\d{8}$/.test(ymd)) return null;
  if (!/^[A-Z0-9]{4,12}$/.test(nonce)) return null;
  if (!/^[A-F0-9]{4}$/.test(checksum)) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  // 到期日当天 23:59:59.999 本地
  const expiresAt = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  if (isNaN(expiresAt)) return null;
  return { code, product, ymd, nonce, checksum, expiresAt };
}

async function verifyLicenseChecksum(parsed) {
  const material = `${LICENSE_SECRET}|${parsed.product}|${parsed.ymd}|${parsed.nonce}`;
  const hex = await licenseSha256Hex(material);
  return hex.slice(0, 4).toUpperCase() === parsed.checksum;
}

/**
 * 生成激活码（扩展内一般不用；发码用 tools/gen-license.js）
 * @param {number} days 有效天数（从今天起）
 */
async function generateLicenseCode(days) {
  const n = Math.max(1, Number(days) || 30);
  const end = new Date();
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + n);
  const ymd =
    String(end.getFullYear()) +
    String(end.getMonth() + 1).padStart(2, '0') +
    String(end.getDate()).padStart(2, '0');
  const nonce = Math.random().toString(36).slice(2, 8).toUpperCase();
  const material = `${LICENSE_SECRET}|${LICENSE_PRODUCT}|${ymd}|${nonce}`;
  const hex = await licenseSha256Hex(material);
  const checksum = hex.slice(0, 4).toUpperCase();
  return `${LICENSE_PRODUCT}-${ymd}-${nonce}-${checksum}`;
}

async function loadLicenseRecord() {
  const data = await licenseStorageGet([LICENSE_STORAGE_KEY]);
  return data[LICENSE_STORAGE_KEY] || null;
}

async function getLicenseStatus() {
  const rec = await loadLicenseRecord();
  const now = Date.now();
  if (rec && rec.plan === 'pro' && Number(rec.expiresAt) > now) {
    return {
      plan: 'pro',
      label: 'Pro',
      expiresAt: rec.expiresAt,
      isPro: true,
      monitorLimit: Infinity,
      priceLabel: LICENSE_PRICE_LABEL,
      features: getLicenseFeatures(true)
    };
  }
  return {
    plan: 'free',
    label: 'Free',
    expiresAt: null,
    isPro: false,
    monitorLimit: LICENSE_FREE_MONITOR_LIMIT,
    priceLabel: LICENSE_PRICE_LABEL,
    features: getLicenseFeatures(false)
  };
}

function getAiUsageMonthKey(d) {
  const x = d || new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`;
}

async function getAiUsageStatus() {
  const license = await getLicenseStatus();
  if (license.isPro) {
    return { ok: true, isPro: true, used: 0, limit: Infinity, remaining: Infinity, monthKey: getAiUsageMonthKey() };
  }
  const data = await licenseStorageGet([LICENSE_AI_USAGE_KEY]);
  const usage = data[LICENSE_AI_USAGE_KEY] || {};
  const monthKey = getAiUsageMonthKey();
  const used = usage.monthKey === monthKey ? (Number(usage.count) || 0) : 0;
  const limit = LICENSE_FREE_AI_MONTHLY_LIMIT;
  const remaining = Math.max(0, limit - used);
  return {
    ok: remaining > 0,
    isPro: false,
    used,
    limit,
    remaining,
    monthKey,
    message: remaining > 0
      ? `本月复盘助手剩余 ${remaining}/${limit} 次`
      : `Free 本月复盘助手已用完（${limit} 次）。升级 Pro 不限次。`
  };
}

async function consumeAiUsage(count) {
  const n = Math.max(1, Number(count) || 1);
  const license = await getLicenseStatus();
  if (license.isPro) return { ok: true, isPro: true };
  const status = await getAiUsageStatus();
  if (status.remaining < n) {
    return { ok: false, reason: 'quota', message: status.message, status };
  }
  const payload = {};
  payload[LICENSE_AI_USAGE_KEY] = {
    monthKey: status.monthKey,
    count: status.used + n
  };
  await licenseStorageSet(payload);
  return { ok: true, isPro: false, used: status.used + n, limit: status.limit };
}

async function canUseAiMultiModel(selectedCount) {
  const license = await getLicenseStatus();
  if (license.isPro) return { ok: true, isPro: true };
  if ((Number(selectedCount) || 0) > 1) {
    return {
      ok: false,
      reason: 'multi',
      message: `Free 仅支持 1 个模型。升级 Pro（${LICENSE_PRICE_LABEL}）可多模型对比。`
    };
  }
  return { ok: true, isPro: false };
}

async function isProLicense() {
  const s = await getLicenseStatus();
  return s.isPro;
}

async function canAddMonitoredStock(currentCount) {
  const status = await getLicenseStatus();
  if (status.isPro) return { ok: true, status };
  const limit = LICENSE_FREE_MONITOR_LIMIT;
  const n = Number(currentCount) || 0;
  if (n >= limit) {
    return {
      ok: false,
      status,
      reason: 'quota',
      limit,
      current: n,
      message: `Free 版最多监控 ${limit} 只股票（当前 ${n} 只）。请先删除多余标的，或升级 Pro（${LICENSE_PRICE_LABEL}）。`
    };
  }
  return { ok: true, status, limit, current: n };
}

async function redeemLicenseCode(rawCode) {
  const parsed = parseLicenseCode(rawCode);
  if (!parsed) {
    return { ok: false, error: '激活码格式无效。应为 DX7-日期-随机码-校验位' };
  }
  const valid = await verifyLicenseChecksum(parsed);
  if (!valid) {
    return { ok: false, error: '激活码校验失败，请核对后重试' };
  }
  if (parsed.expiresAt <= Date.now()) {
    return { ok: false, error: '该激活码已过期，请重新购买后获取新码' };
  }

  const usedData = await licenseStorageGet([LICENSE_USED_CODES_KEY]);
  const used = usedData[LICENSE_USED_CODES_KEY] || [];
  const fp = (await licenseSha256Hex(parsed.code)).slice(0, 16);
  if (used.includes(fp)) {
    return { ok: false, error: '该激活码已在本机使用过' };
  }

  const current = await loadLicenseRecord();
  const now = Date.now();
  const currentExpiry = (current && current.plan === 'pro' && Number(current.expiresAt) > now)
    ? Number(current.expiresAt)
    : 0;

  // 码内剩余天数（相对今天 0 点到码到期日），叠加到「当前 Pro 到期」或「现在」
  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const codeDays = Math.max(1, Math.ceil((parsed.expiresAt - startToday.getTime()) / (24 * 60 * 60 * 1000)));
  const base = Math.max(now, currentExpiry);
  const expiresAtDate = new Date(base + codeDays * 24 * 60 * 60 * 1000);
  expiresAtDate.setHours(23, 59, 59, 999);
  const expiresAt = expiresAtDate.getTime();

  // 若叠加后仍不晚于当前到期，视为无效续费，不消耗指纹
  if (currentExpiry > 0 && expiresAt <= currentExpiry) {
    return { ok: false, error: '该激活码无法延长当前 Pro 有效期（剩余天数不足）' };
  }

  const record = {
    plan: 'pro',
    expiresAt,
    activatedAt: Date.now(),
    codeFingerprint: fp,
    lastRedeemDays: codeDays
  };

  used.push(fp);
  const payload = {};
  payload[LICENSE_STORAGE_KEY] = record;
  payload[LICENSE_USED_CODES_KEY] = used.slice(-200);
  await licenseStorageSet(payload);

  return {
    ok: true,
    error: null,
    expiresAt: record.expiresAt,
    status: await getLicenseStatus()
  };
}

function formatLicenseDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildLicenseUpgradeModalHtml() {
  const wechat = chrome.runtime.getURL('assets/pay-wechat.png');
  const alipay = chrome.runtime.getURL('assets/pay-alipay.png');
  return `
    <div id="license-modal" class="license-modal" role="dialog" aria-modal="true" aria-labelledby="license-modal-title">
      <div class="license-modal-backdrop" data-license-close="1"></div>
      <div class="license-modal-card">
        <button type="button" class="license-modal-x" data-license-close="1" aria-label="关闭">×</button>
        <h2 id="license-modal-title">升级 Pro · ${LICENSE_PRICE_LABEL}</h2>
        <p class="license-modal-lead">把纪律执行器调成你的规则，并看清 30/90 日行为曲线。监控不限只是附赠。</p>
        <ul class="license-value-list">
          <li><strong>自定义规则模板</strong>：冷静秒数、仓位/行业上限、情绪阈值等</li>
          <li><strong>长周期复盘</strong>：30/90 日趋势、强制突破标红、复制周报</li>
          <li><strong>复盘助手</strong>：不限次 + 多模型对比（Free 每月 ${LICENSE_FREE_AI_MONTHLY_LIMIT} 次、仅 1 模型）</li>
          <li><strong>价格监控不限</strong>（次要）</li>
        </ul>
        <ol class="license-steps">
          <li>用微信或支付宝扫码支付 <strong>${LICENSE_PRICE_LABEL}</strong>（约合人民币按当日汇率）</li>
          <li>支付备注填写你的昵称或邮箱，并保留截图</li>
          <li>联系作者获取激活码，在下方粘贴激活</li>
        </ol>
        <div class="license-pay-grid">
          <figure>
            <img src="${wechat}" alt="微信支付收款码" class="license-pay-qr">
            <figcaption>微信支付</figcaption>
          </figure>
          <figure>
            <img src="${alipay}" alt="支付宝收款码" class="license-pay-qr">
            <figcaption>支付宝</figcaption>
          </figure>
        </div>
        <div class="license-redeem">
          <label for="license-code-input">激活码</label>
          <div class="license-redeem-row">
            <input type="text" id="license-code-input" placeholder="DX7-20260810-XXXXXX-ABCD" autocomplete="off" spellcheck="false">
            <button type="button" id="license-redeem-btn">激活</button>
          </div>
          <p id="license-redeem-hint" class="license-redeem-hint"></p>
        </div>
        <p class="license-modal-note">手动发码阶段：确认收款后由作者发送激活码。续费按码内剩余天数叠加到当前有效期。</p>
      </div>
    </div>
  `;
}

function closeLicenseUpgradeModal() {
  const el = document.getElementById('license-modal');
  if (el) el.remove();
}

async function openLicenseUpgradeModal() {
  closeLicenseUpgradeModal();
  const wrap = document.createElement('div');
  wrap.innerHTML = buildLicenseUpgradeModalHtml();
  document.body.appendChild(wrap.firstElementChild);

  document.querySelectorAll('[data-license-close]').forEach((el) => {
    el.addEventListener('click', closeLicenseUpgradeModal);
  });

  const input = document.getElementById('license-code-input');
  const hint = document.getElementById('license-redeem-hint');
  const btn = document.getElementById('license-redeem-btn');

  async function doRedeem() {
    hint.textContent = '校验中…';
    hint.className = 'license-redeem-hint';
    btn.disabled = true;
    try {
      const result = await redeemLicenseCode(input.value);
      if (!result.ok) {
        hint.textContent = result.error;
        hint.className = 'license-redeem-hint err';
        return;
      }
      hint.textContent = `已激活 Pro，有效期至 ${formatLicenseDate(result.expiresAt)}`;
      hint.className = 'license-redeem-hint ok';
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      if (typeof updateMonitoredStocksList === 'function') updateMonitoredStocksList();
      if (typeof refreshDisciplineUI === 'function') refreshDisciplineUI();
      setTimeout(closeLicenseUpgradeModal, 1200);
    } catch (err) {
      console.error(err);
      hint.textContent = '激活失败，请重试';
      hint.className = 'license-redeem-hint err';
    } finally {
      btn.disabled = false;
    }
  }

  btn.addEventListener('click', doRedeem);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doRedeem();
    }
  });
  input.focus();
}

async function refreshLicenseUi() {
  const status = await getLicenseStatus();
  const badge = document.getElementById('license-badge');
  const quota = document.getElementById('license-monitor-quota');
  const aiQuota = document.getElementById('license-ai-quota');
  if (badge) {
    if (status.isPro) {
      badge.textContent = `Pro · 至 ${formatLicenseDate(status.expiresAt)}`;
      badge.className = 'license-badge pro';
    } else {
      badge.textContent = 'Free';
      badge.className = 'license-badge free';
    }
  }
  if (quota) {
    chrome.storage.sync.get('monitoredStocks', (data) => {
      const n = (data.monitoredStocks || []).length;
      const addBtn = document.getElementById('add-stock');
      if (status.isPro) {
        quota.textContent = `监控 ${n} 只（不限）`;
        quota.classList.remove('quota-full');
        if (addBtn) addBtn.disabled = false;
      } else {
        quota.textContent = `监控 ${n}/${LICENSE_FREE_MONITOR_LIMIT}`;
        if (n >= LICENSE_FREE_MONITOR_LIMIT) {
          quota.classList.add('quota-full');
          if (addBtn) addBtn.disabled = true;
        } else {
          quota.classList.remove('quota-full');
          if (addBtn) addBtn.disabled = false;
        }
      }
    });
  }
  if (aiQuota) {
    const ai = await getAiUsageStatus();
    if (ai.isPro) {
      aiQuota.textContent = '助手不限次';
      aiQuota.classList.remove('quota-full');
    } else {
      aiQuota.textContent = `助手 ${ai.remaining}/${ai.limit}`;
      if (ai.remaining <= 0) aiQuota.classList.add('quota-full');
      else aiQuota.classList.remove('quota-full');
    }
  }
  if (typeof window.applyDisciplineLicenseGates === 'function') {
    window.applyDisciplineLicenseGates(status);
  }
  if (typeof window.applyAiLicenseGates === 'function') {
    window.applyAiLicenseGates(status);
  }
}

function initLicenseUi() {
  const host = document.getElementById('license-bar');
  if (!host) return;
  host.innerHTML = `
    <span id="license-badge" class="license-badge free">…</span>
    <span id="license-monitor-quota" class="license-quota"></span>
    <span id="license-ai-quota" class="license-quota"></span>
    <button type="button" id="license-upgrade-btn" class="license-upgrade-btn">升级 Pro · ${LICENSE_PRICE_LABEL}</button>
  `;
  document.getElementById('license-upgrade-btn').addEventListener('click', () => {
    openLicenseUpgradeModal();
  });
  refreshLicenseUi();
}

if (typeof window !== 'undefined') {
  window.LICENSE_FREE_MONITOR_LIMIT = LICENSE_FREE_MONITOR_LIMIT;
  window.LICENSE_FREE_AI_MONTHLY_LIMIT = LICENSE_FREE_AI_MONTHLY_LIMIT;
  window.LICENSE_PRICE_LABEL = LICENSE_PRICE_LABEL;
  window.LICENSE_PRO_RULE_KEYS = LICENSE_PRO_RULE_KEYS;
  window.getLicenseStatus = getLicenseStatus;
  window.getLicenseFeatures = getLicenseFeatures;
  window.isProLicense = isProLicense;
  window.canAddMonitoredStock = canAddMonitoredStock;
  window.getAiUsageStatus = getAiUsageStatus;
  window.consumeAiUsage = consumeAiUsage;
  window.canUseAiMultiModel = canUseAiMultiModel;
  window.redeemLicenseCode = redeemLicenseCode;
  // generateLicenseCode 仅供 tools/gen-license.js，不暴露到页面，降低本地造码风险
  window.openLicenseUpgradeModal = openLicenseUpgradeModal;
  window.refreshLicenseUi = refreshLicenseUi;
  window.initLicenseUi = initLicenseUi;
  window.formatLicenseDate = formatLicenseDate;
}
