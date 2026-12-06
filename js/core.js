// 純邏輯：不碰 DOM，方便在 Node 裡測試。

export const CATEGORY_LABELS = {
  cafe: '咖啡廳',
  restaurant: '餐廳',
  fast_food: '速食',
  bar: '酒吧',
  pub: '酒吧',
  food_court: '美食街',
  ice_cream: '冰品',
  library: '圖書館',
  coworking_space: '共享空間',
  internet_cafe: '網咖',
  community_centre: '活動中心',
  cinema: '電影院',
  arts_centre: '藝文空間',
  bank: '銀行',
  post_office: '郵局',
  convenience: '便利商店',
  supermarket: '超市',
  bakery: '麵包店',
  books: '書店',
  beverages: '飲料店',
  tea: '茶飲',
  coffee: '咖啡豆',
  clothes: '服飾',
  department_store: '百貨',
  mall: '商場',
  electronics: '3C',
  mobile_phone: '手機',
  hotel: '旅館',
  hostel: '青旅',
  guest_house: '民宿',
  museum: '博物館',
  gallery: '藝廊',
  fitness_centre: '健身房',
  sports_centre: '運動中心',
  coworking: '共享空間'
};

const AMENITY_TYPES = [
  'cafe', 'restaurant', 'fast_food', 'bar', 'pub', 'food_court', 'ice_cream',
  'library', 'coworking_space', 'internet_cafe', 'community_centre', 'cinema',
  'arts_centre', 'bank', 'post_office'
];
const TOURISM_TYPES = ['hotel', 'hostel', 'guest_house', 'museum', 'gallery'];
const LEISURE_TYPES = ['fitness_centre', 'sports_centre'];

/** 兩點距離（公尺），haversine。 */
export function distanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371008.8;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function formatDistance(m) {
  if (!Number.isFinite(m)) return '';
  if (m < 1000) return `${Math.max(5, Math.round(m / 5) * 5)} 公尺`;
  return `${(m / 1000).toFixed(1)} 公里`;
}

/** 店名比對用：全形轉半形、去空白與標點、轉小寫，並拿掉「範例」標記。 */
export function normalizeName(name) {
  return String(name || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/範例/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

export function namesMatch(a, b) {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (x.length < 2 || y.length < 2) return false;
  return x === y || x.includes(y) || y.includes(x);
}

export function buildOverpassQuery(lat, lng, radius) {
  const r = Math.round(radius);
  const at = `(around:${r},${lat.toFixed(6)},${lng.toFixed(6)})`;
  const alt = (list) => `^(${list.join('|')})$`;
  return [
    '[out:json][timeout:25];',
    '(',
    `  nwr["name"]["amenity"~"${alt(AMENITY_TYPES)}"]${at};`,
    `  nwr["name"]["shop"]${at};`,
    `  nwr["name"]["tourism"~"${alt(TOURISM_TYPES)}"]${at};`,
    `  nwr["name"]["leisure"~"${alt(LEISURE_TYPES)}"]${at};`,
    `  nwr["name"]["office"="coworking"]${at};`,
    `  nwr["name"]["internet_access"]${at};`,
    ');',
    'out center 200;'
  ].join('\n');
}

function pickName(tags) {
  return tags['name:zh-Hant'] || tags['name:zh-TW'] || tags['name:zh'] || tags.name || '';
}

function pickCategory(tags) {
  const keys = [tags.amenity, tags.shop, tags.tourism, tags.leisure, tags.office];
  for (const k of keys) {
    if (k && CATEGORY_LABELS[k]) return CATEGORY_LABELS[k];
  }
  if (tags.shop) return '商店';
  return '';
}

/** 把 Overpass 回應轉成統一的地點物件。 */
export function parseOverpass(json, origin) {
  const seen = new Set();
  const places = [];
  for (const el of json?.elements || []) {
    const tags = el.tags || {};
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    const name = pickName(tags);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const osmId = `${el.type}/${el.id}`;
    if (seen.has(osmId)) continue;
    seen.add(osmId);
    places.push({
      key: `osm:${osmId}`,
      osmId,
      name,
      category: pickCategory(tags),
      lat,
      lng,
      distance: distanceMeters(origin.lat, origin.lng, lat, lng),
      tags,
      osmWifi: {
        access: tags.internet_access || '',
        ssid: tags['internet_access:ssid'] || '',
        fee: tags['internet_access:fee'] || ''
      },
      store: null,
      brand: null
    });
  }
  return places;
}

/** 找出符合 OSM 標籤的連鎖品牌資料。 */
export function matchBrand(tags, name, brands) {
  for (const b of brands || []) {
    const m = b.match || {};
    if (m.wikidata && tags['brand:wikidata'] === m.wikidata) return b;
    if (Array.isArray(m.brand) && tags.brand && m.brand.some((x) => namesMatch(x, tags.brand))) return b;
    if (Array.isArray(m.nameIncludes)) {
      const n = normalizeName(name);
      if (m.nameIncludes.some((x) => normalizeName(x) && n.includes(normalizeName(x)))) return b;
    }
  }
  return null;
}

/**
 * 合併 OSM 附近地點與自己的密碼資料。
 * - 有 osm 欄位的店家：用 OSM id 對應。
 * - 沒有的：店名相符且距離在 mergeDistance 內就合併。
 * - 對不上的自家資料：當成獨立地點加進清單（OSM 沒收錄的小店也找得到）。
 */
export function mergePlaces({ osmPlaces, data, origin, radius, mergeDistance = 60 }) {
  const places = osmPlaces.map((p) => ({ ...p }));
  const stores = data?.stores || [];
  const brands = data?.brands || [];

  for (const s of stores) {
    const d = distanceMeters(origin.lat, origin.lng, s.lat, s.lng);
    let target = null;
    if (s.osm) target = places.find((p) => p.osmId === s.osm) || null;
    if (!target) {
      target =
        places
          .filter((p) => !p.store && namesMatch(p.name, s.name))
          .map((p) => ({ p, gap: distanceMeters(p.lat, p.lng, s.lat, s.lng) }))
          .filter((x) => x.gap <= mergeDistance)
          .sort((a, b) => a.gap - b.gap)[0]?.p || null;
    }
    if (target) {
      target.store = s;
    } else if (d <= radius) {
      places.push({
        key: `local:${s.id}`,
        osmId: s.osm || '',
        name: s.name,
        category: s.category || '',
        lat: s.lat,
        lng: s.lng,
        distance: d,
        tags: {},
        osmWifi: { access: '', ssid: '', fee: '' },
        store: s,
        brand: null
      });
    }
  }

  for (const p of places) {
    if (!p.store) p.brand = matchBrand(p.tags, p.name, brands);
    p.status = wifiStatus(p);
  }

  return places.sort((a, b) => a.distance - b.distance);
}

/** password：有連線資料｜osm：OSM 說有 WiFi｜none：OSM 說沒有｜unknown */
export function wifiStatus(place) {
  const entry = place.store || place.brand;
  if (entry && Array.isArray(entry.wifi) && entry.wifi.length) return 'password';
  const a = place.osmWifi?.access;
  if (a === 'no') return 'none';
  if (a && a !== 'no') return 'osm';
  return 'unknown';
}

/** WiFi QR 碼內容（手機相機掃了就能連）。 */
export function wifiQrString({ ssid, password, security }) {
  const esc = (s) => String(s).replace(/([\\;,:"])/g, '\\$1');
  const open = security === 'open' || !password;
  const type = open ? 'nopass' : security === 'WEP' ? 'WEP' : 'WPA';
  return `WIFI:T:${type};S:${esc(ssid)};${open ? '' : `P:${esc(password)};`};`;
}

/**
 * 在 GitHub Pages 上自動推出回報用的 issue 網址。
 * https://user.github.io/repo/ → https://github.com/user/repo/issues/new
 */
export function deriveIssueUrl(locationLike) {
  const host = locationLike?.hostname || '';
  const m = host.match(/^([a-z0-9-]+)\.github\.io$/i);
  if (!m) return '';
  const user = m[1];
  const first = (locationLike.pathname || '/').split('/').filter(Boolean)[0];
  const repo = first && !first.includes('.') ? first : `${user}.github.io`;
  return `https://github.com/${user}/${repo}/issues/new`;
}

export function buildReportUrl(base, place) {
  if (!base) return '';
  const u = new URL(base);
  u.searchParams.set('template', 'wifi-report.yml');
  u.searchParams.set('title', `[WiFi] ${place.name}`);
  u.searchParams.set('store-name', place.name);
  u.searchParams.set(
    'store-location',
    `${place.lat.toFixed(6)}, ${place.lng.toFixed(6)}${place.osmId ? `（OSM ${place.osmId}）` : ''}`
  );
  if (place.osmWifi?.ssid) u.searchParams.set('ssid', place.osmWifi.ssid);
  return u.toString();
}
