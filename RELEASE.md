# 美股纪律执行器 — 发布打包清单（v1.7.3）

```powershell
powershell -ExecutionPolicy Bypass -File tools\pack-release.ps1
```

产物：`dist/Finance-Discipline-Executor-1.7.3.zip`

## 1.7.3：持仓再评估

1. **关闭计划仍持仓** → 确认 + 可选消息备注 → 写入「再评估」告警，并跳转告警页  
2. **模拟持仓「标记再评估」** → 可粘贴消息摘要 → 告警 + CTA：去复盘 / 重建计划 / 调仓落账 / AI 再评估三问  

不接自动新闻源；消息由用户粘贴，产品管纪律闭环。
