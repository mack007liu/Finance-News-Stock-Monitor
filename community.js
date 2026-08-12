(function () {
  let activeRegion = 'cn';

  function $(id) {
    return document.getElementById(id);
  }

  function openExternal(url) {
    if (!url) return;
    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url });
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { /* ignore */ }
      document.body.removeChild(ta);
      return ok;
    }
  }

  async function currentMarket() {
    try {
      const data = await chrome.storage.local.get('activeMarket');
      return data.activeMarket === 'cn' ? 'cn' : 'us';
    } catch (_) {
      return '';
    }
  }

  function renderPanel() {
    const region = COMMUNITY.regions[activeRegion];
    const panel = $('community-panel');
    if (!region || !panel) return;

    const cards = [
      { key: 'install', action: 'install', ...region.install },
      { key: 'share', action: 'share', ...region.share },
      { key: 'discuss', action: 'discuss', ...region.discuss }
    ];

    panel.innerHTML = cards.map((c) => {
      const copyBtn = c.copyKind
        ? `<button type="button" class="community-card-btn secondary" data-act="copy" data-kind="${c.copyKind}">复制发帖模板</button>`
        : '';
      const secondary = c.secondaryUrl
        ? `<a class="community-card-link" href="${c.secondaryUrl}" data-act="open" data-kind="${c.key}-secondary" data-url="${c.secondaryUrl}" target="_blank" rel="noopener noreferrer">${c.secondaryLabel || '备用链接'}</a>`
        : '';
      return `
        <article class="community-card" data-card="${c.key}">
          <h3>${c.label}</h3>
          <p>${c.blurb}</p>
          <div class="community-card-actions">
            <button type="button" class="community-card-btn" data-act="open" data-kind="${c.key}" data-url="${c.url}">打开链接</button>
            ${copyBtn}
          </div>
          ${secondary}
        </article>
      `;
    }).join('');
  }

  function renderWechat() {
    const wg = COMMUNITY.wechatGroup;
    if (!wg) return;
    const img = $('community-wechat-qr');
    if (img) {
      // 远程 URL（如 Gitee raw 图片）直接使用；本地路径走 chrome.runtime.getURL
      if (wg.image && /^https?:\/\//i.test(String(wg.image))) {
        img.src = wg.image;
      } else {
        img.src = chrome.runtime.getURL(wg.image);
      }
      img.alt = `微信群「${wg.name}」二维码`;
    }
    const nameEl = $('community-wechat-name');
    if (nameEl) nameEl.textContent = `群聊：${wg.name}`;
    const tipEl = $('community-wechat-tip');
    if (tipEl) {
      const expiredNote = isWechatQrExpired()
        ? ' ⚠️ 当前码可能已过期，尝试刷新获取最新二维码。'
        : '';
      tipEl.textContent = `${wg.tip}${wg.expiresAt ? `（当前码标注有效期至 ${wg.expiresAt}）` : ''}${expiredNote}`;
    }
    const expEl = $('community-wechat-expired');
    if (expEl) {
      const expired = isWechatQrExpired();
      expEl.hidden = !expired;
      if (img) img.classList.toggle('is-expired', !!expired);
    }
  }

  /**
   * 从 Gitee 拉取最新微信群二维码配置
   * 全部走 background service worker 代理 — 页面直接 fetch 会被 Gitee → giteeusercontent 的 302 重定向 CORS 拦截
   * 失败则回退：storage 缓存 → 本地兜底
   */
  async function refreshWechatConfig() {
    const remoteUrl = COMMUNITY.remoteConfigUrl;
    if (!remoteUrl) return;

    const status = $('community-refresh-status');
    const setStatus = (text) => { if (status) status.textContent = text; };

    let json = null;

    // 通过 background service worker 代理 fetch（SW 无 CORS，可跟随跨域重定向）
    try {
      const bgResult = await new Promise((resolve) => {
        chrome.runtime.sendMessage(
          { type: 'fetchCommunityConfig', url: remoteUrl },
          (response) => resolve(response || { ok: false, error: 'no response' })
        );
      });
      if (bgResult && bgResult.ok && bgResult.data) {
        json = bgResult.data;
      } else {
        console.warn('community: SW fetch failed', bgResult);
      }
    } catch (e) {
      console.warn('community: SW message failed', e);
    }

    if (json) {
      const wg = json.wechatGroup;
      if (wg && wg.name && wg.image) {
        COMMUNITY.wechatGroup = {
          name: String(wg.name),
          image: String(wg.image),
          expiresAt: wg.expiresAt ? String(wg.expiresAt) : '',
          tip: String(wg.tip || '全球华人共用一群。手机微信扫码入群；邀请码约 7 天有效，过期后作者会更新此码。'),
          fetchedAt: Date.now()
        };

        try {
          await chrome.storage.local.set({ wechatRemoteConfig: COMMUNITY.wechatGroup });
        } catch (_) { /* ignore */ }

        const expiredNote = isWechatQrExpired() ? '（码已过期，请刷新）' : '';
        setStatus('✅ 已从远程获取最新配置 ' + new Date().toLocaleTimeString() + ' ' + expiredNote);
        renderWechat();
        return;
      }
    }

    // 远程失败：尝试 storage 缓存
    console.warn('community: remote config unavailable, trying storage cache');
    try {
      const data = await chrome.storage.local.get('wechatRemoteConfig');
      const cached = data && data.wechatRemoteConfig;
      if (cached && cached.name && cached.image) {
        COMMUNITY.wechatGroup = cached;
        setStatus('⚠️ 离线模式：显示上次缓存（' + new Date(cached.fetchedAt || 0).toLocaleDateString() + '）');
        renderWechat();
        return;
      }
    } catch (_) { /* ignore */ }

    setStatus('⚠️ 无法获取远程配置，显示本地兜底码（可能已过期）');
    renderWechat();
  }

  async function refreshEventsCount() {
    const el = $('community-events-count');
    if (!el || typeof getCommunityEvents !== 'function') return;
    const list = await getCommunityEvents();
    el.textContent = `已记录 ${list.length} 条`;
  }

  function setRegion(regionId) {
    activeRegion = COMMUNITY.regions[regionId] ? regionId : 'cn';
    document.querySelectorAll('.community-region-btn').forEach((btn) => {
      const on = btn.dataset.region === activeRegion;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderPanel();
  }

  async function onPanelClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    e.preventDefault();
    const act = t.dataset.act;
    const kind = t.dataset.kind || '';
    const url = t.dataset.url || (t.getAttribute && t.getAttribute('href')) || '';
    const market = await currentMarket();

    if (act === 'copy') {
      const text = buildShareSnippet(activeRegion, kind);
      const ok = await copyText(text);
      await logCommunityEvent('copy_template', { region: activeRegion, kind, market });
      const prev = t.textContent;
      t.textContent = ok ? (activeRegion === 'intl' ? 'Copied' : '已复制') : (activeRegion === 'intl' ? 'Copy failed' : '复制失败');
      setTimeout(() => { t.textContent = prev; }, 1600);
      await refreshEventsCount();
      return;
    }

    if (act === 'open' && url) {
      await logCommunityEvent(kind.indexOf('install') === 0 ? 'open_install' : (kind.indexOf('share') === 0 ? 'open_share' : 'open_discuss'), {
        region: activeRegion,
        kind,
        url,
        market
      });
      openExternal(url);
      await refreshEventsCount();
    }
  }

  function bind() {
    const disc = $('community-disclaimer');
    if (disc) disc.textContent = COMMUNITY.disclaimer;

    document.querySelectorAll('.community-region-btn').forEach((btn) => {
      btn.addEventListener('click', () => setRegion(btn.dataset.region));
    });

    const panel = $('community-panel');
    if (panel) panel.addEventListener('click', onPanelClick);

    // 手动刷新二维码按钮
    const refreshBtn = $('community-refresh-qr');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        refreshBtn.disabled = true;
        const status = $('community-refresh-status');
        if (status) status.textContent = '正在拉取最新二维码…';
        try {
          await refreshWechatConfig();
          if (status) status.textContent = '✅ 已刷新（' + new Date().toLocaleTimeString() + '）';
        } catch (_) {
          if (status) status.textContent = '⚠️ 刷新失败，显示的是缓存或本地兜底码';
        } finally {
          refreshBtn.disabled = false;
        }
      });
    }

    const exportBtn = $('community-export-events');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        const list = await getCommunityEvents();
        const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), events: list }, null, 2)], {
          type: 'application/json'
        });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `community-events-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        await logCommunityEvent('export_events', { region: activeRegion, kind: 'export' });
        await refreshEventsCount();
      });
    }

    const clearBtn = $('community-clear-events');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        if (!confirm(activeRegion === 'intl' ? 'Clear local community event log?' : '确定清空本机社区事件记录？')) return;
        await clearCommunityEvents();
        await refreshEventsCount();
      });
    }

    logCommunityEvent('open_community_page', { region: activeRegion, kind: 'page' });
  }

  function init() {
    bind();
    setRegion('cn');
    refreshWechatConfig();
    refreshEventsCount();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
