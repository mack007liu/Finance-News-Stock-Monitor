// 后台脚本,用于处理通知等
chrome.runtime.onInstalled.addListener(() => {
  console.log('Extension installed');
  
  // 设置实时股票监控警报
  chrome.alarms.create('realtimeStockUpdate', {
    periodInMinutes: 0.5 // 每30秒更新一次
  });
  
  // 设置股票阈值检查警报
  chrome.alarms.create('stockThresholdCheck', {
    periodInMinutes: 5 // 每5分钟检查一次阈值
  });
  
  // 设置市场状态检查警报
  chrome.alarms.create('marketStatusCheck', {
    periodInMinutes: 1 // 每分钟检查一次市场状态
  });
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

// 处理各种警报
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'dailyInvestmentRule') {
    chrome.runtime.sendMessage({ type: 'dailyInvestmentRule' });
  } else if (alarm.name === 'realtimeStockUpdate') {
    // 发送消息到newtab页面更新实时价格
    chrome.runtime.sendMessage({ type: 'updateRealTimePrices' });
  } else if (alarm.name === 'stockThresholdCheck') {
    // 发送消息到newtab页面检查股票阈值
    chrome.runtime.sendMessage({ type: 'checkStockThresholds' });
  } else if (alarm.name === 'marketStatusCheck') {
    // 发送消息到newtab页面更新市场状态
    chrome.runtime.sendMessage({ type: 'updateMarketStatus' });
  } else if (alarm.name === 'cryptoPriceUpdate') {
    // 发送消息到newtab页面更新加密货币价格
    chrome.runtime.sendMessage({ type: 'updateCryptoPrices' });
  }
});