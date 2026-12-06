import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  distanceMeters, formatDistance, normalizeName, namesMatch, buildOverpassQuery,
  parseOverpass, mergePlaces, matchBrand, wifiStatus, wifiQrString,
  deriveIssueUrl, buildReportUrl
} from '../js/core.js';

const origin = { lat: 25.0478, lng: 121.517 };

test('distanceMeters：台北車站到台北101 約 4.6 公里', () => {
  const d = distanceMeters(25.0478, 121.517, 25.0339, 121.5645);
  assert.ok(d > 4500 && d < 5100, String(d));
});

test('formatDistance', () => {
  assert.equal(formatDistance(37), '35 公尺');
  assert.equal(formatDistance(2), '5 公尺');
  assert.equal(formatDistance(1234), '1.2 公里');
});

test('normalizeName / namesMatch', () => {
  assert.equal(normalizeName('【範例】站前 咖啡'), '站前咖啡');
  assert.equal(normalizeName('ＳＴＡＲ  Cafe!'), 'starcafe');
  assert.ok(namesMatch('【範例】站前咖啡', '站前咖啡'));
  assert.ok(namesMatch('路易莎咖啡 館前店', '路易莎咖啡'));
  assert.ok(!namesMatch('A', 'A'));
  assert.ok(!namesMatch('站前咖啡', '北門書店'));
});

test('buildOverpassQuery 帶入座標與半徑', () => {
  const q = buildOverpassQuery(25.0478, 121.517, 200);
  assert.match(q, /around:200,25\.047800,121\.517000/);
  assert.match(q, /out center 200;/);
});

const fixture = {
  elements: [
    { type: 'node', id: 1, lat: 25.04765, lon: 121.51685, tags: { name: '站前咖啡', amenity: 'cafe' } },
    { type: 'way', id: 2, center: { lat: 25.048, lon: 121.5172 }, tags: { name: 'Free WiFi 麵店', 'name:zh': '有網麵店', amenity: 'restaurant', internet_access: 'wlan', 'internet_access:ssid': 'Noodle-Free' } },
    { type: 'node', id: 3, lat: 25.0479, lon: 121.5165, tags: { name: '範例連鎖咖啡 館前店', amenity: 'cafe', brand: '範例連鎖咖啡' } },
    { type: 'node', id: 4, lat: 25.0482, lon: 121.5175, tags: { name: '無網路小吃', amenity: 'fast_food', internet_access: 'no' } },
    { type: 'node', id: 5, lat: 25.0482, lon: 121.5175, tags: { amenity: 'cafe' } },
    { type: 'node', id: 1, lat: 25.04765, lon: 121.51685, tags: { name: '站前咖啡', amenity: 'cafe' } }
  ]
};

const data = {
  brands: [{ id: 'b', name: '連鎖', match: { brand: ['範例連鎖咖啡'] }, wifi: [{ ssid: 'Chain', security: 'open' }] }],
  stores: [
    { id: 's1', name: '【範例】站前咖啡', lat: 25.0476, lng: 121.5168, wifi: [{ ssid: 'ZQ', password: 'pw', security: 'WPA' }] },
    { id: 's2', name: '【範例】北門書店', lat: 25.0486, lng: 121.5158, wifi: [{ ssid: 'BM', security: 'open' }] },
    { id: 's3', name: '很遠的店', lat: 25.06, lng: 121.53, wifi: [{ ssid: 'X', password: 'y', security: 'WPA' }] }
  ]
};

test('parseOverpass：去重、跳過沒名字的、ways 用 center、偏好中文名', () => {
  const places = parseOverpass(fixture, origin);
  assert.equal(places.length, 4);
  const noodle = places.find((p) => p.osmId === 'way/2');
  assert.equal(noodle.name, '有網麵店');
  assert.equal(noodle.category, '餐廳');
  assert.equal(noodle.osmWifi.ssid, 'Noodle-Free');
});

test('mergePlaces：名稱合併、品牌比對、獨立加入、半徑外排除、依距離排序', () => {
  const osmPlaces = parseOverpass(fixture, origin);
  const merged = mergePlaces({ osmPlaces, data, origin, radius: 200 });
  const zq = merged.find((p) => p.osmId === 'node/1');
  assert.equal(zq.store.id, 's1');
  assert.equal(zq.status, 'password');
  assert.ok(!merged.some((p) => p.key === 'local:s1'), 's1 不應重複出現');
  assert.ok(merged.some((p) => p.key === 'local:s2'), 's2 應獨立加入');
  assert.ok(!merged.some((p) => p.key === 'local:s3'), 's3 在半徑外');
  assert.equal(merged.find((p) => p.osmId === 'node/3').brand.id, 'b');
  assert.equal(merged.find((p) => p.osmId === 'way/2').status, 'osm');
  assert.equal(merged.find((p) => p.osmId === 'node/4').status, 'none');
  for (let i = 1; i < merged.length; i++) assert.ok(merged[i - 1].distance <= merged[i].distance);
});

test('mergePlaces：osm 欄位優先於店名', () => {
  const osmPlaces = parseOverpass(fixture, origin);
  const d2 = { stores: [{ id: 'x', name: '完全不同的名字', osm: 'node/4', lat: 25.0482, lng: 121.5175, wifi: [{ ssid: 'A', password: 'b', security: 'WPA' }] }] };
  const merged = mergePlaces({ osmPlaces, data: d2, origin, radius: 200 });
  assert.equal(merged.find((p) => p.osmId === 'node/4').store.id, 'x');
});

test('mergePlaces：OSM 失敗時只列自家資料', () => {
  const merged = mergePlaces({ osmPlaces: [], data, origin, radius: 200 });
  assert.deepEqual(merged.map((p) => p.key), ['local:s1', 'local:s2']);
});

test('matchBrand：wikidata', () => {
  const b = [{ id: 'w', match: { wikidata: 'Q1' }, wifi: [] }];
  assert.equal(matchBrand({ 'brand:wikidata': 'Q1' }, 'x', b).id, 'w');
  assert.equal(matchBrand({}, 'x', b), null);
});

test('wifiStatus：空 wifi 陣列不算有資料', () => {
  assert.equal(wifiStatus({ store: { wifi: [] }, osmWifi: { access: 'wlan' } }), 'osm');
});

test('wifiQrString：跳脫特殊字元、開放網路', () => {
  assert.equal(wifiQrString({ ssid: 'a;b', password: 'p:w"', security: 'WPA' }), 'WIFI:T:WPA;S:a\\;b;P:p\\:w\\";;');
  assert.equal(wifiQrString({ ssid: 'Free', security: 'open' }), 'WIFI:T:nopass;S:Free;;');
  assert.equal(wifiQrString({ ssid: 'Old', password: 'x', security: 'WEP' }), 'WIFI:T:WEP;S:Old;P:x;;');
});

test('deriveIssueUrl', () => {
  assert.equal(deriveIssueUrl({ hostname: 'wei.github.io', pathname: '/wifi-here/' }), 'https://github.com/wei/wifi-here/issues/new');
  assert.equal(deriveIssueUrl({ hostname: 'wei.github.io', pathname: '/' }), 'https://github.com/wei/wei.github.io/issues/new');
  assert.equal(deriveIssueUrl({ hostname: 'wei.github.io', pathname: '/index.html' }), 'https://github.com/wei/wei.github.io/issues/new');
  assert.equal(deriveIssueUrl({ hostname: 'localhost', pathname: '/' }), '');
});

test('buildReportUrl 帶入表單欄位', () => {
  const url = buildReportUrl('https://github.com/wei/wifi-here/issues/new', {
    name: '有網麵店', lat: 25.048, lng: 121.5172, osmId: 'way/2', osmWifi: { ssid: 'Noodle-Free' }
  });
  const u = new URL(url);
  assert.equal(u.searchParams.get('template'), 'wifi-report.yml');
  assert.equal(u.searchParams.get('store-name'), '有網麵店');
  assert.equal(u.searchParams.get('ssid'), 'Noodle-Free');
  assert.match(u.searchParams.get('store-location'), /way\/2/);
});
