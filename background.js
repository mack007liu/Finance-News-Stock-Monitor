// 后台脚本,用于处理通知等
chrome.runtime.onInstalled.addListener(() => {
  console.log('Extension installed');
});

// 处理来自newtab.js的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'stockAlert') {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icon128.png',
      title: 'Stock Alert',
      message: request.message
    });
  }
});

// 保持服务工作者活跃
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'keepAlive') {
    chrome.runtime.getPlatformInfo(() => {});
  }
});

// 添加到现有的 background.js 文件中
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'dailyInvestmentRule') {
    chrome.runtime.sendMessage({ type: 'dailyInvestmentRule' });
  }
});