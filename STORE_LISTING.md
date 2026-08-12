# Chrome 网上应用店 — 用本包替换旧插件

**包文件：** `dist/Finance-Discipline-Executor-1.7.3.zip`  
**控制台：** https://chrome.google.com/webstore/devconsole  

> 在**已有扩展条目**里上传新包 = 同一扩展 ID，老用户会收到更新，相当于「替换」。不要新建第二个扩展（除非你故意放弃旧 ID）。
> 若当前仍在审核中，「上传新软件包」可能灰掉，需等审核结束或取消审核后再传 **1.7.3**。

---

## 0. Pro 开通方式（当前）

扩展内**已移除**微信 / 支付宝收款码。用户通过联系作者开通：

- 邮箱：`mackliu007@gmail.com`
- 微信：扫码添加「阿星Mack」（扩展内二维码）

开通后由作者发激活码，用户在弹窗粘贴激活。

---

## 1. 隐私政策公网 URL（必填）

商店后台的「隐私权政策」必须是**公网 HTTPS 链接**，不能只写扩展内的 `privacy.html`。

仓库已在 Gitee：`mackliu007/US-Stock-Investment-Discipline-Monitoring`  

1. 把当前代码（含 `privacy.html`）推到 Gitee  
2. 隐私政策 URL 可用（任选可打开的一种）：
   - `https://gitee.com/mackliu007/US-Stock-Investment-Discipline-Monitoring/blob/master/privacy.html`
   - 或 Gitee Pages 绑定后的固定页  

推送示例（需你本机已登录 Gitee）：

```powershell
cd "C:\work\插件设计\Finance-News-Stock-Monitor"
git add privacy.html PRIVACY.md RELEASE.md manifest.json newtab.html newtab.js background.js license.js aiAssistant.js discipline.js disciplineEngine.js disciplineTime.js styles.css symbolSectorMap.json icon16.png icon48.png icon128.png assets tools/pack-release.ps1 .gitignore
git status
# 确认无 tools/gen-license 密钥泄露顾虑后再 commit / push（发码工具可不推仓库）
```

---

## 2. 在旧插件条目上替换包（操作步骤）

1. 打开 https://chrome.google.com/webstore/devconsole 并登录  
2. 点开**之前那个插件**（不要点「新增商品」）  
3. 左侧 **套餐（Package）** → **上传新软件包** → 选择  
   `C:\work\插件设计\Finance-News-Stock-Monitor\dist\Finance-Discipline-Executor-1.7.3.zip`  
4. 上传成功后核对版本号为 **1.7.3**  
5. 左侧 **商店资讯（Store listing）** 按下方文案更新  
6. 左侧 **隐私权措施（Privacy practices）**：
   - 勾选实际使用的权限与数据说明  
   - 填入隐私政策 URL  
   - 如实声明：本地存储、同步监控列表、Yahoo 行情、用户自备 Key 时请求 AI  
7. **宣传图片**：至少 1 张截图（建议 1280×800 或 640×400）；图标已用 128  
8. 右上角 **提交审核（Submit for review）**

审核通过后，旧安装会自动更新到新版（名称/功能会变成「美股纪律执行器」）。

---

## 3. 可粘贴的商店文案（中文）

**名称**  
美股纪律执行器

**简短说明**（建议 ≤132 字）  
本地美股交易纪律工作台：先计划、预检门禁再落账；Pro 主权益=自定义规则+长复盘（$7.9/月或$79/年）。非券商同步，不构成投资建议。

**详细说明**

```
美股纪律执行器帮你把「想交易」变成「按规则交易」。

【核心流程】
1. 先写交易计划
2. critical 预检门禁（冷静秒数 / 强制突破会记入复盘）
3. 再落账（本地手动记账，不是券商同步）

【Free】
· 计划 → 门禁 → 落账
· 固定规则模板 + 近 7 日复盘
· 价格监控最多 3 只（辅助提醒，非主卖点）
· 复盘助手：自备 API Key，每月有限次数 / 单模型

【Pro · $7.9/月 或 $79/年】
主权益：
· 自定义规则 + 规则模板生态（导出/导入/与作者共创）
· 30/90 日违规曲线、年度成绩单、强制突破标红、复制周报、月度拦截价值
服务：
· 开通/续费可附带规则共创与续费前月报
附赠：
· 助手不限次 + 多模型对比
· 监控不限只（辅助）
开通：联系作者（邮箱 mackliu007@gmail.com / 微信扫码「阿星Mack」）获取激活码后在扩展内激活

【注意】
· 本扩展会替换 Chrome 新标签页
· 行情来自公开接口，可能延迟或失败，可能使用缓存价
· 不构成投资建议；盈亏自负
· 离线激活为软授权，详见隐私政策
```

**类别**  
生产力 / 工具（或「财务」类若可选）

---

## 4. 权限说明（审核问卷可参考）

| 权限 / 主机 | 用途 |
|-------------|------|
| `storage` | 纪律账本、许可、API Key（本机）、监控列表 |
| `alarms` | 后台刷新行情与阈值提醒 |
| `notifications` | 涨跌阈值通知 |
| Yahoo `query1/2` | 股票现价 |
| DeepSeek / Gemini / OpenAI / Anthropic / xAI | 仅当用户配置 Key 并使用复盘助手 |

远程代码：无。  
用户数据出售：无。

---

## 5. 提交后

- 状态变为「正在审核」属正常，常见数小时～数个工作日  
- 若因「站外支付 / 单一用途 / 新标签页」被拒，按邮件改完再传新包即可（仍在同一条目）  
- 发码继续用本机：`node tools/gen-license.js 30`（勿打进用户 zip）
