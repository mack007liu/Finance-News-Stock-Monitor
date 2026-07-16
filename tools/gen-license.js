/**
 * 手动发码工具（收款确认后运行；勿把本文件打进扩展运行时）
 *
 * 用法:
 *   node tools/gen-license.js           # 默认 30 天
 *   node tools/gen-license.js 30
 *   node tools/gen-license.js 90
 *   node tools/gen-license.js 365     # 年付约 365 天
 *   node tools/gen-license.js 30 3
 *
 * 续费：用户激活时按码内剩余天数叠加到当前 Pro 到期。
 * 校验位为 SHA256 前 8 位（兼容扩展内旧 4 位码）。
 * 定价参考：月付 $7.9 / 年付 $79（约省 2 个月）。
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
  const nonce = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
  const material = `${LICENSE_SECRET}|${LICENSE_PRODUCT}|${ymd}|${nonce}`;
  const checksum = sha256Hex(material).slice(0, 8).toUpperCase();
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
