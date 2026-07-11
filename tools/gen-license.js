#!/usr/bin/env node
/**
 * 手动发码工具（收款确认后运行）
 *
 * 用法:
 *   node tools/gen-license.js           # 默认 30 天（对应 $7.9/月）
 *   node tools/gen-license.js 30        # 30 天
 *   node tools/gen-license.js 90        # 90 天（季付可自定）
 *   node tools/gen-license.js 30 3      # 一次生成 3 个码
 *
 * 续费：用户激活时按「码内剩余天数」叠加到当前 Pro 到期日（非简单取较晚到期日）。
 */

const crypto = require('crypto');

const LICENSE_SECRET = 'dx-discipline-executor-v1-manual-2026';
const LICENSE_PRODUCT = 'DX7';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function generateOne(days) {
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
  const checksum = sha256Hex(material).slice(0, 4).toUpperCase();
  const code = `${LICENSE_PRODUCT}-${ymd}-${nonce}-${checksum}`;
  return { code, expiresYmd: ymd, days: n };
}

const days = Number(process.argv[2]) || 30;
const count = Math.max(1, Number(process.argv[3]) || 1);

console.log(`生成 ${count} 个 Pro 激活码（有效 ${days} 天，产品 ${LICENSE_PRODUCT} / $7.9/月）\n`);
for (let i = 0; i < count; i++) {
  const item = generateOne(days);
  console.log(`${i + 1}. ${item.code}`);
  console.log(`   到期日: ${item.expiresYmd.slice(0, 4)}-${item.expiresYmd.slice(4, 6)}-${item.expiresYmd.slice(6, 8)}\n`);
}
