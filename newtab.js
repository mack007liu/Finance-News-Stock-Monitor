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
  const response = await fetch('https://www.reutersagency.com/feed/?best-topics=business-finance&post_type=best');
  const text = await response.text();
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'text/xml');
  const items = xml.querySelectorAll('item');
  return Array.from(items).slice(0, 5).map(item => ({
    title: item.querySelector('title').textContent,
    link: item.querySelector('link').textContent
  }));
}

// 获取美联储利率决议
async function fetchFedDecision() {
  try {
    console.log('Fetching Fed decision...');
    const response = await fetch('https://api.stlouisfed.org/fred/series/observations?series_id=FEDFUNDS&api_key=b6f67dcd495e2c7d4ca78f14c5bb6e0a&sort_order=desc&limit=1&file_type=json');
    console.log('Response status:', response.status);
    const data = await response.json();
    console.log('Received data:', data);
    
    if (data && data.observations && data.observations.length > 0) {
      const latestRate = data.observations[0].value;
      return `Federal Funds Rate: ${latestRate}%`;
    } else {
      console.error('Unexpected FRED API response format:', data);
      return 'Unable to fetch the latest rate decision';
    }
  } catch (error) {
    console.error('Failed to fetch Federal Reserve rate decision:', error);
    return 'Unable to fetch the latest rate decision';
  }
}

// 获取美股相关新闻
async function fetchUSStockNews() {
  const response = await fetch('https://feeds.finance.yahoo.com/rss/2.0/headline?s=^GSPC&region=US&lang=en-US');
  const text = await response.text();
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'text/xml');
  const items = xml.querySelectorAll('item');
  return Array.from(items).slice(0, 5).map(item => ({
    title: item.querySelector('title').textContent,
    link: item.querySelector('link').textContent
  }));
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

// 监控股票的函数
function monitorStocks() {
  // Get saved monitored stocks
  chrome.storage.sync.get('monitoredStocks', function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    monitoredStocks.forEach(async (stock) => {
      const currentPrice = await fetchStockPrice(stock.symbol);
      const priceChange = ((currentPrice - stock.basePrice) / stock.basePrice) * 100;
      
      if (priceChange >= stock.upperThreshold) {
        sendNotification(`${stock.symbol} up ${priceChange.toFixed(2)}%`);
      } else if (priceChange <= -stock.lowerThreshold) {
        sendNotification(`${stock.symbol} down ${Math.abs(priceChange).toFixed(2)}%`);
      }
    });
  });
}

// 获取股票价格
async function fetchStockPrice(symbol) {
  try {
    const response = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}`);
    const data = await response.json();
    return data.chart.result[0].meta.regularMarketPrice;
  } catch (error) {
    console.error('Failed to fetch stock price:', error);
    return null;
  }
}

// 发送通知
function sendNotification(message) {
  chrome.runtime.sendMessage({ type: 'stockAlert', message: message });
}

// 添加股票监控的函数
function addStockMonitor() {
  const symbol = document.getElementById('stock-symbol').value;
  const upperThreshold = parseFloat(document.getElementById('upper-threshold').value);
  const lowerThreshold = parseFloat(document.getElementById('lower-threshold').value);

  if (symbol && !isNaN(upperThreshold) && !isNaN(lowerThreshold)) {
    chrome.storage.sync.get('monitoredStocks', async function(data) {
      const monitoredStocks = data.monitoredStocks || [];
      const basePrice = await fetchStockPrice(symbol);
      
      if (basePrice) {
        monitoredStocks.push({ symbol, upperThreshold, lowerThreshold, basePrice });
        chrome.storage.sync.set({ monitoredStocks: monitoredStocks }, function() {
          updateMonitoredStocksList();
        });
      } else {
        alert('Unable to fetch stock price. Please check the ticker symbol or your network connection.');
      }
    });
  } else {
    alert('Please enter a valid ticker and thresholds');
  }
}

// 更新监控股票列表
function updateMonitoredStocksList() {
  chrome.storage.sync.get('monitoredStocks', function(data) {
    const monitoredStocks = data.monitoredStocks || [];
    const ul = document.getElementById('monitored-stocks');
    ul.innerHTML = '';
    monitoredStocks.forEach(stock => {
      const li = document.createElement('li');
      li.textContent = `${stock.symbol} (Upper threshold: ${stock.upperThreshold}%, Lower threshold: ${stock.lowerThreshold}%)`;
      ul.appendChild(li);
    });
  });
}

// Investment rules array
const investmentRules = [
  "Diversify: Do not put all your eggs in one basket.",
  "Know your investments: Invest only in what you understand.",
  "Invest long-term: Be patient; avoid frequent trading.",
  "Manage risk: Set stop-loss levels to protect capital.",
  "Within your means: Do not invest with borrowed money.",
  "Rebalance regularly: Adjust your portfolio periodically.",
  "Focus on fundamentals: Do not try to time the market.",
  "Watch costs: Beware of excessive fees and commissions.",
  "Stay rational: Avoid chasing rallies and panic selling.",
  "Manage emotions: Do not be driven by fear or greed."
];

// Show all investment rules
function showAllInvestmentRules() {
  const rulesContainer = document.getElementById('investment-rules');
  rulesContainer.innerHTML = '<h2>Investment Rules & Principles</h2>';
  const ul = document.createElement('ul');
  investmentRules.forEach((rule, index) => {
    const li = document.createElement('li');
    li.textContent = rule;
    li.style.opacity = '0';
    li.style.transform = 'translateY(20px)';
    li.style.transition = 'opacity 0.5s, transform 0.5s';
    li.style.transitionDelay = `${index * 0.1}s`;
    ul.appendChild(li);
    setTimeout(() => {
      li.style.opacity = '1';
      li.style.transform = 'translateY(0)';
    }, 100);
  });
  rulesContainer.appendChild(ul);

  // Add daily reminder button
  const reminderButton = document.createElement('button');
  reminderButton.textContent = 'Set daily investment rule reminder';
  reminderButton.addEventListener('click', setDailyReminder);
  rulesContainer.appendChild(reminderButton);
}

// Set daily reminder
function setDailyReminder() {
  chrome.alarms.create('dailyInvestmentRule', {
    periodInMinutes: 24 * 60
  });
  alert('Daily investment rule reminder is set!');
}

// Market alerts
async function checkMarketAlerts() {
  const alertsList = document.getElementById('market-alerts');
  alertsList.innerHTML = '';

  const API_KEY = 'YHIYFNYJQ9FB28B4';

  try {
    console.log('Fetching S&P 500 data...');
    const spResponse = await fetch(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=SPY&apikey=${API_KEY}`);
    if (!spResponse.ok) {
      throw new Error(`HTTP error! status: ${spResponse.status}`);
    }
    const spData = await spResponse.json();
    console.log('S&P 500 data received:', spData);

    console.log('Fetching VIX data...');
    const vixResponse = await fetch(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=VIX&apikey=${API_KEY}`);
    if (!vixResponse.ok) {
      throw new Error(`HTTP error! status: ${vixResponse.status}`);
    }
    const vixData = await vixResponse.json();
    console.log('VIX data received:', vixData);

    if (spData.hasOwnProperty('Note') || vixData.hasOwnProperty('Note')) {
      throw new Error('API rate limit reached. Please try again later.');
    }

    if (spData['Global Quote'] && vixData['Global Quote']) {
      const spPrice = parseFloat(spData['Global Quote']['05. price']);
      const spChange = parseFloat(spData['Global Quote']['10. change percent'].replace('%', ''));
      const vixPrice = parseFloat(vixData['Global Quote']['05. price']);

      console.log('Parsed data:', { spPrice, spChange, vixPrice });

      let alertsAdded = false;

      if (!isNaN(spPrice) && !isNaN(spChange) && Math.abs(spChange) > 1) {
        const li = document.createElement('li');
        li.textContent = `S&P 500 ${spChange > 0 ? 'up' : 'down'} ${Math.abs(spChange).toFixed(2)}%`;
        li.className = spChange > 0 ? 'alert-up' : 'alert-down';
        alertsList.appendChild(li);
        alertsAdded = true;
      }

      if (!isNaN(vixPrice) && vixPrice > 30) {
        const li = document.createElement('li');
        li.textContent = `VIX reached ${vixPrice.toFixed(2)} — high market volatility`;
        li.className = 'alert-high';
        alertsList.appendChild(li);
        alertsAdded = true;
      }

      if (!alertsAdded) {
        const li = document.createElement('li');
        li.textContent = 'The market is calm with no major volatility';
        li.className = 'alert-normal';
        alertsList.appendChild(li);
      }
    } else {
      console.error('Unexpected API response format:', { spData, vixData });
      throw new Error('API rate limit reached');
    }
  } catch (error) {
    console.error('Failed to fetch market alerts:', error);
    const li = document.createElement('li');
    li.textContent = `Unable to fetch market alerts: ${error.message}`;
    li.className = 'alert-error';
    alertsList.appendChild(li);
  }
}

// Replace chat with Google Gemini API
async function chatWithFinanceGemini(userInput) {
  const API_KEY = 'YOUR_GEMINI_API_KEY';
  const API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent?key=' + encodeURIComponent(API_KEY);

  try {
    console.log('Sending request to Gemini API...');
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: `You are a professional English finance assistant. Answer clearly and concisely. Question: ${userInput}` }
            ]
          }
        ]
      })
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const data = await response.json();
    console.log('Received data from Gemini:', data);

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (text) {
      return text.trim();
    }
    console.error('Unexpected Gemini API response format:', data);
    throw new Error('Unexpected API response format');
  } catch (error) {
    console.error('AI chat failed:', error);
    return fallbackResponse(userInput);
  }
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

// 在页面加载时执行的函数
document.addEventListener('DOMContentLoaded', function() {
  fetchNews();
  monitorStocks();
  updateMonitoredStocksList();
  showAllInvestmentRules();
  checkMarketAlerts(); // 添加这行来初始化市场告警
  
  document.getElementById('add-stock').addEventListener('click', addStockMonitor);

  // Add chat box and send button
  const chatContainer = document.createElement('div');
  chatContainer.innerHTML = `
    <h2>Finance Assistant</h2>
    <div id="chat-messages"></div>
    <input type="text" id="chat-input" placeholder="Type your finance question...">
    <button id="send-chat">Send</button>
  `;
  document.body.appendChild(chatContainer);

  // Send message function
  async function sendMessage() {
    const input = document.getElementById('chat-input');
    const messagesContainer = document.getElementById('chat-messages');
    
    const userMessage = input.value.trim();
    if (userMessage) {
      messagesContainer.innerHTML += `<p><strong>You:</strong> ${userMessage}</p>`;
      input.value = '';

      const response = await chatWithFinanceGemini(userMessage);
      messagesContainer.innerHTML += `<p><strong>Assistant:</strong> ${response}</p>`;
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }
  }

  // Add event listener to send button
  document.getElementById('send-chat').addEventListener('click', sendMessage);

  // Add Enter key handler
  document.getElementById('chat-input').addEventListener('keypress', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendMessage();
    }
  });
});

// 定期刷新新闻和监控股票
setInterval(fetchNews, 3600000); // 每60分钟刷新一次新闻
setInterval(() => {
  monitorStocks();
  checkMarketAlerts(); // 添加这行来定期更新市场告警
}, 3600000); // 每60分钟检查一次股票价格和市场告警

