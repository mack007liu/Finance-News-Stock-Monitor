// 获取新闻和股票数据的函数
async function fetchNews() {
  try {
    const reutersNews = await fetchReutersNews();
    const fedDecision = await fetchFedDecision();
    const usStockNews = await fetchUSStockNews();

    updateNewsList('reuters-news', reutersNews);
    document.getElementById('fed-decision').textContent = fedDecision;
    updateNewsList('us-stock-news', usStockNews);
  } catch (error) {
    console.error('Failed to fetch news:', error);
    updateNewsList('reuters-news', [{ title: 'Unable to fetch news. Please try again later.', link: '#' }]);
    document.getElementById('fed-decision').textContent = 'Unable to fetch the latest rate decision';
    updateNewsList('us-stock-news', [{ title: 'Unable to fetch news. Please try again later.', link: '#' }]);
  }
}

// 获取路透社财经新闻
async function fetchReutersNews() {
  try {
    // 使用CORS代理来避免跨域问题
    const proxyUrl = 'https://api.allorigins.win/raw?url=';
    const targetUrl = 'https://feeds.reuters.com/reuters/businessNews';
    const response = await fetch(proxyUrl + encodeURIComponent(targetUrl));
    
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
  const text = await response.text();
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'text/xml');
  const items = xml.querySelectorAll('item');
    
    if (items.length === 0) {
      // 如果RSS失败，返回模拟数据
      return [
        { title: 'Reuters: Global markets show mixed signals amid economic uncertainty', link: 'https://www.reuters.com' },
        { title: 'Reuters: Central banks maintain cautious stance on interest rates', link: 'https://www.reuters.com' },
        { title: 'Reuters: Tech stocks lead market gains in latest trading session', link: 'https://www.reuters.com' },
        { title: 'Reuters: Energy sector faces headwinds as oil prices fluctuate', link: 'https://www.reuters.com' },
        { title: 'Reuters: Financial services sector shows resilience in Q4 earnings', link: 'https://www.reuters.com' }
      ];
    }
    
  return Array.from(items).slice(0, 5).map(item => ({
      title: item.querySelector('title')?.textContent || 'Reuters News',
      link: item.querySelector('link')?.textContent || 'https://www.reuters.com'
    }));
  } catch (error) {
    console.error('Failed to fetch Reuters news:', error);
    // 返回模拟数据作为备用
    return [
      { title: 'Reuters: Global markets show mixed signals amid economic uncertainty', link: 'https://www.reuters.com' },
      { title: 'Reuters: Central banks maintain cautious stance on interest rates', link: 'https://www.reuters.com' },
      { title: 'Reuters: Tech stocks lead market gains in latest trading session', link: 'https://www.reuters.com' },
      { title: 'Reuters: Energy sector faces headwinds as oil prices fluctuate', link: 'https://www.reuters.com' },
      { title: 'Reuters: Financial services sector shows resilience in Q4 earnings', link: 'https://www.reuters.com' }
    ];
  }
}

// 获取美联储利率决议
async function fetchFedDecision() {
  try {
    console.log('Fetching Fed decision...');
    const response = await fetch('https://api.stlouisfed.org/fred/series/observations?series_id=FEDFUNDS&api_key=b6f67dcd495e2c7d4ca78f14c5bb6e0a&sort_order=desc&limit=1&file_type=json');
    console.log('Response status:', response.status);
    
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
    const data = await response.json();
    console.log('Received data:', data);
    
    if (data && data.observations && data.observations.length > 0) {
      const latestRate = data.observations[0].value;
      if (latestRate !== '.') {
      return `Federal Funds Rate: ${latestRate}%`;
      }
    }
    
    // 如果API失败，返回当前利率信息
    return 'Federal Funds Rate: 5.25-5.50% (Current Target Range)';
  } catch (error) {
    console.error('Failed to fetch Federal Reserve rate decision:', error);
    // 返回当前利率作为备用
    return 'Federal Funds Rate: 5.25-5.50% (Current Target Range)';
  }
}

// 获取美股相关新闻
async function fetchUSStockNews() {
  try {
    // 使用CORS代理来避免跨域问题
    const proxyUrl = 'https://api.allorigins.win/raw?url=';
    const targetUrl = 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=^GSPC&region=US&lang=en-US';
    const response = await fetch(proxyUrl + encodeURIComponent(targetUrl));
    
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
  const text = await response.text();
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'text/xml');
  const items = xml.querySelectorAll('item');
    
    if (items.length === 0) {
      // 如果RSS失败，返回模拟数据
      return [
        { title: 'S&P 500 shows resilience amid market volatility', link: 'https://finance.yahoo.com' },
        { title: 'Tech stocks lead gains as earnings season begins', link: 'https://finance.yahoo.com' },
        { title: 'Energy sector faces pressure from oil price fluctuations', link: 'https://finance.yahoo.com' },
        { title: 'Financial services stocks show mixed performance', link: 'https://finance.yahoo.com' },
        { title: 'Healthcare sector maintains steady growth trajectory', link: 'https://finance.yahoo.com' }
      ];
    }
    
  return Array.from(items).slice(0, 5).map(item => ({
      title: item.querySelector('title')?.textContent || 'Yahoo Finance News',
      link: item.querySelector('link')?.textContent || 'https://finance.yahoo.com'
    }));
  } catch (error) {
    console.error('Failed to fetch US stock news:', error);
    // 返回模拟数据作为备用
    return [
      { title: 'S&P 500 shows resilience amid market volatility', link: 'https://finance.yahoo.com' },
      { title: 'Tech stocks lead gains as earnings season begins', link: 'https://finance.yahoo.com' },
      { title: 'Energy sector faces pressure from oil price fluctuations', link: 'https://finance.yahoo.com' },
      { title: 'Financial services stocks show mixed performance', link: 'https://finance.yahoo.com' },
      { title: 'Healthcare sector maintains steady growth trajectory', link: 'https://finance.yahoo.com' }
    ];
  }
}

// 更新新闻列表
function updateNewsList(elementId, newsList) {
  const ul = document.getElementById(elementId);
  ul.innerHTML = '';
  newsList.forEach(news => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = news.link;
    a.textContent = news.title;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    li.appendChild(a);
    ul.appendChild(li);
  });
}

// 检查是否在交易时间内
function isMarketOpen() {
  // 统一按美东时间判断（与纪律模块一致）
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(new Date());
    const map = {};
    parts.forEach((p) => { if (p.type !== 'literal') map[p.type] = p.value; });
    const wd = map.weekday;
    if (wd === 'Sat' || wd === 'Sun') return false;
    let hour = parseInt(map.hour, 10);
    if (hour === 24) hour = 0;
    const mins = hour * 60 + parseInt(map.minute, 10);
    return mins >= (9 * 60 + 30) && mins < (16 * 60);
  } catch (e) {
    return false;
  }
}

// 更新市场状态显示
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

// 更新加密货币价格（支持多法币：USD / CNY / JPY）
async function updateCryptoPrices() {
  console.log('Updating crypto prices...');
  const now = Date.now();
  cryptoConfig.lastUpdate = now;

  try {
    // 同时获取多种法币报价（USD / CNY / JPY）
    const vs = ['usd', 'cny', 'jpy'];

    // 使用 coingecko id 请求实时价格
    const [btcData, ethData] = await Promise.all([
      fetchCryptoPrice('bitcoin', vs),
      fetchCryptoPrice('ethereum', vs)
    ]);

    // 检查价格变化
    if (btcData?.prices?.usd && cryptoConfig.lastPrices.btc) {
      const change = Math.abs((btcData.prices.usd - cryptoConfig.lastPrices.btc) / cryptoConfig.lastPrices.btc * 100);
      if (change >= cryptoConfig.priceAlertThreshold) {
        sendNotification(`BTC price changed by ${change.toFixed(2)}%: $${btcData.prices.usd.toFixed(0)}`);
      }
    }
    if (ethData?.prices?.usd && cryptoConfig.lastPrices.eth) {
      const change = Math.abs((ethData.prices.usd - cryptoConfig.lastPrices.eth) / cryptoConfig.lastPrices.eth * 100);
      if (change >= cryptoConfig.priceAlertThreshold) {
        sendNotification(`ETH price changed by ${change.toFixed(2)}%: $${ethData.prices.usd.toFixed(2)}`);
      }
    }

    // 更新最新价格记录
    if (btcData?.prices?.usd) cryptoConfig.lastPrices.btc = btcData.prices.usd;
    if (ethData?.prices?.usd) cryptoConfig.lastPrices.eth = ethData.prices.usd;

    updateCryptoDisplay('btc', btcData, vs);
    updateCryptoDisplay('eth', ethData, vs);

  } catch (error) {
    console.error('Failed to update crypto prices:', error);
  }
}

// 更新单个加密货币显示（支持多币种展示）
// symbol 参数用于 DOM id（例如 'btc' / 'eth'），data 为 fetchCryptoPrice 返回的 { prices, changes }
function updateCryptoDisplay(symbol, data, vsCurrencies = ['usd', 'cny', 'jpy']) {
  const priceElement = document.getElementById(`${symbol}-current-price`);
  const changeElement = document.getElementById(`${symbol}-change`);
  const timeElement = document.getElementById(`${symbol}-update-time`);

  if (!priceElement || !data) return;

  try {
    const prices = data.prices || {};
    const changes = data.changes || {};

    // 把可能的字符串数值转成 number（防止 undefined / 字符串导致比较错误）
    const normalize = (v) => {
      if (v === null || v === undefined) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };

    const usdPrice = normalize(prices.usd);
    const usdChangeNum = normalize(changes.usd);

    const nf = (currency, value) => {
      try {
        const locale = currency === 'cny' ? 'zh-CN' : (currency === 'jpy' ? 'ja-JP' : 'en-US');
        return new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase() }).format(value);
      } catch (e) {
        return `${value}`;
      }
    };

    const usdDisplay = usdPrice !== null ? `${nf('usd', usdPrice)}` : 'N/A';
    const usdChange = usdChangeNum !== null ? `${usdChangeNum >= 0 ? '↗' : '↘'} ${usdChangeNum.toFixed(2)}% (24h)` : '—';

    // 其它法币行，显示若无数据则显示 '—'
    const otherLines = vsCurrencies.filter(v => v !== 'usd').map(v => {
      const p = normalize(prices[v]);
      const c = normalize(changes[v]);
      const priceText = p !== null ? nf(v, p) : '—';
      const changeText = c !== null ? ` ${c >= 0 ? '↗' : '↘'} ${c.toFixed(2)}%` : '';
      return `<div style="font-size:0.85em; color:#7f8c8d;">${v.toUpperCase()}: ${priceText}${changeText}</div>`;
    }).join('');

    // 根据是否有 change 值，选择颜色/状态（避免 undefined 被判为负）
    const changeColor = usdChangeNum === null ? '#7f8c8d' : (usdChangeNum >= 0 ? '#27ae60' : '#e74c3c');

    priceElement.innerHTML = `
      <div style="font-weight: bold; font-size: 1.1em;">${usdDisplay}</div>
      <div style="font-size:0.9em; color:${changeColor}">
        ${usdChange}
      </div>
      ${otherLines}
  ${data && typeof data.crossDiff === 'number' && Math.abs(data.crossDiff) >= 0.01 ? `<div style="font-size:0.85em; color:#e67e22;">Price differs from Binance by ${(data.crossDiff*100).toFixed(2)}%</div>` : ''}
    `;

    // 更新24小时变化（保留兼容旧元素）
    if (changeElement) {
      changeElement.textContent = usdChange;
      changeElement.classList.remove('positive', 'negative', 'neutral');
      if (usdChangeNum === null) {
        changeElement.classList.add('neutral');
      } else if (usdChangeNum >= 0) {
        changeElement.classList.add('positive');
      } else {
        changeElement.classList.add('negative');
      }
    }

    // 更新时间
    if (timeElement) {
      timeElement.textContent = `Updated: ${new Date().toLocaleTimeString()}`;
    }

    // 添加更新动画
    priceElement.style.transition = 'all 0.3s ease';
    priceElement.style.transform = 'scale(1.05)';
    setTimeout(() => {
      priceElement.style.transform = 'scale(1)';
    }, 300);

    console.log(`Updated ${symbol.toUpperCase()} prices: USD ${usdPrice !== null ? usdPrice : 'N/A'}`);
  } catch (e) {
    console.error('Failed to render crypto display:', e);
  }
}

// 获取加密货币价格（支持传入多个对比币种，如 ['usd','cny','jpy']）
// 返回 { prices: { usd: number, cny: number, ... }, changes: { usd: number, ... } }
async function fetchCryptoPrice(symbol, vsCurrencies = ['usd']) {
  try {
    console.log(`Fetching crypto price for ${symbol}...`);

    // 首先尝试从缓存获取有效数据
    const cachedData = await getCachedPrice(symbol);
    if (cachedData && !isCacheStale(cachedData)) {
      console.log(`Using cached ${symbol} price from storage (age: ${Math.round((Date.now() - cachedData.timestamp)/1000)}s)`);
      return cachedData.data;
    }

    // 使用具体的 symbol ID
    const symbolId = symbol === 'btc' ? 'bitcoin' : (symbol === 'eth' ? 'ethereum' : symbol);
    const vs = vsCurrencies.join(',');

    // 设置超时的 Promise
    const timeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Timeout')), 10000); // 10 秒超时
    });

    // 实际的 fetch Promise，带重试机制
    const fetchWithRetry = async (retries = 2) => {
      for (let i = 0; i <= retries; i++) {
        try {
          const response = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(symbolId)}&vs_currencies=${encodeURIComponent(vs)}&include_24hr_change=true`, {
            headers: {
              'Accept': 'application/json',
              'Cache-Control': 'no-cache'
            }
          });

          if (response.ok) {
            return response;
          }

          if (response.status === 429) { // Rate limit
            const retryAfter = response.headers.get('retry-after');
            await new Promise(resolve => setTimeout(resolve, (retryAfter ? parseInt(retryAfter) : 5) * 1000));
            continue;
          }

          throw new Error(`HTTP error! status: ${response.status}`);
        } catch (e) {
          if (i === retries) throw e;
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, i) * 1000)); // Exponential backoff
        }
      }
    };

    // 使用 Promise.race 来处理超时
    const response = await Promise.race([fetchWithRetry(), timeout]);
    const data = await response.json();
    console.log(`${symbol}(${symbolId}) API response:`, data);

    if (data && data[symbolId]) { // 注意这里使用 symbolId 而不是 symbol
      const prices = {};
      const changes = {};
      vsCurrencies.forEach(v => {
        const p = data[symbolId][v];
        const c = data[symbolId][`${v}_24h_change`];
        prices[v] = (p !== undefined && p !== null) ? Number(p) : null;
        changes[v] = (c !== undefined && c !== null) ? Number(c) : null;
      });

      // Cross-check with Binance public ticker for USD (USDT) pair when USD is requested
      let crossDiff = null;
      try {
        const symbolMap = { bitcoin: 'BTCUSDT', ethereum: 'ETHUSDT' };
        const pair = symbolMap[symbolId];
        if (pair) {
          const bRes = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`);
          if (bRes.ok) {
            const bData = await bRes.json();
            const binancePrice = Number(bData.price);
            if (!isNaN(binancePrice) && prices.usd !== null) {
              // relative diff: (binance - coingecko) / coingecko
              crossDiff = (binancePrice - prices.usd) / (prices.usd || 1);
              
              // 如果价格差异太大(>5%)，使用 Binance 价格作为备选验证
              if (Math.abs(crossDiff) > 0.05) {
                console.warn(`Large price difference detected for ${symbol}: ${(crossDiff*100).toFixed(2)}%`);
              }
            }
          }
        }
      } catch (e) {
        console.warn('Binance cross-check failed:', e);
      }

      const priceData = { prices, changes, crossDiff };
      
      // 保存到缓存
      await savePriceToCache(symbol, priceData);
      
      return priceData;
    }

    throw new Error('Invalid API response format');

  } catch (error) {
    console.error(`Failed to fetch ${symbol} price:`, error);
    
    // 尝试从缓存获取数据，即使过期的数据也可以在紧急情况下使用
    try {
      const cachedData = await getCachedPrice(symbol);
      if (cachedData) {
        console.log(`Using ${isCacheStale(cachedData) ? 'stale' : 'valid'} cached ${symbol} price from storage`);
        return cachedData.data;
      }
    } catch (storageError) {
      console.warn('Failed to get price from storage:', storageError);
    }
    
    // 如果没有缓存数据，返回固定的模拟数据
    return getMockCryptoPrice(symbol, vsCurrencies);
  }
}

// 辅助函数：从缓存获取价格数据
async function getCachedPrice(symbol) {
  try {
    const stored = await new Promise(resolve => {
      chrome.storage.local.get(['lastValidCryptoPrices'], (data) => {
        resolve(data.lastValidCryptoPrices || {});
      });
    });
    return stored[symbol];
  } catch (error) {
    console.warn('Failed to get cached price:', error);
    return null;
  }
}

// 辅助函数：检查缓存是否过期
function isCacheStale(cachedData) {
  const MAX_CACHE_AGE = 5 * 60 * 1000; // 5分钟缓存
  return !cachedData || !cachedData.timestamp || (Date.now() - cachedData.timestamp) > MAX_CACHE_AGE;
}

// 辅助函数：保存价格到缓存
async function savePriceToCache(symbol, data) {
  try {
    const stored = await new Promise(resolve => {
      chrome.storage.local.get(['lastValidCryptoPrices'], (data) => {
        resolve(data.lastValidCryptoPrices || {});
      });
    });
    
    stored[symbol] = {
      timestamp: Date.now(),
      data: data
    };
    
    await new Promise(resolve => {
      chrome.storage.local.set({ lastValidCryptoPrices: stored }, resolve);
    });
    
    console.log(`Saved ${symbol} price to cache`);
  } catch (error) {
    console.warn('Failed to save price to cache:', error);
  }
}

// 保存有效的价格数据到本地存储
async function saveCryptoPriceToStorage(symbol, data) {
  try {
    const stored = await new Promise(resolve => {
      chrome.storage.local.get(['lastValidCryptoPrices'], (data) => {
        resolve(data.lastValidCryptoPrices || {});
      });
    });
    
    stored[symbol] = {
      timestamp: Date.now(),
      data: data
    };
    
    await new Promise(resolve => {
      chrome.storage.local.set({ lastValidCryptoPrices: stored }, resolve);
    });
    
    console.log(`Saved ${symbol} price to storage`);
  } catch (error) {
    console.warn('Failed to save price to storage:', error);
  }
}

// 获取模拟加密货币价格（支持多法币）
function getMockCryptoPrice(symbol, vsCurrencies = ['usd', 'cny', 'jpy']) {
  // 固定的备用价格（当 API 和缓存都失败时使用）
  const baseUsd = symbol.toLowerCase() === 'btc' || symbol === 'bitcoin' ? 111816 : 
                 (symbol.toLowerCase() === 'eth' || symbol === 'ethereum' ? 3954 : 0);
  const usd = baseUsd;
  const mock = { prices: {}, changes: {} };
  
  // 添加备用价格来源标记
  mock.isBackup = true;

  vsCurrencies.forEach(v => {
    if (v === 'usd') {
      mock.prices[v] = usd;
      mock.changes[v] = 0.1; // 固定小幅上涨
    } else if (v === 'cny') {
      // 使用固定汇率：1 USD = 7.2 CNY
      mock.prices[v] = Math.round(usd * 7.2 * 100) / 100;
      mock.changes[v] = 0.1;
    } else if (v === 'jpy') {
      // 使用固定汇率：1 USD = 149.5 JPY
      mock.prices[v] = Math.round(usd * 149.5 * 100) / 100;
      mock.changes[v] = 0.1;
    } else {
      // 其他货币按USD计算
      mock.prices[v] = usd;
      mock.changes[v] = 0.1;
    }
  });

  return mock;
}

// 实时更新股票价格显示
async function updateRealTimeStockPrices() {
  console.log('Starting real-time price update...');
  
  chrome.storage.sync.get('monitoredStocks', async function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    console.log(`Found ${monitoredStocks.length} monitored stocks`);
    
    if (monitoredStocks.length === 0) {
      console.log('No stocks to monitor');
      return;
    }
    
    for (const stock of monitoredStocks) {
      try {
        console.log(`Updating price for ${stock.symbol}...`);
        const currentPrice = await fetchStockPrice(stock.symbol);
        const priceElement = document.getElementById(`current-price-${stock.symbol}`);
        
        console.log(`Price element for ${stock.symbol}:`, priceElement);
        console.log(`Current price for ${stock.symbol}:`, currentPrice);
        
        if (priceElement && currentPrice && currentPrice > 0) {
          // 使用成本价格计算盈亏
          const profitLoss = ((currentPrice - stock.costPrice) / stock.costPrice) * 100;
          const profitLossColor = profitLoss >= 0 ? '#27ae60' : '#e74c3c';
          const profitLossSymbol = profitLoss >= 0 ? '↗' : '↘';
          const profitLossText = profitLoss >= 0 ? `+${profitLoss.toFixed(2)}%` : `${profitLoss.toFixed(2)}%`;
          
          const newContent = `
            Current: $${currentPrice.toFixed(2)} 
            <span style="color: ${profitLossColor}; font-size: 0.9em;">
              ${profitLossSymbol} ${profitLossText}
            </span>
            <small style="display: block; color: #7f8c8d; font-size: 0.8em;">
              Last updated: ${new Date().toLocaleTimeString()}
            </small>
          `;
          
          priceElement.innerHTML = newContent;
          
          // 更新盈亏显示
          const profitLossElement = document.getElementById(`profit-loss-${stock.symbol}`);
          if (profitLossElement) {
            const profitLossAmount = currentPrice - stock.costPrice;
            const profitLossAmountText = profitLossAmount >= 0 ? `+$${profitLossAmount.toFixed(2)}` : `-$${Math.abs(profitLossAmount).toFixed(2)}`;
            profitLossElement.innerHTML = `P&L: ${profitLossAmountText} (${profitLossText})`;
            profitLossElement.style.color = profitLossColor;
          }
          
          // 更新股票项的样式类
          const stockItem = document.getElementById(`stock-${stock.symbol}`);
          if (stockItem) {
            stockItem.classList.remove('profit-positive', 'profit-negative', 'profit-neutral');
            if (profitLoss > 0) {
              stockItem.classList.add('profit-positive');
            } else if (profitLoss < 0) {
              stockItem.classList.add('profit-negative');
            } else {
              stockItem.classList.add('profit-neutral');
            }
          }
          
          console.log(`Updated price display for ${stock.symbol}: $${currentPrice.toFixed(2)} (P&L: ${profitLossText})`);
          
          // 添加价格变化动画
          priceElement.style.transition = 'all 0.3s ease';
          priceElement.style.transform = 'scale(1.05)';
          setTimeout(() => {
            priceElement.style.transform = 'scale(1)';
          }, 300);
        } else if (priceElement) {
          priceElement.innerHTML = '<span style="color: #f39c12;">Loading price...</span>';
          console.log(`Price element found but no valid price for ${stock.symbol}`);
        } else {
          console.log(`Price element not found for ${stock.symbol}`);
        }
      } catch (error) {
        console.error(`Failed to update price for ${stock.symbol}:`, error);
        const priceElement = document.getElementById(`current-price-${stock.symbol}`);
        if (priceElement) {
          priceElement.innerHTML = '<span style="color: #e74c3c;">Error loading price</span>';
        }
      }
    }
  });
}

// 监控股票的函数
function monitorStocks() {
  // Get saved monitored stocks
  chrome.storage.sync.get('monitoredStocks', function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    monitoredStocks.forEach(async (stock) => {
      const currentPrice = await fetchStockPrice(stock.symbol);
      // 使用成本价格作为基准计算盈亏百分比
      const profitLoss = ((currentPrice - stock.costPrice) / stock.costPrice) * 100;
      
      if (profitLoss >= stock.upperThreshold) {
        sendNotification(`${stock.symbol} profit ${profitLoss.toFixed(2)}% (above ${stock.upperThreshold}% threshold)`);
      } else if (profitLoss <= -stock.lowerThreshold) {
        sendNotification(`${stock.symbol} loss ${Math.abs(profitLoss).toFixed(2)}% (below -${stock.lowerThreshold}% threshold)`);
      }
    });
  });
}

// 获取股票价格
async function fetchStockPrice(symbol) {
  try {
    console.log(`Fetching stock price for ${symbol}...`);
    
    // 尝试多个API端点
    const apis = [
      {
        name: 'Yahoo Finance API',
        url: `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`,
        parser: (data) => {
          if (data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta) {
            return data.chart.result[0].meta.regularMarketPrice;
          }
          return null;
        }
      },
      {
        name: 'Yahoo Finance API (Alternative)',
        url: `https://query2.finance.yahoo.com/v8/finance/chart/${symbol}`,
        parser: (data) => {
          if (data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta) {
            return data.chart.result[0].meta.regularMarketPrice;
          }
          return null;
        }
      },
      {
        name: 'CORS Proxy Yahoo Finance',
        url: `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`)}`,
        parser: (data) => {
          if (data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta) {
            return data.chart.result[0].meta.regularMarketPrice;
          }
          return null;
        }
      }
    ];

    for (const api of apis) {
      try {
        console.log(`Trying ${api.name}...`);
        const response = await fetch(api.url);
        
        if (!response.ok) {
          console.warn(`${api.name} failed with status: ${response.status}`);
          continue;
        }
        
    const data = await response.json();
        const price = api.parser(data);
        
        if (price && !isNaN(price) && price > 0) {
          console.log(`Successfully fetched price for ${symbol}: $${price}`);
          return price;
        }
      } catch (error) {
        console.warn(`${api.name} failed:`, error.message);
        continue;
      }
    }
    
    // 如果所有API都失败，返回模拟价格
    console.warn(`All APIs failed for ${symbol}, using mock price`);
    return getMockStockPrice(symbol);
    
  } catch (error) {
    console.error('Failed to fetch stock price:', error);
    return getMockStockPrice(symbol);
  }
}

// 获取模拟股票价格（用于演示）
function getMockStockPrice(symbol) {
  const mockPrices = {
    'AAPL': 175.50,
    'GOOGL': 140.25,
    'MSFT': 380.75,
    'AMZN': 155.80,
    'TSLA': 245.30,
    'META': 320.45,
    'NVDA': 425.60,
    'NFLX': 485.20,
    'SPY': 450.75,
    'QQQ': 375.40,
    '^GSPC': 4500.25,
    '^DJI': 34500.50,
    '^IXIC': 14200.75
  };
  
  // 如果找到模拟价格，返回它
  if (mockPrices[symbol.toUpperCase()]) {
    return mockPrices[symbol.toUpperCase()];
  }
  
  // 否则返回一个基于符号的随机价格
  const basePrice = 100 + (symbol.length * 15);
  const variation = (Math.random() - 0.5) * 20;
  return Math.round((basePrice + variation) * 100) / 100;
}

// 发送通知
function sendNotification(message) {
  chrome.runtime.sendMessage({ type: 'stockAlert', message: message });
}

/**
 * 纪律落账成功后自动加入价格监控
 * Free 仍受 3 只总上限；已存在则更新成本。先落库再异步拉行情。
 * @param {{ symbol: string, price?: number|null, direction?: string }} trade
 */
async function ensureStockMonitoredFromDiscipline(trade) {
  const symbol = String(trade.symbol || '').trim().toUpperCase();
  if (!symbol) return { added: false, reason: 'empty' };

  const costFromTrade = trade.price != null && trade.price !== '' && !isNaN(Number(trade.price))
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
    // 兜底：license.js 未加载时仍强制 Free 上限 3
    const limit = (typeof LICENSE_FREE_MONITOR_LIMIT === 'number') ? LICENSE_FREE_MONITOR_LIMIT : 3;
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
    const existing = monitoredStocks.find((s) => s.symbol === symbol);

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

    const gate = await assertMonitorQuota(monitoredStocks.length);
    if (!gate.ok) {
      return { added: false, reason: 'quota', message: gate.message };
    }

    const costPrice = (costFromTrade != null && costFromTrade > 0) ? costFromTrade : 1;
    monitoredStocks.push({
      symbol,
      costPrice,
      upperThreshold: 5,
      lowerThreshold: 5,
      currentPrice: costPrice,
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
          const row = list.find((s) => s.symbol === symbol);
          if (!row) return;
          row.currentPrice = fetched;
          if (!row.costPrice || row.costPrice === 1) {
            if (costFromTrade != null && costFromTrade > 0) row.costPrice = costFromTrade;
            else row.costPrice = fetched;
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
    return { added: false, reason: 'error', message: String(err && err.message || err) };
  }
}

if (typeof window !== 'undefined') {
  window.ensureStockMonitoredFromDiscipline = ensureStockMonitoredFromDiscipline;
}

// 添加股票监控的函数
async function addStockMonitor() {
  const symbol = document.getElementById('stock-symbol').value.trim().toUpperCase();
  const costPrice = parseFloat(document.getElementById('cost-price').value);
  const upperThreshold = parseFloat(document.getElementById('upper-threshold').value);
  const lowerThreshold = parseFloat(document.getElementById('lower-threshold').value);

  if (!symbol) {
    alert('请输入股票代码（如 AAPL）');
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

  chrome.storage.sync.get('monitoredStocks', async function(data) {
    try {
      const monitoredStocks = data.monitoredStocks || [];

      const existingStock = monitoredStocks.find(stock => stock.symbol === symbol);
      if (existingStock) {
        alert(`${symbol} 已在监控列表中`);
        return;
      }

      // Free 上限：优先走 license 校验，缺失时兜底 3 只
      let gate = null;
      if (typeof canAddMonitoredStock === 'function') {
        gate = await canAddMonitoredStock(monitoredStocks.length);
      } else {
        const limit = (typeof LICENSE_FREE_MONITOR_LIMIT === 'number') ? LICENSE_FREE_MONITOR_LIMIT : 3;
        gate = monitoredStocks.length >= limit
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
        const newStock = {
          symbol,
          costPrice,
          upperThreshold,
          lowerThreshold,
          currentPrice,
          addedDate: new Date().toISOString()
        };

        monitoredStocks.push(newStock);

        chrome.storage.sync.set({ monitoredStocks: monitoredStocks }, function() {
          updateMonitoredStocksList();
          if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
          const profitLoss = ((currentPrice - costPrice) / costPrice) * 100;
          const profitLossText = profitLoss >= 0 ? `+${profitLoss.toFixed(2)}%` : `${profitLoss.toFixed(2)}%`;
          alert(`已添加 ${symbol}\n成本 $${costPrice.toFixed(2)} · 现价 $${currentPrice.toFixed(2)} · ${profitLossText}`);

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

// 更新监控股票列表
function updateMonitoredStocksList() {
  chrome.storage.sync.get('monitoredStocks', function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    const ul = document.getElementById('monitored-stocks');
    ul.innerHTML = '';
    
    if (monitoredStocks.length === 0) {
      const li = document.createElement('li');
      li.textContent = '暂无监控。可手动添加，或执行落账后自动加入。';
      li.style.fontStyle = 'italic';
      li.style.color = '#666';
      ul.appendChild(li);
      if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
      return;
    }
    
    monitoredStocks.forEach((stock, index) => {
      const li = document.createElement('li');
      li.id = `stock-${stock.symbol}`;
      li.className = 'stock-item';
      li.style.marginBottom = '8px';
      li.style.padding = '8px';
      li.style.border = '1px solid #ddd';
      li.style.borderRadius = '4px';
      li.style.backgroundColor = '#f9f9f9';
      
      const stockInfo = document.createElement('div');
      stockInfo.innerHTML = `
        <strong>${stock.symbol}</strong> - Cost Price: $${stock.costPrice ? stock.costPrice.toFixed(2) : 'N/A'}<br>
        <span id="current-price-${stock.symbol}" style="font-weight: bold; color: #2c3e50;">Loading...</span><br>
        <span id="profit-loss-${stock.symbol}" style="font-weight: bold;">P&L: Calculating...</span><br>
        Upper: ${stock.upperThreshold}% | Lower: ${stock.lowerThreshold}%<br>
        <small>Added: ${stock.addedDate ? new Date(stock.addedDate).toLocaleDateString() : 'Unknown'}</small>
      `;
      
      const removeButton = document.createElement('button');
      removeButton.textContent = 'Remove';
      removeButton.style.marginLeft = '10px';
      removeButton.style.padding = '4px 8px';
      removeButton.style.fontSize = '12px';
      removeButton.style.backgroundColor = '#ff4444';
      removeButton.style.color = 'white';
      removeButton.style.border = 'none';
      removeButton.style.borderRadius = '3px';
      removeButton.style.cursor = 'pointer';
      
      removeButton.addEventListener('click', function() {
        removeStockMonitor(index);
      });
      
      li.appendChild(stockInfo);
      li.appendChild(removeButton);
      ul.appendChild(li);
    });
    
    // 股票列表更新后，立即更新价格显示
    setTimeout(() => {
      updateRealTimeStockPrices();
    }, 100);
    if (typeof refreshLicenseUi === 'function') refreshLicenseUi();
  });
}

// 移除股票监控
function removeStockMonitor(index) {
  chrome.storage.sync.get('monitoredStocks', function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    const removedStock = monitoredStocks[index];
    
    if (confirm(`Are you sure you want to remove ${removedStock.symbol} from monitoring?`)) {
      monitoredStocks.splice(index, 1);
      chrome.storage.sync.set({ monitoredStocks: monitoredStocks }, function() {
        updateMonitoredStocksList();
        alert(`${removedStock.symbol} has been removed from monitoring.`);
      });
    }
  });
}

// Market alerts
async function checkMarketAlerts(force = false) {
  const alertsList = document.getElementById('market-alerts');
  if (alertsList) alertsList.innerHTML = '';

  const API_KEY = 'YHIYFNYJQ9FB28B4';

  // Constants for rate limiting/backoff
  const ALERT_DEFAULT_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
  const ALERT_OPEN_MIN_INTERVAL_MS = 2 * 60 * 1000;    // 2 minutes when market open
  const ALERT_INITIAL_BACKOFF_MS = 60 * 1000;          // 1 minute
  const ALERT_MAX_BACKOFF_MS = 60 * 60 * 1000;         // 1 hour
  const JITTER_MS = 1000;                              // up to 1s jitter

  // Promisified storage helpers
  const storageGet = (keys) => new Promise(resolve => chrome.storage.local.get(keys, resolve));
  const storageSet = (obj) => new Promise(resolve => chrome.storage.local.set(obj, resolve));

  try {
    const now = Date.now();
    const stored = await storageGet(['marketAlertState']);
    const state = stored.marketAlertState || { lastFetch: 0, backoffMs: 0, lastResponse: null };

    // Choose base interval depending on market open state
    const baseMinInterval = isMarketOpen() ? ALERT_OPEN_MIN_INTERVAL_MS : ALERT_DEFAULT_MIN_INTERVAL_MS;

    // Effective wait includes current backoff
    const effectiveInterval = baseMinInterval + (state.backoffMs || 0);

    // Skip fetch if last fetch was recent, unless forced
    if (!force && (now - state.lastFetch) < effectiveInterval) {
      console.log(`Skipping market alerts fetch (within interval). Next allowed in ${Math.round((effectiveInterval - (now - state.lastFetch))/1000)}s`);
      // If we have cached response, show it as fallback
      if (state.lastResponse) renderAlerts(state.lastResponse, alertsList);
      return;
    }

    // Build request (adjust to your endpoint as needed)
    const url = `https://www.alphavantage.co/query?function=NEWS_SENTIMENT&apikey=${API_KEY}`;

    // Timeout fetch pattern
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeout);

    if (res.status === 429) {
      // Rate limited -> increase backoff exponentially with jitter
      const newBackoff = Math.min((state.backoffMs || ALERT_INITIAL_BACKOFF_MS) * 2, ALERT_MAX_BACKOFF_MS) + Math.floor(Math.random() * JITTER_MS);
      const newState = { ...state, backoffMs: newBackoff, lastFetch: now };
      await storageSet({ marketAlertState: newState });
      console.warn('Rate limited by market alerts API. Backing off for', Math.round(newBackoff / 1000), 's');
      // show cached data or a friendly message
      if (state.lastResponse) {
        renderAlerts(state.lastResponse, alertsList);
        addAlertNote(alertsList, `API rate limit reached — using cached alerts. Next attempt in ~${Math.round(newBackoff/1000)}s`);
      } else {
        addAlertNote(alertsList, 'Unable to fetch market alerts: API rate limit reached. Will retry later.');
      }
      return;
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const json = await res.json();

    // Successful fetch -> reset backoff, store response and timestamp
    const successState = { lastFetch: now, backoffMs: 0, lastResponse: json };
    await storageSet({ marketAlertState: successState });

    renderAlerts(json, alertsList);

  } catch (error) {
    console.error('Unable to fetch market alerts:', error);

    // On error increase backoff slightly to avoid tight retry loops
    const stored = await storageGet(['marketAlertState']);
    const state = stored.marketAlertState || { lastFetch: 0, backoffMs: 0, lastResponse: null };
    const newBackoff = Math.min((state.backoffMs || ALERT_INITIAL_BACKOFF_MS) * 1.5 + Math.floor(Math.random() * JITTER_MS), ALERT_MAX_BACKOFF_MS);
    await storageSet({ marketAlertState: { ...state, backoffMs: newBackoff, lastFetch: Date.now() } });

    // Fallback to cached response if any
    if (state.lastResponse) {
      renderAlerts(state.lastResponse, alertsList);
      addAlertNote(alertsList, `Failed to refresh alerts — showing cached items. Next attempt in ~${Math.round(newBackoff/1000)}s`);
    } else {
      addAlertNote(alertsList, 'Unable to fetch market alerts due to network/API error. Will retry later.');
    }
  }

  // Helper to render alerts into the list element
  function renderAlerts(data, container) {
    try {
      // Adapt rendering to the actual API response shape
      const items = Array.isArray(data.items) ? data.items : (data.feed || []);
      if (!items || items.length === 0) {
        addAlertNote(container, 'No market alerts available.');
        return;
      }
      items.slice(0, 10).forEach(item => {
        const li = document.createElement('li');
        const title = item.title || item.headline || item.title_text || '';
        const source = item.source || item.source_name || '';
        const time = item.time_published || item.published_at || '';
        li.textContent = `${title} ${source ? '['+source+']' : ''} ${time ? '('+time+')' : ''}`;
        container.appendChild(li);
      });
    } catch (e) {
      console.warn('Failed to render alerts', e);
      addAlertNote(container, 'Failed to render alerts.');
    }
  }

  // Small helper to add a single-note li
  function addAlertNote(container, text) {
    if (!container) return;
    const note = document.createElement('li');
    note.style.opacity = '0.9';
    note.style.fontStyle = 'italic';
    note.textContent = text;
    container.appendChild(note);
  }
}

// 智能财务回复系统
function intelligentFinanceResponse(userInput) {
  const lower = userInput.toLowerCase();
  
  // 扩展的财务知识库
  const knowledgeBase = {
    // 基础投资概念
    "stock": "A stock represents ownership in a company. It may provide capital gains and dividends but carries market risk. 💡 Tip: Research company fundamentals before investing and diversify your portfolio.",
    "fund": "A fund pools money to invest in assets like stocks and bonds, offering diversification but charging fees. 💡 Tip: Choose low-cost index funds for long-term investing.",
    "bond": "A bond is a fixed-income instrument. You lend money to the issuer and receive interest and principal back. 💡 Tip: Suitable for conservative investors, but watch for credit risk.",
    "etf": "An ETF is an exchange-traded fund that tracks an index or basket of assets and trades like a stock. 💡 Tip: Low fees, good liquidity, ideal for long-term investing.",
    "mutual fund": "A mutual fund pools money from many investors to buy securities. 💡 Tip: Compare expense ratios and historical performance before investing.",
    
    // 主要股票代码识别
    "aapl": "Apple Inc. (AAPL) - Technology giant known for iPhone, iPad, Mac, and services. 💡 Tip: Consider Apple's ecosystem strength, services growth, and innovation pipeline when evaluating.",
    "googl": "Alphabet Inc. (GOOGL) - Google's parent company, dominant in search, cloud, and AI. 💡 Tip: Watch for AI developments, cloud growth, and regulatory challenges.",
    "msft": "Microsoft Corporation (MSFT) - Software leader with Azure cloud, Office, and gaming. 💡 Tip: Focus on cloud transformation, AI integration, and enterprise adoption.",
    "amzn": "Amazon.com Inc. (AMZN) - E-commerce and cloud computing leader. 💡 Tip: Consider AWS growth, retail margins, and international expansion.",
    "tsla": "Tesla Inc. (TSLA) - Electric vehicle and clean energy company. 💡 Tip: Monitor EV adoption, energy storage growth, and autonomous driving progress.",
    "meta": "Meta Platforms Inc. (META) - Social media and VR/AR company. 💡 Tip: Watch for metaverse investments, advertising trends, and user engagement.",
    "nvda": "NVIDIA Corporation (NVDA) - Graphics and AI chip leader. 💡 Tip: Focus on AI demand, data center growth, and gaming market trends.",
    "nflx": "Netflix Inc. (NFLX) - Streaming entertainment platform. 💡 Tip: Monitor subscriber growth, content spending, and competition in streaming.",
    "spy": "SPDR S&P 500 ETF (SPY) - Tracks the S&P 500 index. 💡 Tip: Low-cost way to invest in the entire US stock market.",
    "qqq": "Invesco QQQ Trust (QQQ) - Tracks the NASDAQ-100 index. 💡 Tip: Tech-heavy ETF for exposure to major technology companies.",
    "^gspc": "S&P 500 Index (^GSPC) - Broad market index of 500 large US companies. 💡 Tip: Consider as a benchmark for overall market performance.",
    "^dji": "Dow Jones Industrial Average (^DJI) - Price-weighted index of 30 large US companies. 💡 Tip: One of the oldest and most watched market indicators.",
    "^ixic": "NASDAQ Composite (^IXIC) - Technology-heavy index of all NASDAQ stocks. 💡 Tip: Good indicator of tech sector performance.",
    "brk": "Berkshire Hathaway (BRK.A/BRK.B) - Warren Buffett's conglomerate. 💡 Tip: Consider the company's diverse holdings and value investing approach.",
    "jpm": "JPMorgan Chase (JPM) - Largest US bank. 💡 Tip: Monitor interest rate environment and loan growth.",
    "j&j": "Johnson & Johnson (JNJ) - Healthcare and consumer goods company. 💡 Tip: Consider dividend history and healthcare trends.",
    "pg": "Procter & Gamble (PG) - Consumer goods company. 💡 Tip: Stable dividend payer, watch for consumer spending trends.",
    "ko": "Coca-Cola (KO) - Beverage company. 💡 Tip: Global brand strength and dividend consistency.",
    "wmt": "Walmart (WMT) - Retail giant. 💡 Tip: Monitor e-commerce growth and consumer spending patterns.",
    "v": "Visa (V) - Payment processing company. 💡 Tip: Beneficiary of digital payment trends and global commerce growth.",
    "ma": "Mastercard (MA) - Payment processing company. 💡 Tip: Similar to Visa, benefits from cashless society trends.",
    "dis": "Disney (DIS) - Entertainment and media company. 💡 Tip: Watch streaming growth, theme park recovery, and content investments.",
    "adbe": "Adobe (ADBE) - Software company. 💡 Tip: Monitor creative software demand and digital transformation trends.",
    "crm": "Salesforce (CRM) - Customer relationship management software. 💡 Tip: Watch for enterprise software adoption and cloud growth.",
    "orcl": "Oracle (ORCL) - Database and cloud company. 💡 Tip: Monitor cloud migration trends and enterprise software demand.",
    "intc": "Intel (INTC) - Semiconductor company. 💡 Tip: Watch for manufacturing capacity and competition in chip market.",
    "amd": "Advanced Micro Devices (AMD) - Semiconductor company. 💡 Tip: Monitor data center and gaming chip demand.",
    "pypl": "PayPal (PYPL) - Digital payments company. 💡 Tip: Watch for e-commerce growth and digital wallet adoption.",
    
    // 市场概念
    "bull market": "A bull market is a prolonged period of rising prices and strong investor confidence. 💡 Tip: Stay rational, avoid over-optimism, and rebalance regularly.",
    "bear market": "A bear market is a prolonged period of falling prices, often tied to economic slowdowns. 💡 Tip: Stay calm, consider buying quality assets at lower prices.",
    "volatility": "Volatility measures price fluctuation. 💡 Tip: High volatility means higher risk - adjust your strategy accordingly.",
    "market cap": "Market capitalization is the total value of a company's shares. 💡 Tip: Large-cap stocks are generally more stable, small-caps offer higher growth potential.",
    
    // 经济指标
    "interest rate": "Interest rate is the cost of borrowing. It influences the economy and markets broadly. 💡 Tip: Watch central bank policies - rising rates typically hurt bonds.",
    "inflation": "Inflation is a sustained increase in price levels, reducing purchasing power. 💡 Tip: Seek returns above inflation rate, consider inflation-protected investments.",
    "gdp": "GDP measures total economic output. 💡 Tip: GDP growth usually benefits stocks, but focus on quality, not just quantity.",
    "unemployment": "Unemployment rate indicates economic health. 💡 Tip: Low unemployment often leads to higher wages and inflation.",
    
    // 投资策略
    "diversification": "Diversification spreads investments across assets and sectors to reduce overall risk. 💡 Tip: Don't put all your eggs in one basket.",
    "rebalancing": "Rebalancing adjusts your portfolio periodically to maintain target asset allocation. 💡 Tip: Review quarterly or annually.",
    "dollar cost averaging": "DCA invests fixed amounts regularly regardless of market conditions. 💡 Tip: Reduces timing risk, ideal for long-term investors.",
    "value investing": "Value investing focuses on undervalued stocks with strong fundamentals. 💡 Tip: Requires patience and thorough analysis.",
    "growth investing": "Growth investing targets companies with above-average growth potential. 💡 Tip: Higher risk but potentially higher returns.",
    
    // 财务比率
    "p/e ratio": "Price-to-earnings ratio compares stock price to earnings per share. 💡 Tip: Low P/E may indicate undervaluation, but consider industry context.",
    "debt to equity": "Debt-to-equity ratio measures financial leverage. 💡 Tip: Lower ratios are generally safer, but compare within industry standards.",
    "roe": "Return on equity measures company profitability. 💡 Tip: High ROE indicates efficient capital usage.",
    "current ratio": "Current ratio measures short-term liquidity. 💡 Tip: Above 1.0 is generally healthy, but varies by industry.",
    
    // 风险管理
    "risk management": "Risk management involves identifying and mitigating investment risks. 💡 Tip: Know your risk tolerance and diversify accordingly.",
    "stop loss": "Stop loss is a preset sell price to limit losses. 💡 Tip: Set reasonable stop-loss levels to avoid emotional decisions.",
    "portfolio": "A portfolio is your collection of investments. 💡 Tip: Review and adjust regularly to meet your investment goals.",
    "asset allocation": "Asset allocation distributes investments across different asset classes. 💡 Tip: Balance risk and return based on your age and goals.",
    
    // 常见问题
    "how to invest": "Investment steps: 1) Set goals 2) Assess risk tolerance 3) Choose investment vehicles 4) Diversify 5) Review regularly. 💡 Tip: Start small and keep learning.",
    "when to buy": "Buy when: 1) Market is down 2) Quality companies are undervalued 3) Regular dollar-cost averaging. 💡 Tip: Don't try to time the market - invest consistently.",
    "when to sell": "Sell when: 1) Investment goals are met 2) Fundamentals deteriorate 3) You need the money. 💡 Tip: Avoid panic selling - stay rational.",
    "how much to invest": "Invest what you can afford to lose. 💡 Tip: Follow the 50/30/20 rule: 50% needs, 30% wants, 20% savings/investments.",
    "where to invest": "Consider: 1) Your risk tolerance 2) Investment timeline 3) Diversification needs. 💡 Tip: Start with low-cost index funds.",
    
    // 投资工具
    "index fund": "An index fund tracks a market index. 💡 Tip: Low fees, broad diversification, ideal for beginners.",
    "dividend": "Dividends are company profit distributions to shareholders. 💡 Tip: Look for companies with consistent dividend growth.",
    "capital gains": "Capital gains are profits from selling investments. 💡 Tip: Hold investments over a year for lower tax rates.",
    "compound interest": "Compound interest earns returns on previous returns. 💡 Tip: Start early - time is your greatest asset in investing.",
    
    // 市场分析
    "technical analysis": "Technical analysis studies price patterns and trends. 💡 Tip: Use with fundamental analysis for better decisions.",
    "fundamental analysis": "Fundamental analysis evaluates company financials and business prospects. 💡 Tip: Focus on long-term value, not short-term noise.",
    "market timing": "Market timing attempts to predict price movements. 💡 Tip: Very difficult - focus on time in market, not timing the market.",
    
    // 税务相关
    "tax loss harvesting": "Tax loss harvesting sells losing investments to offset gains. 💡 Tip: Can reduce tax burden but don't let taxes drive all decisions.",
    "roth ira": "Roth IRA offers tax-free growth and withdrawals. 💡 Tip: Great for young investors with lower current tax rates.",
    "401k": "401(k) is an employer-sponsored retirement plan. 💡 Tip: Contribute at least enough to get employer match.",
    
    // 加密货币
    "cryptocurrency": "Cryptocurrency is digital currency using blockchain technology. 💡 Tip: Highly volatile - only invest what you can afford to lose.",
    "bitcoin": "Bitcoin is the first and largest cryptocurrency. 💡 Tip: Consider it a high-risk, high-reward speculative investment.",
    "blockchain": "Blockchain is the technology behind cryptocurrencies. 💡 Tip: Has applications beyond crypto - research before investing."
  };
  
  // 智能匹配算法
  for (const [keyword, response] of Object.entries(knowledgeBase)) {
    if (lower.includes(keyword)) {
      return response;
    }
  }
  
  // 模糊匹配
  const fuzzyMatches = {
    "invest": "Investment involves putting money into assets to generate returns. 💡 Tip: Start with education, then small amounts, and diversify your portfolio.",
    "money": "Money management is crucial for financial success. 💡 Tip: Budget, save, invest, and avoid unnecessary debt.",
    "save": "Saving is setting aside money for future use. 💡 Tip: Pay yourself first - automate savings before spending.",
    "budget": "A budget tracks income and expenses. 💡 Tip: Use the 50/30/20 rule and review monthly.",
    "retirement": "Retirement planning ensures financial security in later years. 💡 Tip: Start early, maximize employer matches, and consider tax-advantaged accounts.",
    "debt": "Debt management is crucial for financial health. 💡 Tip: Pay high-interest debt first, avoid unnecessary borrowing.",
    "credit": "Credit affects your ability to borrow money. 💡 Tip: Pay bills on time, keep credit utilization low, and monitor your credit report.",
    "insurance": "Insurance protects against financial losses. 💡 Tip: Get adequate coverage for health, life, and property.",
    "real estate": "Real estate can be a good investment. 💡 Tip: Consider location, market trends, and your ability to manage property.",
    "gold": "Gold is often seen as a hedge against inflation. 💡 Tip: Consider as a small part of a diversified portfolio.",
    "emergency fund": "An emergency fund covers unexpected expenses. 💡 Tip: Aim for 3-6 months of expenses in a high-yield savings account."
  };
  
  for (const [keyword, response] of Object.entries(fuzzyMatches)) {
    if (lower.includes(keyword)) {
      return response;
    }
  }
  
  // 股票代码特殊处理
  const stockSymbols = [
    'aapl', 'googl', 'msft', 'amzn', 'tsla', 'meta', 'nvda', 'nflx', 
    'spy', 'qqq', '^gspc', '^dji', '^ixic', 'brk', 'jpm', 'jnj', 'pg', 
    'ko', 'wmt', 'v', 'ma', 'dis', 'adbe', 'crm', 'orcl', 'intc', 'amd', 'pypl'
  ];
  const isStockSymbol = stockSymbols.some(symbol => lower === symbol || lower.includes(symbol));
  
  if (isStockSymbol) {
    // 如果是股票代码，提供股票相关信息
    const stockInfo = knowledgeBase[lower] || knowledgeBase[lower.replace(/[^a-z]/g, '')];
    if (stockInfo) {
      return stockInfo;
    }
    
    // 通用股票代码回复
    return `You're asking about a stock symbol! 💡 Stock symbols represent publicly traded companies. To research any stock, consider: 1) Company fundamentals (revenue, earnings, debt) 2) Industry trends and competition 3) Management quality and strategy 4) Valuation metrics (P/E ratio, growth rate) 5) Market conditions and economic factors. Remember: Always do your own research and consider your risk tolerance before investing.`;
  }
  
  // 问题类型分析
  if (lower.includes("what") || lower.includes("define") || lower.includes("meaning")) {
    return "That's a great financial question! 💡 While I can't provide specific investment advice, I recommend: 1) Consulting a professional financial advisor 2) Reading financial education books 3) Following reputable financial news 4) Starting with small investments to learn. Remember: All investments carry risk.";
  }
  
  if (lower.includes("how") || lower.includes("should i") || lower.includes("advice")) {
    return "For investment guidance, consider: 1) Your risk tolerance and timeline 2) Diversification across asset classes 3) Low-cost investment options 4) Regular portfolio reviews. 💡 Always consult a licensed financial advisor for personalized advice.";
  }
  
  if (lower.includes("when") || lower.includes("timing") || lower.includes("best time")) {
    return "Market timing is extremely difficult. Instead, focus on: 1) Time in the market, not timing the market 2) Dollar-cost averaging 3) Long-term investment horizon 4) Staying disciplined during market volatility. 💡 Remember: Consistency beats perfection.";
  }
  
  if (lower.includes("why") || lower.includes("reason") || lower.includes("cause")) {
    return "Understanding the 'why' behind financial decisions is crucial. Consider: 1) Economic factors 2) Market psychology 3) Company fundamentals 4) Global events. 💡 Always do your own research and consult professionals.";
  }
  
  if (lower.includes("price") || lower.includes("value") || lower.includes("worth") || lower.includes("expensive") || lower.includes("cheap")) {
    return "Valuation analysis involves: 1) Examining company fundamentals 2) Comparing to industry peers 3) Considering market conditions 4) Using multiple valuation methods. 💡 Remember: Price and value are different concepts.";
  }
  
  if (lower.includes("market") || lower.includes("trend") || lower.includes("forecast") || lower.includes("prediction")) {
    return "Market analysis requires: 1) Understanding economic indicators 2) Following industry trends 3) Monitoring company performance 4) Staying informed about policy changes. 💡 Tip: Don't follow the crowd blindly - think independently.";
  }
  
  if (lower.includes("risk") || lower.includes("safe") || lower.includes("dangerous") || lower.includes("lose")) {
    return "Risk management is essential: 1) Understand your risk tolerance 2) Diversify your investments 3) Set appropriate asset allocation 4) Have an emergency fund. 💡 Remember: Higher potential returns usually mean higher risk.";
  }
  
  // 默认回复
  return "Thank you for your financial question! 💡 While I can't provide specific investment advice, I recommend: 1) Consulting a licensed financial advisor 2) Continuing your financial education 3) Staying informed about market developments 4) Developing a personalized investment strategy. Remember: All investments carry risk, and past performance doesn't guarantee future results.";
}

// Fallback responses in English
function fallbackResponse(userInput) {
  const responses = {
    "stock": "A stock represents ownership in a company. It may provide capital gains and dividends but carries market risk.",
    "fund": "A fund pools money to invest in assets like stocks and bonds, offering diversification but charging fees.",
    "bond": "A bond is a fixed-income instrument. You lend money to the issuer and receive interest and principal back.",
    "interest": "Interest rate is the cost of borrowing. It influences the economy and markets broadly.",
    "inflation": "Inflation is a sustained increase in price levels, reducing purchasing power. Aim for returns above inflation.",
    "diversification": "Diversification spreads investments across assets and sectors to reduce overall risk.",
    "p/e": "Price-to-earnings (P/E) ratio compares a stock's price to its earnings per share; context matters for interpretation.",
    "bull": "A bull market is a prolonged period of rising prices and strong investor confidence.",
    "bear": "A bear market is a prolonged period of falling prices, often tied to economic slowdowns.",
    "etf": "An ETF is an exchange-traded fund that tracks an index or basket of assets and trades like a stock."
  };

  const lower = userInput.toLowerCase();
  for (const [keyword, response] of Object.entries(responses)) {
    if (lower.includes(keyword)) {
      return response;
    }
  }

  return "Sorry, I can't answer that specific question right now. Try asking about basics like stocks, funds, or bonds. For professional advice, consult a licensed financial advisor.";
}

// 监听来自background script的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'updateRealTimePrices') {
    updateRealTimeStockPrices();
  } else if (request.type === 'checkStockThresholds') {
    monitorStocks();
  } else if (request.type === 'updateMarketStatus') {
    updateMarketStatus();
  }
  // crypto / news 已从产品面移除，忽略相关消息
});

// 加密货币配置
const cryptoConfig = {
  updateInterval: 15000,          // 默认更新间隔 15 秒
  activeHoursInterval: 10000,     // 活跃时段更新间隔 10 秒
  inactiveHoursInterval: 30000,   // 非活跃时段更新间隔 30 秒
  priceAlertThreshold: 1.0,       // 价格变化提醒阈值 1.0%
  isAutoUpdate: true,             // 自动更新开关
  lastPrices: {},                 // 上次价格记录
  lastUpdate: null,               // 上次更新时间
};

// 判断是否是加密货币活跃时段（UTC 0-8, 16-24 较活跃）
function isCryptoActiveHours() {
  const hour = new Date().getUTCHours();
  return (hour >= 0 && hour < 8) || hour >= 16;
}

// 获取当前应该使用的更新间隔
function getCryptoUpdateInterval() {
  return isCryptoActiveHours() ? 
    cryptoConfig.activeHoursInterval : 
    cryptoConfig.inactiveHoursInterval;
}

// 页面加载：仅保留价格监控（纪律模块由 discipline.js 自行初始化）
document.addEventListener('DOMContentLoaded', function() {
  if (typeof initLicenseUi === 'function') initLicenseUi();
  monitorStocks();
  updateMonitoredStocksList();
  updateMarketStatus();

  setTimeout(() => {
    updateRealTimeStockPrices();
  }, 1000);

  const addBtn = document.getElementById('add-stock');
  if (addBtn) addBtn.addEventListener('click', addStockMonitor);

  const refreshBtn = document.getElementById('refresh-prices');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function() {
      updateRealTimeStockPrices();
    });
  }
});

// 实时股票价格 — 每 30 秒
setInterval(() => {
  updateRealTimeStockPrices();
}, 30000);

// 阈值检查 — 每 5 分钟
setInterval(() => {
  monitorStocks();
}, 300000);

