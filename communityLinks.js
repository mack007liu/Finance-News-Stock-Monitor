/**
 * 社区外链：国内 / 国外双路径（安装 · 分享 · 评论）
 * 分享与评论落在第三方平台留存；本机另记 communityEvents 供后续分析。
 */
(function (global) {
  const GITEE_COMMUNITY = 'https://gitee.com/mackliu007/Discipline-enforcers-US-stocks-CN-ETFs';
  const GITEE_ISSUES = `${GITEE_COMMUNITY}/issues`;
  const GITEE_DIST = `${GITEE_COMMUNITY}/tree/master/dist`;
  /** 远程微信配置：二维码过期后只需更新 Gitee 上的 community-config.json + 替换图片，不需复发版 */
  const REMOTE_COMMUNITY_CONFIG = `${GITEE_COMMUNITY}/raw/master/community-config.json`;
  const GITHUB_REPO = 'https://github.com/mack007liu/Finance-News-Stock-Monitor';
  const GITHUB_ISSUES = `${GITHUB_REPO}/issues`;
  const CHROME_STORE =
    'https://chromewebstore.google.com/detail/%E7%BA%AA%E5%BE%8B%E6%89%A7%E8%A1%8C%E5%99%A8/mjidldpicnebehajhimhcbcddeboanno';

  /** 本地兜底：扩展内置的微信群二维码配置（仅在远程拉取失败时使用） */
  const LOCAL_WECHAT_GROUP = {
    name: '纪律执行助手',
    image: 'assets/wechat-group-qr.png',
    /** ISO 日期；仅用于本地兜底判断；远程 config 的 expiresAt 优先级更高 */
    expiresAt: '2026-07-30',
    tip: '全球华人共用一群（不分国内/国际版）。手机微信扫码入群；邀请码约 7 天有效。'
  };

  const COMMUNITY = {
    productName: '纪律执行器',
    disclaimer: '交流纪律规则与用法，非投资建议。请勿公开具体持仓与金额。',
    /** 远程配置地址：二维码过期后仅需更新 Gitee 文件，无需复发版 */
    remoteConfigUrl: REMOTE_COMMUNITY_CONFIG,
    /** 本地兜底 wechat 配置；优先使用远程拉取的最新配置 */
    wechatGroup: LOCAL_WECHAT_GROUP,
    regions: {
      cn: {
        id: 'cn',
        label: '国内',
        labelEn: 'China',
        install: {
          label: '下载安装',
          blurb: 'Gitee dist 下载 ZIP 手动安装；也可从 Chrome 网上应用店添加',
          url: GITEE_DIST,
          secondaryUrl: CHROME_STORE,
          secondaryLabel: 'Chrome 网上应用店'
        },
        share: {
          label: '分享规则 / 心得',
          blurb: '在 Gitee Issues 发帖；内容保留在平台，便于沉淀与分析',
          url: `${GITEE_ISSUES}/new`,
          copyKind: 'share'
        },
        discuss: {
          label: '评论 / 提问',
          blurb: 'Gitee Issues：用法、Bug、模板投稿',
          url: GITEE_ISSUES,
          copyKind: 'discuss'
        }
      },
      intl: {
        id: 'intl',
        label: 'International',
        labelEn: 'International',
        install: {
          label: 'Install',
          blurb: 'Chrome Web Store · Discipline Executor',
          url: CHROME_STORE,
          secondaryUrl: GITHUB_REPO,
          secondaryLabel: 'GitHub repository'
        },
        share: {
          label: 'Share rules / tips',
          blurb: 'Open a GitHub Issue — posts stay on the platform for review',
          url: `${GITHUB_ISSUES}/new`,
          copyKind: 'share'
        },
        discuss: {
          label: 'Comment / ask',
          blurb: 'GitHub Issues for usage, bugs, and rule templates',
          url: GITHUB_ISSUES,
          copyKind: 'discuss'
        }
      }
    }
  };

  const EVENTS_KEY = 'communityEvents';
  const EVENTS_MAX = 200;

  function buildShareSnippet(regionId, kind) {
    const region = COMMUNITY.regions[regionId] || COMMUNITY.regions.cn;
    const ver = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest)
      ? chrome.runtime.getManifest().version
      : '';
    if (regionId === 'intl') {
      if (kind === 'discuss') {
        return [
          `[${COMMUNITY.productName}] Question / feedback`,
          ver ? `Version: ${ver}` : '',
          '',
          'What I tried:',
          'Expected:',
          'Actual:',
          '',
          COMMUNITY.disclaimer
        ].filter(Boolean).join('\n');
      }
      return [
        `[${COMMUNITY.productName}] Shared rule tip`,
        ver ? `Version: ${ver}` : '',
        '',
        'Market: US / CN',
        'Summary:',
        '(Paste sanitized rule JSON if useful — no positions/amounts)',
        '',
        COMMUNITY.disclaimer
      ].filter(Boolean).join('\n');
    }
    if (kind === 'discuss') {
      return [
        `【${COMMUNITY.productName}】使用提问 / 反馈`,
        ver ? `版本：${ver}` : '',
        '',
        '我做了什么：',
        '期望：',
        '实际：',
        '',
        COMMUNITY.disclaimer
      ].filter(Boolean).join('\n');
    }
    return [
      `【${COMMUNITY.productName}】规则 / 心得分享`,
      ver ? `版本：${ver}` : '',
      '',
      '市场：美股 / 沪深',
      '摘要：',
      '（可粘贴脱敏后的规则 JSON，勿含持仓与金额）',
      '',
      COMMUNITY.disclaimer
    ].filter(Boolean).join('\n');
  }

  async function logCommunityEvent(action, detail) {
    try {
      const data = await chrome.storage.local.get(EVENTS_KEY);
      const list = Array.isArray(data[EVENTS_KEY]) ? data[EVENTS_KEY] : [];
      list.push({
        ts: Date.now(),
        action: String(action || ''),
        region: detail && detail.region ? String(detail.region) : '',
        kind: detail && detail.kind ? String(detail.kind) : '',
        url: detail && detail.url ? String(detail.url).slice(0, 300) : '',
        market: detail && detail.market ? String(detail.market) : ''
      });
      const trimmed = list.length > EVENTS_MAX ? list.slice(list.length - EVENTS_MAX) : list;
      await chrome.storage.local.set({ [EVENTS_KEY]: trimmed });
    } catch (_) { /* ignore */ }
  }

  async function getCommunityEvents() {
    const data = await chrome.storage.local.get(EVENTS_KEY);
    return Array.isArray(data[EVENTS_KEY]) ? data[EVENTS_KEY] : [];
  }

  async function clearCommunityEvents() {
    await chrome.storage.local.set({ [EVENTS_KEY]: [] });
  }

  function isWechatQrExpired(nowMs) {
    const exp = COMMUNITY.wechatGroup && COMMUNITY.wechatGroup.expiresAt;
    if (!exp) return false;
    const end = Date.parse(`${exp}T23:59:59`);
    if (Number.isNaN(end)) return false;
    return (nowMs || Date.now()) > end;
  }

  global.COMMUNITY = COMMUNITY;
  global.buildShareSnippet = buildShareSnippet;
  global.logCommunityEvent = logCommunityEvent;
  global.getCommunityEvents = getCommunityEvents;
  global.clearCommunityEvents = clearCommunityEvents;
  global.isWechatQrExpired = isWechatQrExpired;
})(typeof window !== 'undefined' ? window : self);
