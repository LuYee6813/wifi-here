import {
  buildOverpassQuery, parseOverpass, mergePlaces, formatDistance, distanceMeters,
  wifiQrString, deriveIssueUrl, buildReportUrl
} from './core.js';

// ---------- 設定 ----------
const CONFIG = {
  dataUrl: 'data/stores.json',
  // 依序嘗試。OSM wiki 列出 private.coffee 可免費用於任何專案；mail.ru 為備援。
  // 主站 overpass-api.de 不建議網站使用，所以沒放。
  overpassEndpoints: [
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ],
  overpassTimeoutMs: 25000,
  slowNoticeMs: 6000,
  nominatimUrl: 'https://nominatim.openstreetmap.org/search',
  defaultRadius: 200,
  mergeDistance: 60,
  poorAccuracy: 150,
  demo: { lat: 25.0478, lng: 121.517, label: '台北車站' },
  // 留空時，放在 GitHub Pages 上會自動指向該 repo 的 issues。
  issueUrl: ''
};

// ---------- 狀態 ----------
const state = {
  data: null,
  dataError: null,
  origin: null, // { lat, lng, accuracy, label }
  radius: CONFIG.defaultRadius,
  osmPlaces: [],
  osmError: null,
  places: [],
  onlyPw: false,
  seq: 0,
  cache: [] // { lat, lng, radius, places }
};

const $ = (id) => document.getElementById(id);
const el = {
  start: $('start'), locateBtn: $('locate-btn'), demoBtn: $('demo-btn'),
  showSearchBtn: $('show-search-btn'), search: $('search'), searchForm: $('search-form'),
  searchInput: $('search-input'), searchResults: $('search-results'),
  status: $('status'), error: $('error'),
  results: $('results'), resultsTitle: $('results-title'), where: $('where'),
  relocateBtn: $('relocate-btn'), onlyPw: $('only-pw'), notice: $('notice'),
  list: $('place-list'), empty: $('empty'),
  sheet: $('sheet'), sheetTitle: $('sheet-title'), sheetMeta: $('sheet-meta'),
  sheetBody: $('sheet-body'), sheetClose: $('sheet-close'), toast: $('toast')
};

const issueBase = CONFIG.issueUrl || deriveIssueUrl(window.location);

/** 安全建立元素：文字一律走 textContent，不把資料塞進 innerHTML。 */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'hidden') node.hidden = true;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// ---------- 小工具 ----------
function setStatus(text, busy = false) {
  el.status.textContent = text || '';
  el.status.classList.toggle('is-busy', Boolean(text) && busy);
}

function showError(message, { offerSearch = true } = {}) {
  el.error.replaceChildren(
    ...[
      h('p', {}, message),
      offerSearch ? h('button', { class: 'btn-link', type: 'button', onclick: () => openSearch() }, '改用地址或地標找') : null
    ].filter(Boolean)
  );
  el.error.hidden = false;
}

function clearError() {
  el.error.hidden = true;
  el.error.replaceChildren();
}

let toastTimer;
function toast(text) {
  const host = el.sheet.open ? el.sheet : document.body;
  if (el.toast.parentElement !== host) host.append(el.toast);
  el.toast.textContent = text;
  el.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-on'), 1800);
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = h('textarea', { readonly: true, style: 'position:fixed;opacity:0' });
      ta.value = text;
      (el.sheet.open ? el.sheet : document.body).append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
    toast(`已複製${label}`);
  } catch {
    toast('沒辦法自動複製，請長按文字自己複製');
  }
}

// ---------- 資料 ----------
const dataReady = fetch(CONFIG.dataUrl, { cache: 'no-cache' })
  .then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  })
  .then((json) => { state.data = json; })
  .catch((err) => {
    state.dataError = err;
    state.data = { stores: [], brands: [] };
    console.warn('[wifi-here] 讀不到密碼資料：', err);
  });

async function fetchOverpass(origin, radius) {
  const hit = state.cache.find(
    (c) => c.radius >= radius && distanceMeters(c.lat, c.lng, origin.lat, origin.lng) < 1
  );
  if (hit) return hit.places.filter((p) => p.distance <= radius);

  const body = 'data=' + encodeURIComponent(buildOverpassQuery(origin.lat, origin.lng, radius));
  let lastErr;
  for (const url of CONFIG.overpassEndpoints) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CONFIG.overpassTimeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      // 伺服器出錯時常回 200 + HTML 錯誤頁，不是 JSON
      if (!(res.headers.get('content-type') || '').includes('json')) {
        const text = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const msg = text.match(/Error:[^.]*/)?.[0] || 'non-JSON response';
        throw new Error(`Overpass ${msg}`);
      }
      const places = parseOverpass(await res.json(), origin);
      state.cache.unshift({ lat: origin.lat, lng: origin.lng, radius, places });
      state.cache.length = Math.min(state.cache.length, 8);
      return places;
    } catch (err) {
      lastErr = err;
      console.warn('[wifi-here] Overpass 失敗：', url, err);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('沒有可用的 Overpass 伺服器');
}

// ---------- 定位 ----------
function locate() {
  clearError();
  if (!window.isSecureContext) {
    showError('定位只能在 HTTPS 網址（或 localhost）上使用。');
    return;
  }
  if (!('geolocation' in navigator)) {
    showError('這個瀏覽器不支援定位。');
    return;
  }
  setStatus('正在取得你的位置…', true);
  el.locateBtn.disabled = true;
  el.relocateBtn.disabled = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      el.locateBtn.disabled = false;
      el.relocateBtn.disabled = false;
      searchAt({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, label: '' });
    },
    (err) => {
      el.locateBtn.disabled = false;
      el.relocateBtn.disabled = false;
      setStatus('');
      const messages = {
        1: '定位權限被拒絕了。到瀏覽器的網站設定允許「位置」，再按一次；或改用地址找。',
        2: '目前抓不到位置。打開手機的定位服務，或靠近窗邊再試一次。',
        3: '定位逾時了。再試一次，或改用地址找。'
      };
      showError(messages[err.code] || '定位失敗了，再試一次或改用地址找。');
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
  );
}

function searchAt(origin) {
  state.origin = origin;
  el.start.hidden = true;
  el.search.hidden = true;
  el.showSearchBtn.setAttribute('aria-expanded', 'false');
  el.results.hidden = false;
  clearError();
  loadNearby();
}

async function loadNearby() {
  const seq = ++state.seq;
  const { origin, radius } = state;
  setStatus(`正在找方圓 ${radius} 公尺內的店…`, true);
  el.results.setAttribute('aria-busy', 'true');
  renderWhere();

  const slowTimer = setTimeout(() => {
    if (seq === state.seq) setStatus('OpenStreetMap 回應比較慢，再等一下…', true);
  }, CONFIG.slowNoticeMs);

  let osmPlaces = [];
  let osmError = null;
  try {
    osmPlaces = await fetchOverpass(origin, radius);
  } catch (err) {
    osmError = err;
  } finally {
    clearTimeout(slowTimer);
  }
  await dataReady;
  if (seq !== state.seq) return; // 使用者已換了位置或範圍

  state.osmPlaces = osmPlaces;
  state.osmError = osmError;
  state.places = mergePlaces({
    osmPlaces, data: state.data, origin, radius, mergeDistance: CONFIG.mergeDistance
  });
  el.results.removeAttribute('aria-busy');
  setStatus('');
  render();
}

// ---------- 畫面 ----------
function renderWhere() {
  const o = state.origin;
  if (!o) return;
  if (o.label) el.where.textContent = `${o.label}附近`;
  else if (Number.isFinite(o.accuracy)) el.where.textContent = `你的位置，誤差約 ${formatDistance(o.accuracy)}`;
  else el.where.textContent = '你的位置';
}

function statusText(place) {
  const entry = place.store || place.brand;
  if (place.status === 'password') {
    const allOpen = entry.wifi.every((w) => w.security === 'open' || !w.password);
    return allOpen ? '免密碼 WiFi' : '有密碼';
  }
  if (place.status === 'osm') return '有 WiFi，還沒有密碼';
  if (place.status === 'none') return '沒有 WiFi';
  return '';
}

function render() {
  const visible = state.onlyPw ? state.places.filter((p) => p.status === 'password') : state.places;
  const withPw = state.places.filter((p) => p.status === 'password').length;
  el.resultsTitle.textContent = `附近的店（${visible.length}）`;

  const notices = [];
  if (state.osmError) notices.push('OpenStreetMap 暫時連不上，下面只列出已收錄密碼的店。稍後按「重新定位」再試。');
  if (state.dataError) notices.push('密碼資料讀不到，所有店都會顯示沒有密碼。');
  const o = state.origin;
  const poor = !o.label && Number.isFinite(o.accuracy) && o.accuracy > CONFIG.poorAccuracy;
  el.notice.replaceChildren(
    ...[
      ...notices.map((t) => h('span', {}, t)),
      poor
        ? h('span', {}, `定位誤差約 ${formatDistance(o.accuracy)}，清單可能不準（筆電常這樣）。`,
            h('button', { class: 'btn-link', type: 'button', onclick: () => openSearch() }, '改用地址找'))
        : null
    ].filter(Boolean)
  );
  el.notice.hidden = !notices.length && !poor;

  el.list.replaceChildren(
    ...visible.map((p) => {
      const sub = [p.category, statusText(p)].filter(Boolean).join('，');
      return h('li', {},
        h('button', { class: 'place', type: 'button', 'data-key': p.key, onclick: () => openSheet(p) },
          h('span', { class: `mark mark--${p.status}`, 'aria-hidden': 'true' }),
          h('span', { class: 'place-main' },
            h('span', { class: 'place-name' }, p.name),
            sub ? h('span', { class: 'place-sub' }, sub) : null
          ),
          h('span', { class: 'place-dist' }, formatDistance(p.distance))
        )
      );
    })
  );

  let emptyText = '';
  if (!state.places.length) {
    emptyText = state.radius < 500
      ? `方圓 ${state.radius} 公尺內找不到店。把範圍改大，或改用地址找。`
      : '方圓 500 公尺內找不到店。改用地址或地標找找看。';
  } else if (!visible.length) {
    emptyText = '這個範圍內還沒有收錄密碼的店。取消「只看有密碼的」可以看全部。';
  }
  el.empty.textContent = emptyText;
  el.empty.hidden = !emptyText;

  renderWhere();
  if (withPw) el.where.textContent += `，${withPw} 家有密碼`;
}

function wifiCard(w, place, index) {
  const open = w.security === 'open' || !w.password;
  const qrId = `qr-${index}`;
  const qr = h('details', { class: 'qr' },
    h('summary', {}, '顯示 QR 碼給另一支手機掃'),
    h('div', { class: 'qr-box', id: qrId, role: 'img', 'aria-label': `WiFi ${w.ssid} 的連線 QR 碼` }),
    h('p', { class: 'qr-help' }, '用手機相機掃描就能直接連上這個 WiFi。')
  );
  qr.addEventListener('toggle', () => {
    if (!qr.open) return;
    const box = qr.querySelector('.qr-box');
    if (box.childElementCount) return;
    if (typeof window.qrcode !== 'function') {
      box.replaceWith(h('p', { class: 'qr-help' }, 'QR 碼元件沒有載入成功。'));
      return;
    }
    const q = window.qrcode(0, 'M');
    window.qrcode.stringToBytes = window.qrcode.stringToBytesFuncs['UTF-8'];
    q.addData(wifiQrString(w), 'Byte');
    q.make();
    box.innerHTML = q.createSvgTag({ cellSize: 4, margin: 16, scalable: true }); // 函式庫輸出，不含使用者資料
  });

  return h('section', { class: 'wifi' },
    h('div', { class: 'note note--wifi' },
      h('div', { class: 'wifi-row' },
        h('div', {},
          h('p', { class: 'wifi-label' }, 'WiFi 名稱'),
          h('p', { class: 'wifi-ssid' }, w.ssid)
        ),
        h('button', { class: 'btn btn-ghost-note', type: 'button', onclick: () => copyText(w.ssid, ' WiFi 名稱') }, '複製')
      ),
      h('hr', { class: 'wifi-divider' }),
      h('p', { class: 'wifi-label' }, '密碼'),
      open
        ? h('p', { class: 'wifi-password is-open' }, '不用密碼')
        : h('p', { class: 'wifi-password', translate: 'no' }, w.password),
      open
        ? null
        : h('button', { class: 'btn btn-note', type: 'button', onclick: () => copyText(w.password, '密碼') }, '複製密碼'),
      w.note ? h('p', { class: 'wifi-note' }, w.note) : null
    ),
    qr
  );
}

function openSheet(place) {
  el.sheetTitle.textContent = place.name;
  el.sheetMeta.textContent = [place.category, `距離 ${formatDistance(place.distance)}`].filter(Boolean).join('，');

  const entry = place.store || place.brand;
  const body = [];
  if (entry && entry.wifi?.length) {
    entry.wifi.forEach((w, i) => body.push(wifiCard(w, place, i)));
    const bits = [];
    if (place.brand && !place.store) bits.push(`這是「${entry.name}」連鎖品牌的共用資料。`);
    if (entry.source) bits.push(`來源：${entry.source}`);
    if (entry.verified) bits.push(`${entry.verified} 確認`);
    if (bits.length) body.push(h('p', { class: 'source' }, bits.join('。')));
    if (entry.sample) body.push(h('span', { class: 'sample-tag' }, '範例資料，不是真的店家'));
  } else {
    const ssid = place.osmWifi?.ssid;
    body.push(h('div', { class: 'nodata' },
      h('h3', {}, place.status === 'none' ? '這家店標示沒有 WiFi' : '還沒有這家店的密碼'),
      place.status === 'osm'
        ? h('p', {}, 'OpenStreetMap 標示這家店有 WiFi',
            ssid ? ['，名稱是 ', h('span', { class: 'osm-ssid' }, ssid)] : null, '。')
        : null,
      h('p', {}, '可以問店員，或看看櫃檯、菜單和收據上有沒有寫。')
    ));
  }

  const report = buildReportUrl(issueBase, place);
  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`;
  body.push(h('div', { class: 'sheet-actions' },
    h('a', { href: mapUrl, target: '_blank', rel: 'noopener' }, '在地圖上看'),
    report ? h('a', { href: report, target: '_blank', rel: 'noopener' }, entry ? '密碼不對？回報' : '新增這家店的密碼') : null
  ));

  el.sheetBody.replaceChildren(...body);
  el.sheet.showModal();
  el.sheet.scrollTop = 0;
}

// ---------- 地址搜尋 ----------
function openSearch() {
  el.search.hidden = false;
  el.showSearchBtn.setAttribute('aria-expanded', 'true');
  el.searchInput.focus();
}

async function runSearch(q) {
  clearError();
  el.searchResults.replaceChildren();
  setStatus('正在搜尋…', true);
  const url = new URL(CONFIG.nominatimUrl);
  url.search = new URLSearchParams({
    q, format: 'jsonv2', limit: '6', countrycodes: 'tw', 'accept-language': 'zh-TW'
  }).toString();
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = await res.json();
    setStatus('');
    if (!items.length) {
      showError(`找不到「${q}」。換個寫法，例如加上區名或路名。`, { offerSearch: false });
      return;
    }
    el.searchResults.replaceChildren(
      ...items.map((it) => {
        const name = it.name || it.display_name.split(',')[0];
        const addr = it.display_name.split(',').slice(0, 4).map((s) => s.trim()).join('，');
        return h('li', {},
          h('button', {
            type: 'button',
            onclick: () => searchAt({ lat: Number(it.lat), lng: Number(it.lon), accuracy: null, label: name })
          },
            h('span', { class: 'sr-name' }, name),
            h('span', { class: 'sr-addr' }, addr)
          )
        );
      })
    );
  } catch (err) {
    setStatus('');
    showError('地址搜尋暫時連不上，稍後再試。', { offerSearch: false });
    console.warn('[wifi-here] Nominatim 失敗：', err);
  }
}

// ---------- 事件 ----------
el.locateBtn.addEventListener('click', locate);
el.relocateBtn.addEventListener('click', locate);
el.demoBtn.addEventListener('click', () => searchAt({ ...CONFIG.demo, accuracy: null }));
el.showSearchBtn.addEventListener('click', () => {
  if (el.search.hidden) openSearch();
  else {
    el.search.hidden = true;
    el.showSearchBtn.setAttribute('aria-expanded', 'false');
  }
});
el.searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = el.searchInput.value.trim();
  if (q) runSearch(q);
});
document.querySelectorAll('input[name="radius"]').forEach((r) =>
  r.addEventListener('change', () => {
    state.radius = Number(r.value);
    if (state.origin) loadNearby();
  })
);
el.onlyPw.addEventListener('change', () => {
  state.onlyPw = el.onlyPw.checked;
  if (state.origin) render();
});
el.sheetClose.addEventListener('click', () => el.sheet.close());
el.sheet.addEventListener('click', (e) => {
  if (e.target === el.sheet) el.sheet.close(); // 點背景關閉
});
el.sheet.addEventListener('close', () => {
  if (el.toast.parentElement === el.sheet) document.body.append(el.toast);
});

// 測試用：?lat=25.0478&lng=121.517 直接以指定座標搜尋
const params = new URLSearchParams(window.location.search);
if (params.has('lat') && params.has('lng')) {
  const lat = Number(params.get('lat'));
  const lng = Number(params.get('lng'));
  if (Number.isFinite(lat) && Number.isFinite(lng)) searchAt({ lat, lng, accuracy: null, label: params.get('label') || '指定座標' });
}
