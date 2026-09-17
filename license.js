// 许可：Free / Pro（手动发码）。Pro = $7.9/月。
// 说明：离线扩展无法做到绝对防伪——签名密钥必然打进包内，懂技术的人仍可自签。
// 本地 entitlement / AI 配额带签名，主要防「控制台随手改 storage」这类误用与弱攻击。

const LICENSE_STORAGE_KEY = 'appLicense';
const LICENSE_USED_CODES_KEY = 'appLicenseUsedCodes';
const LICENSE_AI_USAGE_KEY = 'appAiUsage';

/** 与 tools/gen-license.js 保持一致（勿在页面暴露造码函数） */
const LICENSE_SECRET = 'dx-discipline-executor-v1-manual-2026';

const LICENSE_PRODUCT = 'DX7';
const LICENSE_PRICE_LABEL = '$7.9/月';
const LICENSE_PRICE_YEAR_LABEL = '$79/年';
const LICENSE_FREE_MONITOR_LIMIT = 3;
const LICENSE_FREE_AI_MONTHLY_LIMIT = 10;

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

let _licenseRedeemLock = Promise.resolve();
let _aiUsageLock = Promise.resolve();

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
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(obj, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

async function licenseSha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const buf = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function licenseCanonicalRecord(rec) {
  return [
    String(rec.plan || ''),
    String(Number(rec.expiresAt) || 0),
    String(Number(rec.activatedAt) || 0),
    String(rec.codeFingerprint || '')
  ].join('|');
}

async function signLicenseRecord(rec) {
  const material = `${LICENSE_SECRET}|entitlement|${licenseCanonicalRecord(rec)}`;
  return (await licenseSha256Hex(material)).slice(0, 32);
}

function aiUsageCanonical(usage) {
  return [
    String(usage.monthKey || ''),
    String(Number(usage.count) || 0),
    String(Number(usage.rev) || 0)
  ].join('|');
}

async function signAiUsage(usage) {
  const material = `${LICENSE_SECRET}|aiUsage|${aiUsageCanonical(usage)}`;
  return (await licenseSha256Hex(material)).slice(0, 32);
}

async function verifyAiUsage(usage) {
  if (!usage || !usage.sig) return false;
  const expect = await signAiUsage(usage);
  return expect === String(usage.sig);
}

async function verifyLicenseRecord(rec) {
  if (!rec || rec.plan !== 'pro' || !rec.sig) return false;
  const expect = await signLicenseRecord(rec);
  return expect === String(rec.sig);
}

function withLicenseLock(slotName, fn) {
  if (slotName === 'redeem') {
    const run = _licenseRedeemLock.then(fn, fn);
    _licenseRedeemLock = run.catch(() => {});
    return run;
  }
  const run = _aiUsageLock.then(fn, fn);
  _aiUsageLock = run.catch(() => {});
  return run;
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
  // 兼容旧 4 位校验 + 新 8 位校验
  if (!/^[A-F0-9]{4}$/.test(checksum) && !/^[A-F0-9]{8}$/.test(checksum)) return null;
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(4, 6));
  const d = Number(ymd.slice(6, 8));
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const expiresAt = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  if (isNaN(expiresAt)) return null;
  // 防止 Date 滚动（如 2 月 31 日）
  if (expiresAtDateMismatch(y, m, d, expiresAt)) return null;
  return { code, product, ymd, nonce, checksum, expiresAt };
}

function expiresAtDateMismatch(y, m, d, expiresAt) {
  const dt = new Date(expiresAt);
  return dt.getFullYear() !== y || dt.getMonth() + 1 !== m || dt.getDate() !== d;
}

async function verifyLicenseChecksum(parsed) {
  const material = `${LICENSE_SECRET}|${parsed.product}|${parsed.ymd}|${parsed.nonce}`;
  const hex = await licenseSha256Hex(material);
  const c = String(parsed.checksum || '').toUpperCase();
  if (c.length === 8) return hex.slice(0, 8).toUpperCase() === c;
  return hex.slice(0, 4).toUpperCase() === c;
}

async function loadLicenseRecord() {
  const data = await licenseStorageGet([LICENSE_STORAGE_KEY]);
  return data[LICENSE_STORAGE_KEY] || null;
}

async function getLicenseStatus() {
  const rec = await loadLicenseRecord();
  const now = Date.now();
  if (rec && rec.plan === 'pro' && Number(rec.expiresAt) > now) {
    const ok = await verifyLicenseRecord(rec);
    if (!ok) {
      // 无签名 / 签名无效：视为 Free（阻止控制台直接写 storage）
      return {
        plan: 'free',
        label: 'Free',
        expiresAt: null,
        isPro: false,
        monitorLimit: LICENSE_FREE_MONITOR_LIMIT,
        priceLabel: LICENSE_PRICE_LABEL,
        features: getLicenseFeatures(false),
        invalidLicense: true
      };
    }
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
  let used = 0;
  if (usage.monthKey === monthKey) {
    if (!usage.sig) {
      // 旧数据无签名：按原 count 读取，下次 consume/refund 会补签
      used = Number(usage.count) || 0;
    } else if (await verifyAiUsage(usage)) {
      used = Number(usage.count) || 0;
    } else {
      // 签名无效：视为已用满，防止清零绕过
      used = LICENSE_FREE_AI_MONTHLY_LIMIT;
    }
  }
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
  return withLicenseLock('ai', async () => {
    const n = Math.max(1, Number(count) || 1);
    const license = await getLicenseStatus();
    if (license.isPro) return { ok: true, isPro: true };
    const status = await getAiUsageStatus();
    if (status.remaining < n) {
      return { ok: false, reason: 'quota', message: status.message, status };
    }
    const next = {
      monthKey: status.monthKey,
      count: status.used + n,
      rev: Date.now()
    };
    next.sig = await signAiUsage(next);
    const payload = {};
    payload[LICENSE_AI_USAGE_KEY] = next;
    await licenseStorageSet(payload);
    return { ok: true, isPro: false, used: next.count, limit: status.limit };
  });
}

/** 调用失败时退回已预占的配额 */
async function refundAiUsage(count) {
  return withLicenseLock('ai', async () => {
    const n = Math.max(1, Number(count) || 1);
    const license = await getLicenseStatus();
    if (license.isPro) return { ok: true, isPro: true };
    const data = await licenseStorageGet([LICENSE_AI_USAGE_KEY]);
    const usage = data[LICENSE_AI_USAGE_KEY] || {};
    const monthKey = getAiUsageMonthKey();
    let used = 0;
    if (usage.monthKey === monthKey) {
      if (!usage.sig) used = Number(usage.count) || 0;
      else if (await verifyAiUsage(usage)) used = Number(usage.count) || 0;
    }
    const next = {
      monthKey,
      count: Math.max(0, used - n),
      rev: Date.now()
    };
    next.sig = await signAiUsage(next);
    const payload = {};
    payload[LICENSE_AI_USAGE_KEY] = next;
    await licenseStorageSet(payload);
    return { ok: true };
  });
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
  return withLicenseLock('redeem', async () => {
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
    let currentExpiry = 0;
    if (current && current.plan === 'pro' && Number(current.expiresAt) > now) {
      if (await verifyLicenseRecord(current)) {
        currentExpiry = Number(current.expiresAt);
      }
    }

    const startToday = new Date();
    startToday.setHours(0, 0, 0, 0);
    const codeDays = Math.max(1, Math.ceil((parsed.expiresAt - startToday.getTime()) / (24 * 60 * 60 * 1000)));
    const base = Math.max(now, currentExpiry);
    const expiresAtDate = new Date(base + codeDays * 24 * 60 * 60 * 1000);
    expiresAtDate.setHours(23, 59, 59, 999);
    const expiresAt = expiresAtDate.getTime();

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
    record.sig = await signLicenseRecord(record);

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
  });
}

const LICENSE_CONTACT_EMAIL = 'mackliu007@gmail.com';
/** 公开自助付款页（Gitee）；激活码发邮箱，无需加微信拿码 */
const LICENSE_PAY_URL =
  'https://gitee.com/mackliu007/Discipline-enforcers-US-stocks-CN-ETFs/blob/master/pay.md';

function formatLicenseDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function normalizeUpgradeContext(context) {
  if (!context) return null;
  if (typeof context === 'string') return { reason: context, detail: '' };
  return {
    reason: String(context.reason || ''),
    detail: String(context.detail || ''),
    title: context.title ? String(context.title) : ''
  };
}

function buildUpgradeContextBanner(ctx) {
  if (!ctx || !ctx.reason) return '';
  const map = {
    customRules: {
      title: '刚才触达了 Pro 规则能力',
      body: 'Free 使用系统固定模板。升级后可把冷静秒数、仓位/行业上限、情绪阈值改成你的规则——刚才那次若按你的阈值，拦截/放行结果可能不同。'
    },
    ruleCocreate: {
      title: '规则共创服务',
      body: '开通后可把本月拦截报告 + 你的规则 JSON 发给作者，一起把阈值调成你愿意遵守的版本——买的是服务，不只是激活码。'
    },
    renewal: {
      title: '续费前月报',
      body: 'Pro 即将到期。下方「本月拦截价值」就是续费理由：门禁替你挡了多少次冲动。续费仍走付款页，新码按剩余天数叠加。'
    },
    reviewLong: {
      title: '长周期复盘是 Pro 主权益',
      body: 'Free 仅近 7 日。升级后可看 30/90 日违规曲线、年度成绩单，并复制周报——习惯改变要靠更长镜子。'
    },
    aiQuota: {
      title: '复盘助手额度已用完',
      body: 'Pro 不限次，且可多模型对比。适合每周用助手做纪律复盘，而不是偶尔试一次。'
    },
    aiMulti: {
      title: '多模型对比属于 Pro',
      body: 'Free 仅 1 个模型。升级后可同时对比 2–3 个模型的纪律建议。'
    },
    monitorQuota: {
      title: '监控席位已满（次要权益）',
      body: 'Pro 主权益仍是自定义规则与长复盘；监控不限只是附赠。若你主要需要盯价，也可以先删旧标的。'
    },
    priceAlert: {
      title: '阈值告警后的复盘建议',
      body: '升级 Pro 后可用不限次助手把「破阈值」变成标准复盘动作，并自定义更贴合你的规则。'
    },
    generic: {
      title: '升级 Pro：买约束力，不是买行情',
      body: '主权益 = 自定义规则 + 30/90 日行为复盘。监控不限与助手加量是附赠。'
    }
  };
  const pack = map[ctx.reason] || map.generic;
  const title = ctx.title || pack.title;
  const body = ctx.detail || pack.body;
  return `
    <div class="license-context-banner" role="status">
      <strong>${title}</strong>
      <p>${body}</p>
    </div>
  `;
}

function buildLicensePayHint(plan, extras) {
  const planLine = plan === 'year'
    ? `套餐：年付 ${LICENSE_PRICE_YEAR_LABEL}（约合 $${(79 / 12).toFixed(1)}/月）`
    : `套餐：月付 ${LICENSE_PRICE_LABEL}`;
  const extra = extras || {};
  const lines = [
    extra.renewal ? '【续费】纪律执行器 Pro' : '【开通】纪律执行器 Pro',
    planLine,
    `付款页：${LICENSE_PAY_URL}`,
    '步骤：打开付款页 → 微信扫码 → 备注「套餐 + 你的邮箱」→ 查收激活码邮件 → 下方粘贴激活',
    extra.renewal
      ? '续费备注请写：续费 + 邮箱（剩余天数请叠加）。'
      : '年付可备注希望附赠规则共创（根据月报调阈值）。',
    extra.monthReport ? '' : null,
    extra.monthReport || null,
    `忘记备注邮箱时发邮件至 ${LICENSE_CONTACT_EMAIL} 并附付款截图。`
  ].filter((x) => x != null);
  return lines.join('\n');
}

function buildLicenseUpgradeModalHtml(context) {
  const ctx = normalizeUpgradeContext(context);
  const banner = buildUpgradeContextBanner(ctx || { reason: 'generic' });
  return `
    <div id="license-modal" class="license-modal" role="dialog" aria-modal="true" aria-labelledby="license-modal-title">
      <div class="license-modal-backdrop" data-license-close="1"></div>
      <div class="license-modal-card">
        <button type="button" class="license-modal-x" data-license-close="1" aria-label="关闭">×</button>
        <h2 id="license-modal-title">升级 Pro · 自定义规则 + 长复盘</h2>
        <p class="license-modal-lead">付费买的是约束力、行为镜子与规则共创服务，不是行情席位。监控不限只是附赠。</p>
        ${banner}
        <ul class="license-value-list">
          <li><strong>主权益 · 自定义规则</strong>：冷静秒数、仓位/行业上限、情绪阈值等改成你的模板；可导出/导入与社区共建</li>
          <li><strong>主权益 · 长周期复盘</strong>：30/90 日违规曲线、年度成绩单、强制突破标红、复制周报</li>
          <li><strong>服务 · 规则共创</strong>：开通/续费时可把月报+规则发给作者，一起调阈值（卖服务，不只卖码）</li>
          <li><strong>附赠 · 复盘助手</strong>：不限次 + 多模型（Free ${LICENSE_FREE_AI_MONTHLY_LIMIT} 次 / 1 模型）</li>
          <li><strong>附赠 · 价格监控不限</strong>（辅助提醒，非主卖点）</li>
        </ul>
        <div class="license-price-row">
          <div class="license-price-card active" data-plan="month">
            <strong>月付</strong>
            <span>${LICENSE_PRICE_LABEL}</span>
          </div>
          <div class="license-price-card" data-plan="year">
            <strong>年付</strong>
            <span>${LICENSE_PRICE_YEAR_LABEL}</span>
            <em>约省 2 个月</em>
          </div>
        </div>
        <div class="license-contact-box">
          <h3 class="license-contact-title">自助开通（无需加微信拿码）</h3>
          <p class="license-contact-lead">打开付款页扫码即可；备注留言邮箱，激活码发到邮箱后在下方粘贴。</p>
          <div class="license-pay-actions">
            <a id="license-open-pay" class="license-pay-btn" href="${LICENSE_PAY_URL}" target="_blank" rel="noopener noreferrer">打开付款页</a>
            <button type="button" id="license-copy-pay" class="license-copy-msg">复制付款链接</button>
          </div>
          <ul class="license-contact-list">
            <li>
              <span class="license-contact-label">忘记备注 / 催发码</span>
              <a href="mailto:${LICENSE_CONTACT_EMAIL}?subject=${encodeURIComponent('纪律执行器 Pro 激活')}">${LICENSE_CONTACT_EMAIL}</a>
            </li>
          </ul>
          <div class="license-msg-template">
            <label for="license-msg-preview">开通备忘（可复制到备忘录）</label>
            <textarea id="license-msg-preview" rows="5">${buildLicensePayHint('month')}</textarea>
            <button type="button" id="license-copy-msg" class="license-copy-msg">复制备忘</button>
            <span id="license-copy-hint" class="license-redeem-hint" hidden></span>
          </div>
        </div>
        <ol class="license-steps">
          <li>点击「打开付款页」→ 微信扫码付款，备注「套餐 + 邮箱」</li>
          <li>查收激活码邮件，在下方粘贴并激活</li>
          <li>续费同样走付款页；新码按剩余天数叠加（年付请备注「年付」）</li>
        </ol>
        <div class="license-redeem">
          <label for="license-code-input">激活码</label>
          <div class="license-redeem-row">
            <input type="text" id="license-code-input" placeholder="DX7-20260810-XXXXXX-ABCD1234" autocomplete="off" spellcheck="false">
            <button type="button" id="license-redeem-btn">激活</button>
          </div>
          <p id="license-redeem-hint" class="license-redeem-hint"></p>
        </div>
        <p class="license-modal-note">离线软授权：防误改存储，非绝对 DRM。不构成投资建议。交流请进「社区交流」微信群（非拿码步骤）。</p>
      </div>
    </div>
  `;
}

function closeLicenseUpgradeModal() {
  const el = document.getElementById('license-modal');
  if (el) el.remove();
}

async function openLicenseUpgradeModal(context) {
  closeLicenseUpgradeModal();
  const ctx = normalizeUpgradeContext(context) || { reason: 'generic' };
  let monthReportLine = '';
  try {
    if (typeof buildMonthlyInterceptionReport === 'function' && typeof loadDisciplineState === 'function') {
      const state = await loadDisciplineState();
      const report = buildMonthlyInterceptionReport(state.trades, state.alerts);
      monthReportLine = [
        `—— 本月拦截价值（${report.monthLabel}）——`,
        `critical ${report.critical} · 强制突破 ${report.forced} · 价格阈值 ${report.priceHits} · 成交 ${report.tradeCount}`,
        report.verdict
      ].join('\n');
    }
  } catch (e) { /* ignore */ }

  const wrap = document.createElement('div');
  wrap.innerHTML = buildLicenseUpgradeModalHtml(ctx);
  document.body.appendChild(wrap.firstElementChild);

  document.querySelectorAll('[data-license-close]').forEach((el) => {
    el.addEventListener('click', closeLicenseUpgradeModal);
  });

  const msgExtras = {
    renewal: ctx.reason === 'renewal',
    monthReport: (ctx.reason === 'renewal' || ctx.reason === 'ruleCocreate') ? monthReportLine : ''
  };
  if (ctx.detail && ctx.reason === 'renewal' && !msgExtras.monthReport) {
    msgExtras.monthReport = ctx.detail;
  }

  let selectedPlan = 'month';
  const preview = document.getElementById('license-msg-preview');
  if (preview) preview.value = buildLicensePayHint(selectedPlan, msgExtras);

  document.querySelectorAll('.license-price-card').forEach((card) => {
    card.addEventListener('click', () => {
      selectedPlan = card.getAttribute('data-plan') || 'month';
      document.querySelectorAll('.license-price-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      if (preview) preview.value = buildLicensePayHint(selectedPlan, msgExtras);
    });
  });

  const copyPayBtn = document.getElementById('license-copy-pay');
  const copyBtn = document.getElementById('license-copy-msg');
  const copyHint = document.getElementById('license-copy-hint');
  async function showCopyHint(ok, text) {
    if (!copyHint) return;
    copyHint.hidden = false;
    copyHint.className = ok ? 'license-redeem-hint ok' : 'license-redeem-hint err';
    copyHint.textContent = text;
  }
  if (copyPayBtn) {
    copyPayBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(LICENSE_PAY_URL);
        await showCopyHint(true, '已复制付款链接');
      } catch (e) {
        await showCopyHint(false, '复制失败，请手动打开付款页');
      }
    });
  }
  if (copyBtn && preview) {
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(preview.value);
        await showCopyHint(true, '已复制开通备忘');
      } catch (e) {
        preview.select();
        await showCopyHint(false, '复制失败，请手动全选复制');
      }
    });
  }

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
      const daysLeft = Math.ceil((Number(status.expiresAt) - Date.now()) / (24 * 60 * 60 * 1000));
      badge.textContent = daysLeft <= 14 && daysLeft > 0
        ? `Pro · ${daysLeft} 天后到期`
        : `Pro · 至 ${formatLicenseDate(status.expiresAt)}`;
      badge.className = 'license-badge pro';
    } else {
      badge.textContent = status.invalidLicense ? 'Free（许可无效）' : 'Free';
      badge.className = 'license-badge free';
    }
  }
  updateLicenseRenewalBanner(status);
  if (quota) {
    const paintQuota = (market, list) => {
      const dm = (typeof window !== 'undefined' && window.DisciplineMarket) ? window.DisciplineMarket : null;
      const n = (list || []).filter((s) => {
        if (dm && dm.matchesMarket) return dm.matchesMarket(s, market);
        const inferred = dm && dm.detectMarket ? dm.detectMarket(s.symbol) : 'us';
        return (s.market || inferred) === market;
      }).length;
      const label = market === 'cn' ? '沪深' : '美股';
      const addBtn = document.getElementById('add-stock');
      if (status.isPro) {
        quota.textContent = `${label}监控 ${n} 只（不限）`;
        quota.classList.remove('quota-full');
        if (addBtn) addBtn.disabled = false;
      } else {
        quota.textContent = `${label}监控 ${n}/${LICENSE_FREE_MONITOR_LIMIT}`;
        if (n >= LICENSE_FREE_MONITOR_LIMIT) {
          quota.classList.add('quota-full');
          if (addBtn) addBtn.disabled = true;
        } else {
          quota.classList.remove('quota-full');
          if (addBtn) addBtn.disabled = false;
        }
      }
    };
    chrome.storage.local.get(['activeMarket'], (localData) => {
      const market = localData.activeMarket === 'cn' ? 'cn' : 'us';
      chrome.storage.sync.get(['monitoredStocks'], (data) => {
        paintQuota(market, data.monitoredStocks || []);
      });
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

async function updateLicenseRenewalBanner(status) {
  let bar = document.getElementById('license-renewal-banner');
  const host = document.getElementById('license-bar');
  if (!host) return;
  const daysLeft = status && status.isPro
    ? Math.ceil((Number(status.expiresAt) - Date.now()) / (24 * 60 * 60 * 1000))
    : null;
  const show = daysLeft != null && daysLeft > 0 && daysLeft <= 14;
  if (!show) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'license-renewal-banner';
    bar.className = 'license-renewal-banner';
    host.insertAdjacentElement('afterend', bar);
  }
  let detail = `Pro 还有 ${daysLeft} 天到期。续费前看一眼本月拦截价值——买的是约束力服务。`;
  try {
    if (typeof loadDisciplineState === 'function' && typeof buildMonthlyInterceptionReport === 'function') {
      const state = await loadDisciplineState();
      const report = buildMonthlyInterceptionReport(state.trades, state.alerts);
      detail = `Pro ${daysLeft} 天后到期 · 本月 critical ${report.critical} / 强制突破 ${report.forced} / 阈值 ${report.priceHits}。${report.verdict}`;
    }
  } catch (e) { /* ignore */ }
  bar.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = detail;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'license-renewal-btn';
  btn.textContent = '续费 · 带月报联系';
  btn.onclick = () => openLicenseUpgradeModal({ reason: 'renewal', detail });
  bar.appendChild(span);
  bar.appendChild(btn);
}

function initLicenseUi() {
  const host = document.getElementById('license-bar');
  if (!host) return;
  host.innerHTML = `
    <span id="license-badge" class="license-badge free">…</span>
    <span id="license-monitor-quota" class="license-quota"></span>
    <span id="license-ai-quota" class="license-quota"></span>
    <button type="button" id="license-upgrade-btn" class="license-upgrade-btn">升级 Pro · 规则+长复盘</button>
  `;
  document.getElementById('license-upgrade-btn').addEventListener('click', () => {
    openLicenseUpgradeModal({ reason: 'generic' });
  });
  refreshLicenseUi();
}

if (typeof window !== 'undefined') {
  window.LICENSE_FREE_MONITOR_LIMIT = LICENSE_FREE_MONITOR_LIMIT;
  window.LICENSE_FREE_AI_MONTHLY_LIMIT = LICENSE_FREE_AI_MONTHLY_LIMIT;
  window.LICENSE_PRICE_LABEL = LICENSE_PRICE_LABEL;
  window.LICENSE_PRICE_YEAR_LABEL = LICENSE_PRICE_YEAR_LABEL;
  window.LICENSE_PRO_RULE_KEYS = LICENSE_PRO_RULE_KEYS;
  window.getLicenseStatus = getLicenseStatus;
  window.getLicenseFeatures = getLicenseFeatures;
  window.isProLicense = isProLicense;
  window.canAddMonitoredStock = canAddMonitoredStock;
  window.getAiUsageStatus = getAiUsageStatus;
  window.consumeAiUsage = consumeAiUsage;
  window.refundAiUsage = refundAiUsage;
  window.canUseAiMultiModel = canUseAiMultiModel;
  window.redeemLicenseCode = redeemLicenseCode;
  window.openLicenseUpgradeModal = openLicenseUpgradeModal;
  window.refreshLicenseUi = refreshLicenseUi;
  window.initLicenseUi = initLicenseUi;
  window.formatLicenseDate = formatLicenseDate;
}
