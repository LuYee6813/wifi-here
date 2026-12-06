#!/usr/bin/env node
// 檢查 data/stores.json 格式。用法：node scripts/validate-data.mjs [檔案路徑]
// 有錯誤時以代碼 1 結束（GitHub Action 會擋下這次推送）。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] || path.join(root, 'data', 'stores.json');

const errors = [];
const warnings = [];
const err = (where, msg) => errors.push(`${where}：${msg}`);
const warn = (where, msg) => warnings.push(`${where}：${msg}`);

let data;
try {
  data = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`✗ 讀不到或不是合法 JSON：${file}\n  ${e.message}`);
  process.exit(1);
}

const SECURITY = ['WPA', 'WEP', 'open'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const OSM = /^(node|way|relation)\/\d+$/;
const ids = new Set();

function checkWifi(where, wifi) {
  if (!Array.isArray(wifi) || wifi.length === 0) {
    err(where, 'wifi 必須是至少一筆的陣列');
    return;
  }
  wifi.forEach((w, i) => {
    const at = `${where}.wifi[${i}]`;
    if (typeof w.ssid !== 'string' || !w.ssid.trim()) err(at, 'ssid 不能空白');
    if (w.security && !SECURITY.includes(w.security)) err(at, `security 只能是 ${SECURITY.join(' / ')}`);
    const open = w.security === 'open';
    if (!open && (typeof w.password !== 'string' || !w.password)) {
      err(at, '沒有密碼的網路請把 security 設為 "open"');
    }
    if (open && w.password) warn(at, 'security 是 open 但有填 password，畫面會顯示「不用密碼」');
    if (typeof w.password === 'string' && w.password !== w.password.trim()) warn(at, '密碼前後有空白，確定嗎？');
  });
}

function checkCommon(where, item) {
  if (typeof item.id !== 'string' || !item.id.trim()) err(where, 'id 不能空白');
  else if (ids.has(item.id)) err(where, `id「${item.id}」重複`);
  else ids.add(item.id);
  if (typeof item.name !== 'string' || !item.name.trim()) err(where, 'name 不能空白');
  if (item.verified && !DATE.test(item.verified)) err(where, 'verified 要寫成 YYYY-MM-DD');
  if (!item.verified) warn(where, '建議填 verified（最後確認日期）');
  checkWifi(where, item.wifi);
}

if (data.version !== 1) err('根層', 'version 必須是 1');
if (!Array.isArray(data.stores)) err('根層', 'stores 必須是陣列');
if (data.brands && !Array.isArray(data.brands)) err('根層', 'brands 必須是陣列');

(data.stores || []).forEach((s, i) => {
  const where = `stores[${i}]${s?.name ? `（${s.name}）` : ''}`;
  checkCommon(where, s);
  if (!Number.isFinite(s.lat) || s.lat < -90 || s.lat > 90) err(where, 'lat 不是合法緯度');
  if (!Number.isFinite(s.lng) || s.lng < -180 || s.lng > 180) err(where, 'lng 不是合法經度');
  if (Number.isFinite(s.lat) && Number.isFinite(s.lng) && (s.lat < 21.8 || s.lat > 26.5 || s.lng < 118 || s.lng > 122.1)) {
    warn(where, '座標不在台灣範圍內，lat / lng 是不是寫反了？');
  }
  if (s.osm && !OSM.test(s.osm)) err(where, 'osm 要寫成 node/123、way/123 或 relation/123');
});

(data.brands || []).forEach((b, i) => {
  const where = `brands[${i}]${b?.name ? `（${b.name}）` : ''}`;
  checkCommon(where, b);
  const m = b.match || {};
  const has = m.wikidata || (Array.isArray(m.brand) && m.brand.length) || (Array.isArray(m.nameIncludes) && m.nameIncludes.length);
  if (!has) err(where, 'match 至少要有 wikidata、brand 或 nameIncludes 其中一個');
});

for (const w of warnings) console.warn(`! ${w}`);
for (const e of errors) console.error(`✗ ${e}`);
const count = `${(data.stores || []).length} 家店、${(data.brands || []).length} 個連鎖品牌`;
if (errors.length) {
  console.error(`\n${errors.length} 個錯誤（${count}）`);
  process.exit(1);
}
console.log(`✓ 格式正確（${count}${warnings.length ? `，${warnings.length} 個提醒` : ''}）`);
