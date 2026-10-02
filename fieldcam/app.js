'use strict';

/* ============================================================
   FieldCam — GPS job photos, docs, checklists & reports.
   All data is stored on-device in IndexedDB.
   ============================================================ */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');

/* ---------------- IndexedDB ---------------- */

const STORES = ['projects', 'photos', 'checklists', 'templates', 'reports', 'kv'];
let dbPromise;
function openDB() {
  return (dbPromise ||= new Promise((res, rej) => {
    const r = indexedDB.open('fieldcam', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const s of STORES) {
        if (d.objectStoreNames.contains(s)) continue;
        const os = d.createObjectStore(s, { keyPath: 'id' });
        if (['photos', 'checklists', 'reports'].includes(s)) os.createIndex('projectId', 'projectId');
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const txP = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
const db = {
  async get(s, id) { return reqP((await openDB()).transaction(s).objectStore(s).get(id)); },
  async all(s) { return reqP((await openDB()).transaction(s).objectStore(s).getAll()); },
  async byProject(s, pid) { return reqP((await openDB()).transaction(s).objectStore(s).index('projectId').getAll(pid)); },
  async put(s, v) { const tx = (await openDB()).transaction(s, 'readwrite'); tx.objectStore(s).put(v); await txP(tx); return v; },
  async del(s, id) { const tx = (await openDB()).transaction(s, 'readwrite'); tx.objectStore(s).delete(id); await txP(tx); },
  async clear(s) { const tx = (await openDB()).transaction(s, 'readwrite'); tx.objectStore(s).clear(); await txP(tx); },
};

const DEFAULT_SETTINGS = {
  id: 'settings', userName: '', company: '', stamp: true, autoFile: true, radiusFt: 500,
  webhookUrl: '', webhookImages: false,
};
async function getSettings() { return { ...DEFAULT_SETTINGS, ...((await db.get('kv', 'settings')) || {}) }; }
async function saveSettings(s) { await db.put('kv', { ...s, id: 'settings' }); }

/* ---------------- Helpers ---------------- */

const fmtTime = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const fmtDay = (t) => {
  const d = new Date(t), today = new Date(), y = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
};
const FT = 3.28084;
function distM(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return Infinity;
  const R = 6371e3, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function fmtDist(m) {
  if (!isFinite(m)) return '';
  const ft = m * FT;
  return ft < 1000 ? `${Math.round(ft)} ft` : `${(m / 1609.34).toFixed(ft < 52800 ? 1 : 0)} mi`;
}
const mapsLink = (lat, lng) => `https://maps.apple.com/?ll=${lat},${lng}&q=${lat},${lng}`;

let toastTimer;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// Object URLs created for the current screen; revoked on navigation.
let liveURLs = [];
function urlOf(blob) { if (!blob) return ''; const u = URL.createObjectURL(blob); liveURLs.push(u); return u; }
function revokeAll() { liveURLs.forEach(URL.revokeObjectURL); liveURLs = []; }

function sheet(html, mount) {
  const scrim = document.createElement('div');
  scrim.className = 'scrim';
  scrim.innerHTML = `<div class="sheet"><div class="grab"></div>${html}</div>`;
  const close = () => scrim.remove();
  $('#toast').classList.remove('show');
  scrim.addEventListener('click', (e) => { if (e.target === scrim) close(); });
  document.body.appendChild(scrim);
  mount?.(scrim.firstElementChild, close);
  return close;
}

function setHeader(title, { back = false, actions = '' } = {}) {
  $('#title').innerHTML = title ? esc(title) : '<span class="brand">FieldCam</span>';
  $('#back').classList.toggle('show', !!back);
  $('#back').onclick = () => (typeof back === 'string' ? (location.hash = back) : history.back());
  $('#topAct').innerHTML = actions;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function shareFiles(items) {
  const files = items.map(({ blob, name }) => new File([blob], name, { type: blob.type || 'image/jpeg' }));
  if (navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast('Share failed'); }
  } else {
    items.forEach(({ blob, name }) => download(blob, name));
  }
}
const blobToDataURL = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(b); });
const dataURLToBlob = async (u) => (await fetch(u)).blob();
const fileName = (p, proj) => `${(proj?.name || 'photo').replace(/[^\w-]+/g, '_')}_${new Date(p.takenAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;

/* ---------------- Change events (live feed) ---------------- */

const bc = 'BroadcastChannel' in window ? new BroadcastChannel('fieldcam') : null;
function emitChange() { bc?.postMessage('change'); onDataChange(); }
bc && (bc.onmessage = () => onDataChange());
function onDataChange() { if (/^#\/(feed)?$/.test(location.hash || '#/feed')) render(); }

/* ---------------- Geolocation ---------------- */

let lastFix = null;
function getFix(timeout = 9000) {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null);
    navigator.geolocation.getCurrentPosition(
      (p) => { lastFix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, at: Date.now() }; res(lastFix); },
      () => res(lastFix && Date.now() - lastFix.at < 180000 ? lastFix : null),
      { enableHighAccuracy: true, timeout, maximumAge: 5000 }
    );
  });
}
async function geocode(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
  const j = await r.json();
  return j[0] ? { lat: +j[0].lat, lng: +j[0].lon, address: j[0].display_name } : null;
}
async function reverseGeocode(lat, lng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&lat=${lat}&lon=${lng}`);
    const j = await r.json();
    const a = j.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    return [street, a.city || a.town || a.village || a.suburb, a.state].filter(Boolean).join(', ') || j.display_name || '';
  } catch { return ''; }
}

/* ---------------- Image processing ---------------- */

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { await new Promise((r, j) => { img.onload = r; img.onerror = j; }); }
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return img;
}
function toCanvas(src, maxDim) {
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  const s = Math.min(1, maxDim / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}
const canvasBlob = (c, q = 0.86) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));

function drawStamp(c, lines) {
  const ctx = c.getContext('2d');
  const fs = Math.max(13, Math.round(Math.min(c.width, c.height) * 0.03));
  const pad = fs * 0.7, lh = fs * 1.32;
  const h = pad * 2 + lh * lines.length;
  ctx.fillStyle = 'rgba(0,0,0,.58)';
  ctx.fillRect(0, c.height - h, c.width, h);
  ctx.fillStyle = '#C9A84C';
  ctx.fillRect(0, c.height - h, Math.max(4, fs * 0.28), h);
  ctx.textBaseline = 'top';
  lines.forEach((t, i) => {
    ctx.font = `${i === 0 ? 700 : 500} ${fs}px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif`;
    ctx.fillStyle = i === 0 ? '#FFFFFF' : 'rgba(255,255,255,.88)';
    ctx.fillText(t, pad * 1.5, c.height - h + pad + i * lh, c.width - pad * 3);
  });
}
function stampLines(takenAt, fix, proj, settings) {
  const lines = [new Date(takenAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })];
  if (proj) lines.push([proj.name, proj.address].filter(Boolean).join(' — '));
  lines.push(fix ? `GPS ${fix.lat.toFixed(6)}, ${fix.lng.toFixed(6)}  ±${Math.round(fix.acc * FT)} ft` : 'GPS unavailable');
  const by = [settings.userName, settings.company].filter(Boolean).join(' · ');
  if (by) lines.push(by);
  return lines;
}

/* Document scan: perspective warp (unit square → quad, Heckbert) */
function squareToQuad([p0, p1, p2, p3]) {
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
  let a, b, c, d, e, f, g = 0, h = 0;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    a = p1.x - p0.x; b = p3.x - p0.x; c = p0.x; d = p1.y - p0.y; e = p3.y - p0.y; f = p0.y;
  } else {
    const den = dx1 * dy2 - dx2 * dy1;
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
    a = p1.x - p0.x + g * p1.x; b = p3.x - p0.x + h * p3.x; c = p0.x;
    d = p1.y - p0.y + g * p1.y; e = p3.y - p0.y + h * p3.y; f = p0.y;
  }
  return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + c) / w, (d * u + e * v + f) / w]; };
}
function warpQuad(src, quad) {
  const dd = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  let W = Math.max(dd(quad[0], quad[1]), dd(quad[3], quad[2]));
  let H = Math.max(dd(quad[0], quad[3]), dd(quad[1], quad[2]));
  const s = Math.min(1, 2000 / Math.max(W, H));
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));
  const sw = src.width, sh = src.height;
  const sd = src.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const octx = out.getContext('2d');
  const od = octx.createImageData(W, H);
  const map = squareToQuad(quad);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let [sx, sy] = map((x + 0.5) / W, (y + 0.5) / H);
      sx = Math.min(sw - 1, Math.max(0, sx | 0)); sy = Math.min(sh - 1, Math.max(0, sy | 0));
      const si = (sy * sw + sx) * 4, oi = (y * W + x) * 4;
      od.data[oi] = sd[si]; od.data[oi + 1] = sd[si + 1]; od.data[oi + 2] = sd[si + 2]; od.data[oi + 3] = 255;
    }
  }
  octx.putImageData(od, 0, 0);
  return out;
}
function applyDocFilter(src, mode) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(src, 0, 0);
  if (mode === 'color') return c;
  const W = c.width, H = c.height, im = ctx.getImageData(0, 0, W, H), d = im.data, n = W * H;
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  if (mode === 'gray') {
    // contrast stretch using 2nd / 98th percentiles
    const hist = new Uint32Array(256); for (let i = 0; i < n; i++) hist[g[i] | 0]++;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
    acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.08) { hi = v; break; } }
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < n; i++) { const v = Math.max(0, Math.min(255, (g[i] - lo) * k)); d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; }
  } else {
    // Bradley adaptive threshold via integral image — handles uneven lighting
    const S = Math.max(8, Math.round(Math.max(W, H) / 16)), T = 0.12;
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) { row += g[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; }
    }
    for (let y = 0; y < H; y++) {
      const y1 = Math.max(0, y - S), y2 = Math.min(H - 1, y + S);
      for (let x = 0; x < W; x++) {
        const x1 = Math.max(0, x - S), x2 = Math.min(W - 1, x + S);
        const cnt = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = I[(y2 + 1) * (W + 1) + x2 + 1] - I[y1 * (W + 1) + x2 + 1] - I[(y2 + 1) * (W + 1) + x1] + I[y1 * (W + 1) + x1];
        const v = g[y * W + x] * cnt <= sum * (1 - T) ? 0 : 255;
        const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
  }
  ctx.putImageData(im, 0, 0);
  return c;
}

/* ---------------- Webhooks (integrations) ---------------- */

async function sendWebhook(event, payload, settings) {
  const s = settings || (await getSettings());
  if (!s.webhookUrl) return false;
  const body = JSON.stringify({ event, sentAt: new Date().toISOString(), source: 'FieldCam', user: s.userName, company: s.company, ...payload });
  try {
    const r = await fetch(s.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    return r.ok;
  } catch {
    try { await fetch(s.webhookUrl, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' }, body }); return true; } catch { return false; }
  }
}
const projPayload = (p) => p && { id: p.id, name: p.name, address: p.address, lat: p.lat, lng: p.lng };
async function photoPayload(ph, s) {
  const o = { id: ph.id, kind: ph.kind, takenAt: new Date(ph.takenAt).toISOString(), lat: ph.lat, lng: ph.lng, accuracyFt: ph.acc ? Math.round(ph.acc * FT) : null, author: ph.author, tags: ph.tags, comments: ph.comments };
  if (s.webhookImages) o.imageDataUrl = await blobToDataURL(ph.blob);
  return o;
}

/* ---------------- Capture flow ---------------- */

const cap = { mode: 'photo', projectId: null, fixP: null, onSaved: null };
function startCapture(mode = 'photo', { projectId = null, library = false, onSaved = null } = {}) {
  Object.assign(cap, { mode, projectId, onSaved, fixP: getFix() });
  const inp = library ? $('#libInput') : $('#camInput');
  inp.value = '';
  inp.click();
}
$('#camInput').addEventListener('change', (e) => handleFiles([...e.target.files]));
$('#libInput').addEventListener('change', (e) => handleFiles([...e.target.files]));

async function handleFiles(files) {
  if (!files.length) return;
  toast('Getting location…');
  const fix = await cap.fixP;
  const s = await getSettings();
  let pid = cap.projectId;
  if (!pid && s.autoFile && fix) {
    const projects = await db.all('projects');
    const near = projects.map((p) => ({ p, d: distM(fix, p) })).filter((x) => x.d * FT <= s.radiusFt).sort((a, b) => a.d - b.d)[0];
    if (near) { pid = near.p.id; toast(`Auto-filed to ${near.p.name}`); }
  }
  if (!pid) pid = await pickProject(fix);
  if (!pid) return;
  if (cap.mode === 'doc') {
    pendingScan = { blob: files[0], projectId: pid, fix, onSaved: cap.onSaved };
    location.hash = '#/scan';
    return;
  }
  const ids = [];
  for (let i = 0; i < files.length; i++) {
    if (files.length > 1) toast(`Saving ${i + 1} of ${files.length}…`, 10000);
    const ph = await savePhoto(files[i], { projectId: pid, fix, kind: 'photo' });
    ids.push(ph.id);
  }
  toast(files.length > 1 ? `${files.length} photos saved` : 'Photo saved');
  await cap.onSaved?.(ids);
  emitChange();
  if (!cap.onSaved && !/^#\/(feed)?$/.test(location.hash)) render();
}

async function savePhoto(blobOrCanvas, { projectId, fix, kind }) {
  const s = await getSettings();
  const proj = await db.get('projects', projectId);
  const takenAt = Date.now();
  const c = blobOrCanvas instanceof HTMLCanvasElement ? blobOrCanvas : toCanvas(await loadImage(blobOrCanvas), 2400);
  if (s.stamp && kind === 'photo') drawStamp(c, stampLines(takenAt, fix, proj, s));
  const blob = await canvasBlob(c, kind === 'doc' ? 0.9 : 0.86);
  const thumb = await canvasBlob(toCanvas(c, 480), 0.75);
  const ph = {
    id: uid(), projectId, kind, blob, thumb, original: null, ops: [],
    lat: fix?.lat ?? null, lng: fix?.lng ?? null, acc: fix?.acc ?? null,
    takenAt, author: s.userName || '', tags: [], comments: [],
  };
  await db.put('photos', ph);
  if (proj) { proj.updatedAt = takenAt; await db.put('projects', proj); }
  if (s.webhookUrl) photoPayload(ph, s).then((p) => sendWebhook(kind === 'doc' ? 'document.created' : 'photo.created', { project: projPayload(proj), photo: p }, s));
  return ph;
}

function pickProject(fix) {
  return new Promise(async (resolve) => {
    const projects = (await db.all('projects')).map((p) => ({ ...p, d: distM(fix, p) }))
      .sort((a, b) => (a.d - b.d) || ((b.updatedAt || 0) - (a.updatedAt || 0)));
    let done = false;
    const close = sheet(`
      <h2>File this ${cap.mode === 'doc' ? 'document' : 'photo'} to…</h2>
      <button class="opt" data-new><span class="ic">＋</span><span class="grow"><b>New project here</b><div class="small muted">${fix ? 'Uses your current GPS location' : 'Location unavailable — enter an address'}</div></span></button>
      <div class="section-title">Projects</div>
      ${projects.length ? projects.map((p) => `<button class="opt" data-id="${p.id}"><span class="ic">📁</span><span class="grow"><b>${esc(p.name)}</b><div class="small muted">${esc(p.address || '')}</div></span><span class="small gold-t">${fmtDist(p.d)}</span></button>`).join('') : '<p class="muted small">No projects yet.</p>'}
    `, (el, close) => {
      el.querySelector('[data-new]').onclick = async () => {
        done = true; close();
        const p = await editProject(null, fix);
        resolve(p?.id || null);
      };
      $$('[data-id]', el).forEach((b) => (b.onclick = () => { done = true; close(); resolve(b.dataset.id); }));
    });
    // resolve null if dismissed
    const obs = new MutationObserver(() => {
      if (document.querySelector('.scrim')) return;
      obs.disconnect();
      if (!done) resolve(null);
    });
    obs.observe(document.body, { childList: true });
    void close;
  });
}

/* ---------------- Project editor ---------------- */

function editProject(existing, fix) {
  return new Promise((resolve) => {
    const p = existing ? { ...existing } : { id: uid(), name: '', address: '', lat: fix?.lat ?? null, lng: fix?.lng ?? null, createdAt: Date.now(), updatedAt: Date.now() };
    let saved = false;
    sheet(`
      <h2>${existing ? 'Edit project' : 'New project'}</h2>
      <div class="stack">
        <label class="field"><span>Project name</span><input type="text" id="pName" value="${esc(p.name)}" placeholder="e.g. Smith Roof Replacement" /></label>
        <label class="field"><span>Address</span><input type="text" id="pAddr" value="${esc(p.address)}" placeholder="123 Main St, City, ST" /></label>
        <div class="row wrap">
          <button class="btn sm" id="pHere">📍 Use my location</button>
          <button class="btn sm" id="pFind">🔎 Locate address</button>
        </div>
        <div class="small muted" id="pLoc">${p.lat != null ? `GPS: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : 'No GPS location set — photos won’t auto-file here until one is set.'}</div>
        <button class="btn gold block" id="pSave">${existing ? 'Save changes' : 'Create project'}</button>
        ${existing ? '<button class="btn ghost danger block" id="pDel">Delete project</button>' : ''}
      </div>
    `, (el, close) => {
      const loc = $('#pLoc', el);
      const showLoc = () => (loc.textContent = p.lat != null ? `GPS: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : 'No GPS location set');
      if (!existing && fix && !p.address) reverseGeocode(fix.lat, fix.lng).then((a) => { if (a && !$('#pAddr', el).value) $('#pAddr', el).value = a; });
      $('#pHere', el).onclick = async () => {
        loc.textContent = 'Getting location…';
        const f = await getFix();
        if (!f) { loc.textContent = 'Location unavailable — check permissions.'; return; }
        p.lat = f.lat; p.lng = f.lng; showLoc();
        const a = await reverseGeocode(f.lat, f.lng);
        if (a) $('#pAddr', el).value = a;
      };
      $('#pFind', el).onclick = async () => {
        const q = $('#pAddr', el).value.trim();
        if (!q) return toast('Enter an address first');
        loc.textContent = 'Searching…';
        try {
          const g = await geocode(q);
          if (!g) { loc.textContent = 'Address not found'; return; }
          p.lat = g.lat; p.lng = g.lng; showLoc();
        } catch { loc.textContent = 'Lookup failed — are you online?'; }
      };
      $('#pSave', el).onclick = async () => {
        p.name = $('#pName', el).value.trim();
        p.address = $('#pAddr', el).value.trim();
        if (!p.name) return toast('Give the project a name');
        p.updatedAt = Date.now();
        await db.put('projects', p);
        saved = true; close(); resolve(p);
        if (!existing) sendWebhook('project.created', { project: projPayload(p) });
      };
      $('#pDel', el)?.addEventListener('click', async () => {
        if (!confirm(`Delete "${p.name}" and all of its photos, checklists and reports?`)) return;
        for (const s of ['photos', 'checklists', 'reports']) for (const x of await db.byProject(s, p.id)) await db.del(s, x.id);
        await db.del('projects', p.id);
        saved = true; close(); resolve(null);
        location.hash = '#/projects';
      });
      setTimeout(() => !existing && $('#pName', el).focus(), 250);
    });
    const obs = new MutationObserver(() => {
      if (document.querySelector('.scrim')) return;
      obs.disconnect();
      if (!saved) resolve(null);
    });
    obs.observe(document.body, { childList: true });
  });
}

/* ---------------- Rendering helpers ---------------- */

function photoGrid(photos, projMap, { showProject = true } = {}) {
  if (!photos.length) return '';
  const byDay = new Map();
  photos.forEach((p) => { const k = fmtDay(p.takenAt); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(p); });
  return [...byDay].map(([day, list]) => `
    <section class="day"><h3>${esc(day)} · ${list.length}</h3>
      <div class="grid">${list.map((p) => `
        <a class="tile" href="#/photo/${p.id}">
          <img loading="lazy" src="${urlOf(p.thumb || p.blob)}" alt="" />
          ${p.kind === 'doc' ? '<span class="badge">📄</span>' : p.comments?.length ? `<span class="badge">💬 ${p.comments.length}</span>` : ''}
          ${showProject && projMap ? `<span class="lbl">${esc(projMap.get(p.projectId)?.name || '')}</span>` : ''}
        </a>`).join('')}
      </div>
    </section>`).join('');
}

function captureSheet(projectId = null, onSaved = null) {
  sheet(`
    <h2>Capture</h2>
    <button class="opt" data-m="photo"><span class="ic">📷</span><span class="grow"><b>Take photo</b><div class="small muted">GPS & time-stamped, auto-filed by location</div></span></button>
    <button class="opt" data-m="doc"><span class="ic">📄</span><span class="grow"><b>Scan document</b><div class="small muted">Crop, straighten & clean up paperwork</div></span></button>
    <button class="opt" data-m="lib"><span class="ic">🖼️</span><span class="grow"><b>Upload from library</b><div class="small muted">Add existing photos (stamped with current location)</div></span></button>
  `, (el, close) => {
    $$('[data-m]', el).forEach((b) => (b.onclick = () => {
      close();
      const m = b.dataset.m;
      startCapture(m === 'doc' ? 'doc' : 'photo', { projectId, library: m === 'lib', onSaved });
    }));
  });
}
$('#fab').onclick = () => {
  const m = location.hash.match(/^#\/project\/([^/]+)/);
  captureSheet(m ? m[1] : null);
};

/* ---------------- Views ---------------- */

let feedFilter = 'all';
async function viewFeed() {
  setHeader('', { actions: '<a class="icon-btn" href="#/projects" aria-label="Search projects">🔎</a>' });
  const [photos, projects] = await Promise.all([db.all('photos'), db.all('projects')]);
  const projMap = new Map(projects.map((p) => [p.id, p]));
  const list = photos.filter((p) => feedFilter === 'all' || p.kind === feedFilter).sort((a, b) => b.takenAt - a.takenAt);
  const today = photos.filter((p) => fmtDay(p.takenAt) === 'Today');
  const activeToday = new Set(today.map((p) => p.projectId)).size;
  view.innerHTML = `
    <div class="row" style="justify-content:space-between;align-items:flex-end">
      <div><div class="section-title" style="margin-top:0">Live Feed</div>
      <div class="small muted">${today.length} captured today across ${activeToday} project${activeToday === 1 ? '' : 's'}</div></div>
    </div>
    <div class="chips" style="margin-top:14px">
      ${[['all', 'All'], ['photo', 'Photos'], ['doc', 'Documents']].map(([k, l]) => `<button class="chip ${feedFilter === k ? 'on' : ''}" data-f="${k}">${l}</button>`).join('')}
    </div>
    ${list.length ? photoGrid(list, projMap) : `
      <div class="empty"><div class="big">📸</div>
        <p><b>No photos yet</b></p>
        <p class="small" style="margin:6px 0 18px">Tap the camera to take your first GPS-stamped job photo. It’ll be filed to the nearest project automatically.</p>
        <button class="btn gold" id="firstCap">Take a photo</button>
      </div>`}
  `;
  $$('[data-f]').forEach((b) => (b.onclick = () => { feedFilter = b.dataset.f; render(); }));
  $('#firstCap')?.addEventListener('click', () => captureSheet());
}

let projSort = 'near', projQuery = '';
async function viewProjects() {
  setHeader('Projects', { actions: '<button class="btn sm gold" id="newProj">＋ New</button>' });
  $('#newProj').onclick = async () => { const p = await editProject(null, lastFix); if (p) location.hash = `#/project/${p.id}`; };
  const [projects, photos] = await Promise.all([db.all('projects'), db.all('photos')]);
  const counts = new Map(), cover = new Map();
  photos.sort((a, b) => b.takenAt - a.takenAt).forEach((p) => {
    counts.set(p.projectId, (counts.get(p.projectId) || 0) + 1);
    if (!cover.has(p.projectId) && p.kind === 'photo') cover.set(p.projectId, p);
  });
  const draw = () => {
    const q = projQuery.toLowerCase();
    const list = projects.filter((p) => !q || `${p.name} ${p.address}`.toLowerCase().includes(q))
      .map((p) => ({ ...p, d: distM(lastFix, p) }))
      .sort(projSort === 'near' && lastFix ? (a, b) => a.d - b.d : (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    $('#plist').innerHTML = list.length ? list.map((p) => `
      <a class="card proj" href="#/project/${p.id}">
        <div class="cover">${cover.get(p.id) ? `<img src="${urlOf(cover.get(p.id).thumb)}" alt="" />` : '📁'}</div>
        <div class="grow">
          <h4>${esc(p.name)}</h4>
          <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.address || 'No address')}</div>
          <div class="tiny muted" style="margin-top:4px">${counts.get(p.id) || 0} items · updated ${esc(fmtDay(p.updatedAt || p.createdAt))}</div>
        </div>
        <div class="small gold-t">${fmtDist(p.d)}</div>
      </a>`).join('') : `<div class="empty"><div class="big">📁</div><p>${projects.length ? 'No matches.' : 'No projects yet. Create one at a job site and photos taken nearby will file themselves.'}</p></div>`;
  };
  view.innerHTML = `
    <input type="search" id="pq" placeholder="Search projects or addresses" value="${esc(projQuery)}" />
    <div class="chips" style="margin:12px 0">
      <button class="chip ${projSort === 'near' ? 'on' : ''}" data-s="near">📍 Nearest</button>
      <button class="chip ${projSort === 'recent' ? 'on' : ''}" data-s="recent">🕑 Recent</button>
    </div>
    <div class="list" id="plist"></div>`;
  $('#pq').oninput = (e) => { projQuery = e.target.value; draw(); };
  $$('[data-s]').forEach((b) => (b.onclick = () => { projSort = b.dataset.s; render(); }));
  draw();
  if (!lastFix) getFix().then((f) => f && location.hash === '#/projects' && draw());
}

async function viewProject(id, tab = 'photos') {
  const p = await db.get('projects', id);
  if (!p) { location.hash = '#/projects'; return; }
  setHeader(p.name, { back: '#/projects', actions: '<button class="icon-btn" id="editP" aria-label="Edit">✎</button>' });
  $('#editP').onclick = async () => { await editProject(p); render(); };
  const [photos, checklists, reports] = await Promise.all([db.byProject('photos', id), db.byProject('checklists', id), db.byProject('reports', id)]);
  photos.sort((a, b) => b.takenAt - a.takenAt);
  const pics = photos.filter((x) => x.kind === 'photo'), docs = photos.filter((x) => x.kind === 'doc');
  const tabs = [['photos', `Photos ${pics.length}`], ['docs', `Docs ${docs.length}`], ['checklists', `Lists ${checklists.length}`], ['reports', `Reports ${reports.length}`]];
  let body = '';
  if (tab === 'photos' || tab === 'docs') {
    const list = tab === 'photos' ? pics : docs;
    body = list.length ? `<div class="row" style="justify-content:flex-end"><button class="btn sm" id="shareAll">⇪ Share all</button></div>${photoGrid(list, null, { showProject: false })}`
      : `<div class="empty"><div class="big">${tab === 'photos' ? '📷' : '📄'}</div><p>No ${tab === 'photos' ? 'photos' : 'documents'} yet.</p></div>`;
  } else if (tab === 'checklists') {
    body = `<button class="btn gold block" id="newCl">＋ New checklist</button><div class="list" style="margin-top:12px">${checklists.sort((a, b) => b.createdAt - a.createdAt).map((c) => {
      const done = c.items.filter((i) => i.done).length;
      return `<a class="card" href="#/checklist/${c.id}" style="display:block;text-decoration:none;color:inherit">
        <div class="row"><b class="grow">${esc(c.title)}</b><span class="small ${done === c.items.length && c.items.length ? 'gold-t' : 'muted'}">${done}/${c.items.length}</span></div>
        <div class="progress" style="margin-top:10px"><i style="width:${c.items.length ? (done / c.items.length) * 100 : 0}%"></i></div></a>`;
    }).join('')}</div>`;
  } else {
    body = `<button class="btn gold block" id="newRep">＋ New photo report</button><div class="list" style="margin-top:12px">${reports.sort((a, b) => b.createdAt - a.createdAt).map((r) => `
      <a class="card" href="#/report/${r.id}" style="display:block;text-decoration:none;color:inherit">
        <b>${esc(r.title)}</b><div class="small muted">${r.photoIds.length} photos · ${esc(fmtTime(r.createdAt))}</div></a>`).join('')}</div>`;
  }
  view.innerHTML = `
    <div class="small muted">${esc(p.address || '')}</div>
    <div class="row wrap small" style="margin-top:4px">
      ${p.lat != null ? `<a href="${mapsLink(p.lat, p.lng)}" target="_blank" rel="noopener">Open in Maps</a>` : '<span class="muted">No GPS set</span>'}
      ${lastFix && p.lat != null ? `<span class="muted">· ${fmtDist(distM(lastFix, p))} away</span>` : ''}
    </div>
    <div class="actions3" style="margin-top:14px">
      <button class="btn" data-c="photo"><b>📷</b>Photo</button>
      <button class="btn" data-c="doc"><b>📄</b>Scan doc</button>
      <button class="btn" data-c="lib"><b>🖼️</b>Upload</button>
    </div>
    <div class="tabs">${tabs.map(([k, l]) => `<a href="#/project/${id}/${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</div>
    ${body}`;
  $$('[data-c]').forEach((b) => (b.onclick = () => startCapture(b.dataset.c === 'doc' ? 'doc' : 'photo', { projectId: id, library: b.dataset.c === 'lib' })));
  $('#shareAll')?.addEventListener('click', () => shareFiles((tab === 'photos' ? pics : docs).map((x) => ({ blob: x.blob, name: fileName(x, p) }))));
  $('#newCl')?.addEventListener('click', () => newChecklist(id));
  $('#newRep')?.addEventListener('click', () => newReport(id));
}

async function viewPhoto(id) {
  const ph = await db.get('photos', id);
  if (!ph) { history.back(); return; }
  const proj = await db.get('projects', ph.projectId);
  const s = await getSettings();
  setHeader(ph.kind === 'doc' ? 'Document' : 'Photo', { back: true });
  view.innerHTML = `
    <div class="viewer"><img src="${urlOf(ph.blob)}" alt="" /></div>
    <div class="toolbar" style="margin-top:6px">
      <button class="tool" id="aAnno">✏️ Annotate</button>
      <button class="tool" id="aShare">⇪ Share</button>
      <button class="tool" id="aMove">📁 Move</button>
      ${ph.original ? '<button class="tool" id="aRevert">↺ Original</button>' : ''}
      <button class="tool" id="aDel" style="color:var(--danger)">🗑 Delete</button>
    </div>
    <dl class="meta card">
      <dt>Project</dt><dd><a href="#/project/${ph.projectId}">${esc(proj?.name || '—')}</a></dd>
      <dt>Taken</dt><dd>${esc(fmtTime(ph.takenAt))}</dd>
      <dt>By</dt><dd>${esc(ph.author || '—')}</dd>
      <dt>GPS</dt><dd>${ph.lat != null ? `<a href="${mapsLink(ph.lat, ph.lng)}" target="_blank" rel="noopener">${ph.lat.toFixed(6)}, ${ph.lng.toFixed(6)}</a> <span class="muted small">±${Math.round(ph.acc * FT)} ft</span>` : 'Unavailable'}</dd>
    </dl>
    <div class="section-title">Tags</div>
    <div class="row wrap" id="tags">${ph.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}<button class="btn sm" id="editTags">${ph.tags.length ? 'Edit' : '＋ Add tags'}</button></div>
    <div class="section-title">Comments</div>
    <div class="list">${ph.comments.map((c) => `<div class="comment"><b>${esc(c.by || 'Me')}</b> <span class="tiny muted">${esc(fmtTime(c.at))}</span><div>${esc(c.text)}</div></div>`).join('') || '<p class="small muted">No comments yet.</p>'}</div>
    <div class="row" style="margin-top:10px"><input type="text" id="cText" class="grow" placeholder="Add a comment…" /><button class="btn gold" id="cAdd">Post</button></div>
  `;
  $('#aAnno').onclick = () => (location.hash = `#/annotate/${id}`);
  $('#aShare').onclick = () => shareFiles([{ blob: ph.blob, name: fileName(ph, proj) }]);
  $('#aMove').onclick = async () => {
    cap.mode = ph.kind;
    const pid = await pickProject({ lat: ph.lat, lng: ph.lng });
    if (pid && pid !== ph.projectId) { ph.projectId = pid; await db.put('photos', ph); toast('Moved'); emitChange(); render(); }
  };
  $('#aRevert')?.addEventListener('click', async () => {
    if (!confirm('Remove all annotations and restore the original?')) return;
    ph.blob = ph.original; ph.original = null; ph.ops = [];
    ph.thumb = await canvasBlob(toCanvas(await loadImage(ph.blob), 480), 0.75);
    await db.put('photos', ph); render();
  });
  $('#aDel').onclick = async () => {
    if (!confirm('Delete this item permanently?')) return;
    await db.del('photos', id);
    for (const c of await db.byProject('checklists', ph.projectId)) {
      let changed = false;
      c.items.forEach((i) => { if (i.photoIds?.includes(id)) { i.photoIds = i.photoIds.filter((x) => x !== id); changed = true; } });
      if (changed) await db.put('checklists', c);
    }
    toast('Deleted'); emitChange(); history.back();
  };
  $('#editTags').onclick = async () => {
    const v = prompt('Tags (comma separated)', ph.tags.join(', '));
    if (v == null) return;
    ph.tags = [...new Set(v.split(',').map((t) => t.trim()).filter(Boolean))];
    await db.put('photos', ph); render();
  };
  const post = async () => {
    const text = $('#cText').value.trim();
    if (!text) return;
    const c = { text, at: Date.now(), by: s.userName || 'Me' };
    ph.comments.push(c);
    await db.put('photos', ph);
    sendWebhook('photo.commented', { project: projPayload(proj), photoId: ph.id, comment: c }, s);
    render();
  };
  $('#cAdd').onclick = post;
  $('#cText').onkeydown = (e) => e.key === 'Enter' && post();
}

/* Annotation editor */
const COLORS = ['#E5484D', '#FFD60A', '#3FB950', '#2F81F7', '#FFFFFF', '#000000'];
async function viewAnnotate(id) {
  const ph = await db.get('photos', id);
  if (!ph) { history.back(); return; }
  setHeader('Annotate', { back: true, actions: '<button class="btn sm gold" id="annSave">Save</button>' });
  const base = await loadImage(ph.original || ph.blob);
  const canvas = toCanvas(base, 2400);
  const baseCanvas = toCanvas(canvas, 2400);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, U = Math.max(W, H) / 1000;
  const ops = (ph.ops || []).map((o) => ({ ...o }));
  let tool = 'arrow', color = COLORS[0], size = 6, cur = null;

  view.innerHTML = `
    <div class="editor" id="ed"></div>
    <div class="toolbar">
      ${[['pen', '✎'], ['arrow', '↗'], ['rect', '▭'], ['ellipse', '◯'], ['text', 'T']].map(([k, l]) => `<button class="tool ${k === tool ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}
      <button class="tool" id="undo">↶ Undo</button>
      <button class="tool" id="clr">Clear</button>
    </div>
    <div class="toolbar">
      ${COLORS.map((c) => `<button class="swatch ${c === color ? 'on' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')}
      <select id="sz" style="width:auto;min-height:36px;margin-left:auto">
        <option value="3">Thin</option><option value="6" selected>Medium</option><option value="11">Thick</option>
      </select>
    </div>
    <p class="tiny muted">Drag on the photo to draw. Tap with the T tool to add a label.</p>`;
  $('#ed').appendChild(canvas);

  const drawOp = (o) => {
    const P = (pt) => [pt[0] * W, pt[1] * H];
    const lw = o.w * U;
    ctx.strokeStyle = ctx.fillStyle = o.c;
    ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    if (o.t === 'pen') {
      o.pts.forEach((pt, i) => { const [x, y] = P(pt); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
    } else if (o.t === 'arrow') {
      const [x1, y1] = P(o.a), [x2, y2] = P(o.b);
      const ang = Math.atan2(y2 - y1, x2 - x1), hl = Math.max(lw * 4, 14 * U);
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - hl * Math.cos(ang - 0.45), y2 - hl * Math.sin(ang - 0.45));
      ctx.lineTo(x2 - hl * Math.cos(ang + 0.45), y2 - hl * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
    } else if (o.t === 'rect') {
      const [x1, y1] = P(o.a), [x2, y2] = P(o.b);
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    } else if (o.t === 'ellipse') {
      const [x1, y1] = P(o.a), [x2, y2] = P(o.b);
      ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (o.t === 'text') {
      const [x, y] = P(o.a), fs = o.w * U * 6;
      ctx.font = `800 ${fs}px -apple-system, Segoe UI, Roboto, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.lineWidth = fs / 6; ctx.strokeStyle = o.c === '#000000' ? '#fff' : '#000';
      ctx.strokeText(o.text, x, y); ctx.fillText(o.text, x, y);
    }
  };
  const redraw = () => { ctx.drawImage(baseCanvas, 0, 0); ops.forEach(drawOp); if (cur) drawOp(cur); };
  redraw();

  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const pt = pos(e);
    if (tool === 'text') {
      const text = prompt('Label text');
      if (text) { ops.push({ t: 'text', c: color, w: size, a: pt, text }); redraw(); }
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    cur = tool === 'pen' ? { t: 'pen', c: color, w: size, pts: [pt] } : { t: tool, c: color, w: size, a: pt, b: pt };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!cur) return;
    const pt = pos(e);
    if (cur.t === 'pen') cur.pts.push(pt); else cur.b = pt;
    redraw();
  });
  const end = () => { if (cur) { ops.push(cur); cur = null; redraw(); } };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  $$('[data-t]').forEach((b) => (b.onclick = () => { tool = b.dataset.t; $$('[data-t]').forEach((x) => x.classList.toggle('on', x === b)); }));
  $$('[data-c]').forEach((b) => (b.onclick = () => { color = b.dataset.c; $$('[data-c]').forEach((x) => x.classList.toggle('on', x === b)); }));
  $('#sz').onchange = (e) => (size = +e.target.value);
  $('#undo').onclick = () => { ops.pop(); redraw(); };
  $('#clr').onclick = () => { ops.length = 0; redraw(); };
  $('#annSave').onclick = async () => {
    $('#annSave').disabled = true;
    if (!ph.original) ph.original = ph.blob;
    ph.ops = ops;
    ph.blob = ops.length ? await canvasBlob(canvas, 0.88) : ph.original;
    if (!ops.length) ph.original = null;
    ph.thumb = await canvasBlob(toCanvas(canvas, 480), 0.75);
    await db.put('photos', ph);
    toast('Annotations saved'); emitChange();
    history.back();
  };
}

/* Document scanner */
let pendingScan = null;
async function viewScan() {
  if (!pendingScan) { location.hash = '#/feed'; return; }
  const job = pendingScan;
  setHeader('Scan document', { back: true });
  const src = toCanvas(await loadImage(job.blob), 2400);
  const disp = toCanvas(src, 1200);
  const k = src.width / disp.width;
  const ins = 0.06;
  const q = [[ins, ins], [1 - ins, ins], [1 - ins, 1 - ins], [ins, 1 - ins]].map(([x, y]) => ({ x: x * disp.width, y: y * disp.height }));

  view.innerHTML = `
    <div class="editor" style="text-align:center"><div id="scanWrap"></div></div>
    <p class="small muted" style="margin:12px 0">Drag the 4 gold corners to the edges of the page.</p>
    <div class="row"><button class="btn grow" id="scReset">Reset</button><button class="btn gold grow" id="scNext">Next →</button></div>`;
  const wrap = $('#scanWrap');
  wrap.appendChild(disp);
  wrap.insertAdjacentHTML('beforeend', `<svg viewBox="0 0 ${disp.width} ${disp.height}" preserveAspectRatio="none"><polygon id="scPoly" fill="rgba(201,168,76,.15)" stroke="#C9A84C" stroke-width="${disp.width / 250}"/></svg>`);
  const handles = q.map((pt, i) => { const h = document.createElement('div'); h.className = 'handle'; h.dataset.i = i; wrap.appendChild(h); return h; });
  const place = () => {
    const sx = disp.clientWidth / disp.width, sy = disp.clientHeight / disp.height;
    handles.forEach((h, i) => { h.style.left = `${q[i].x * sx}px`; h.style.top = `${q[i].y * sy}px`; });
    $('#scPoly').setAttribute('points', q.map((p) => `${p.x},${p.y}`).join(' '));
  };
  requestAnimationFrame(place);
  window.addEventListener('resize', place);
  cleanup = () => window.removeEventListener('resize', place);
  handles.forEach((h, i) => {
    h.addEventListener('pointerdown', (e) => { e.preventDefault(); h.setPointerCapture(e.pointerId); });
    h.addEventListener('pointermove', (e) => {
      if (!h.hasPointerCapture(e.pointerId)) return;
      const r = disp.getBoundingClientRect();
      q[i].x = Math.max(0, Math.min(disp.width, ((e.clientX - r.left) / r.width) * disp.width));
      q[i].y = Math.max(0, Math.min(disp.height, ((e.clientY - r.top) / r.height) * disp.height));
      place();
    });
  });
  $('#scReset').onclick = () => {
    [[ins, ins], [1 - ins, ins], [1 - ins, 1 - ins], [ins, 1 - ins]].forEach(([x, y], i) => { q[i].x = x * disp.width; q[i].y = y * disp.height; });
    place();
  };
  $('#scNext').onclick = async () => {
    $('#scNext').disabled = true; $('#scNext').textContent = 'Processing…';
    await new Promise((r) => setTimeout(r, 30));
    const warped = warpQuad(src, q.map((p) => ({ x: p.x * k, y: p.y * k })));
    scanStep2(job, warped);
  };
}
function scanStep2(job, warped) {
  let mode = 'gray', out = applyDocFilter(warped, mode);
  view.innerHTML = `
    <div class="editor" id="scOut" style="padding:10px;background:#222"></div>
    <div class="chips" style="margin:12px 0">
      ${[['color', 'Color'], ['gray', 'Enhanced'], ['bw', 'Black & White']].map(([k, l]) => `<button class="chip ${k === mode ? 'on' : ''}" data-m="${k}">${l}</button>`).join('')}
    </div>
    <div class="row"><button class="btn grow" id="scBack">← Recrop</button><button class="btn gold grow" id="scSave">Save document</button></div>`;
  const show = () => { $('#scOut').innerHTML = ''; out.style.cssText = 'width:100%;height:auto;max-height:62vh;object-fit:contain;display:block;margin:0 auto'; $('#scOut').appendChild(out); };
  show();
  $$('[data-m]').forEach((b) => (b.onclick = () => {
    mode = b.dataset.m; out = applyDocFilter(warped, mode); show();
    $$('[data-m]').forEach((x) => x.classList.toggle('on', x === b));
  }));
  $('#scBack').onclick = () => render();
  $('#scSave').onclick = async () => {
    $('#scSave').disabled = true;
    const ph = await savePhoto(out, { projectId: job.projectId, fix: job.fix, kind: 'doc' });
    pendingScan = null;
    await job.onSaved?.([ph.id]);
    toast('Document saved'); emitChange();
    location.replace(`#/project/${job.projectId}/docs`);
  };
}

/* Checklists */
async function newChecklist(projectId) {
  const tpls = (await db.all('templates')).filter((t) => t.type === 'checklist');
  sheet(`
    <h2>New checklist</h2>
    <button class="opt" data-blank><span class="ic">＋</span><b class="grow">Blank checklist</b></button>
    ${tpls.length ? '<div class="section-title">From template</div>' : ''}
    ${tpls.map((t) => `<button class="opt" data-tpl="${t.id}"><span class="ic">☑︎</span><span class="grow"><b>${esc(t.name)}</b><div class="small muted">${t.items.length} items</div></span></button>`).join('')}
    <a class="btn ghost block" href="#/templates" style="margin-top:10px">Manage templates</a>
  `, (el, close) => {
    const create = async (title, items) => {
      const c = { id: uid(), projectId, title, createdAt: Date.now(), items: items.map((i) => ({ id: uid(), text: i.text, photoRequired: !!i.photoRequired, done: false, note: '', photoIds: [] })) };
      await db.put('checklists', c);
      close(); location.hash = `#/checklist/${c.id}`;
    };
    $('[data-blank]', el).onclick = () => { const t = prompt('Checklist name'); if (t) create(t, []); };
    $$('[data-tpl]', el).forEach((b) => (b.onclick = () => { const t = tpls.find((x) => x.id === b.dataset.tpl); create(t.name, t.items); }));
    $('a', el).onclick = close;
  });
}
async function viewChecklist(id) {
  const c = await db.get('checklists', id);
  if (!c) { history.back(); return; }
  const proj = await db.get('projects', c.projectId);
  setHeader(c.title, { back: `#/project/${c.projectId}/checklists`, actions: '<button class="icon-btn" id="clMenu">⋯</button>' });
  const photoMap = new Map((await db.byProject('photos', c.projectId)).map((p) => [p.id, p]));
  const done = c.items.filter((i) => i.done).length;
  const save = async () => {
    const wasComplete = c.completedAt;
    c.completedAt = c.items.length && c.items.every((i) => i.done) ? (c.completedAt || Date.now()) : null;
    await db.put('checklists', c);
    if (c.completedAt && !wasComplete) {
      toast('Checklist complete ✓');
      sendWebhook('checklist.completed', { project: projPayload(proj), checklist: { id: c.id, title: c.title, items: c.items.map(({ text, done, note }) => ({ text, done, note })) } });
    }
  };
  view.innerHTML = `
    <div class="small muted"><a href="#/project/${c.projectId}">${esc(proj?.name || '')}</a></div>
    <div class="row" style="margin:10px 0 6px"><div class="progress grow"><i style="width:${c.items.length ? (done / c.items.length) * 100 : 0}%"></i></div><b class="small">${done}/${c.items.length}</b></div>
    <div class="list" style="margin-top:14px">${c.items.map((i) => `
      <div class="ci ${i.done ? 'done' : ''}" data-i="${i.id}">
        <button class="box" data-toggle>${i.done ? '✓' : ''}</button>
        <div class="grow">
          <div class="txt">${esc(i.text)} ${i.photoRequired ? '<span class="tag" style="font-size:10px">📷 required</span>' : ''}</div>
          ${i.note ? `<div class="small muted" style="margin-top:4px">📝 ${esc(i.note)}</div>` : ''}
          ${i.photoIds.length ? `<div class="thumbs">${i.photoIds.map((pid) => photoMap.get(pid)).filter(Boolean).map((p) => `<a href="#/photo/${p.id}"><img src="${urlOf(p.thumb)}" alt="" /></a>`).join('')}</div>` : ''}
        </div>
        <button class="icon-btn" data-photo aria-label="Add photo">📷</button>
        <button class="icon-btn" data-more aria-label="More">⋯</button>
      </div>`).join('')}
    </div>
    <div class="row" style="margin-top:12px"><input type="text" id="newItem" class="grow" placeholder="Add an item…" /><button class="btn gold" id="addItem">Add</button></div>`;
  $$('.ci').forEach((row) => {
    const item = c.items.find((i) => i.id === row.dataset.i);
    $('[data-toggle]', row).onclick = async () => {
      if (!item.done && item.photoRequired && !item.photoIds.length) return toast('This item needs a photo first — tap 📷');
      item.done = !item.done; await save(); render();
    };
    $('[data-photo]', row).onclick = () => startCapture('photo', {
      projectId: c.projectId,
      onSaved: async (ids) => {
        const fresh = await db.get('checklists', id);
        const it = fresh.items.find((x) => x.id === item.id);
        it.photoIds.push(...ids);
        if (it.photoRequired) it.done = true;
        Object.assign(c, fresh); await save(); render();
      },
    });
    $('[data-more]', row).onclick = () => sheet(`
      <h2>${esc(item.text)}</h2>
      <button class="opt" data-a="note"><span class="ic">📝</span><b>${item.note ? 'Edit note' : 'Add note'}</b></button>
      <button class="opt" data-a="rename"><span class="ic">✎</span><b>Rename</b></button>
      <button class="opt" data-a="req"><span class="ic">📷</span><b>${item.photoRequired ? 'Photo not required' : 'Require a photo'}</b></button>
      <button class="opt" data-a="del" style="color:var(--danger)"><span class="ic">🗑</span><b>Delete item</b></button>
    `, (el, close) => $$('[data-a]', el).forEach((b) => (b.onclick = async () => {
      close();
      const a = b.dataset.a;
      if (a === 'note') { const v = prompt('Note', item.note); if (v == null) return; item.note = v.trim(); }
      if (a === 'rename') { const v = prompt('Item', item.text); if (!v) return; item.text = v.trim(); }
      if (a === 'req') item.photoRequired = !item.photoRequired;
      if (a === 'del') c.items = c.items.filter((x) => x !== item);
      await save(); render();
    })));
  });
  const add = async () => {
    const t = $('#newItem').value.trim();
    if (!t) return;
    c.items.push({ id: uid(), text: t, photoRequired: false, done: false, note: '', photoIds: [] });
    await save(); render();
    setTimeout(() => $('#newItem')?.focus(), 50);
  };
  $('#addItem').onclick = add;
  $('#newItem').onkeydown = (e) => e.key === 'Enter' && add();
  $('#clMenu').onclick = () => sheet(`
    <h2>${esc(c.title)}</h2>
    <button class="opt" data-a="rename"><span class="ic">✎</span><b>Rename</b></button>
    <button class="opt" data-a="tpl"><span class="ic">⭐</span><b>Save as template</b></button>
    <button class="opt" data-a="del" style="color:var(--danger)"><span class="ic">🗑</span><b>Delete checklist</b></button>
  `, (el, close) => $$('[data-a]', el).forEach((b) => (b.onclick = async () => {
    close();
    const a = b.dataset.a;
    if (a === 'rename') { const v = prompt('Checklist name', c.title); if (v) { c.title = v.trim(); await save(); render(); } }
    if (a === 'tpl') { await db.put('templates', { id: uid(), type: 'checklist', name: c.title, items: c.items.map(({ text, photoRequired }) => ({ text, photoRequired })) }); toast('Saved as template'); }
    if (a === 'del' && confirm('Delete this checklist?')) { await db.del('checklists', c.id); location.hash = `#/project/${c.projectId}/checklists`; }
  })));
}

/* Reports */
async function newReport(projectId) {
  const tpls = (await db.all('templates')).filter((t) => t.type === 'report');
  const proj = await db.get('projects', projectId);
  const make = async (t) => {
    const photos = (await db.byProject('photos', projectId)).sort((a, b) => a.takenAt - b.takenAt);
    const r = {
      id: uid(), projectId, createdAt: Date.now(),
      title: (t?.title || '{project} Photo Report').replace('{project}', proj.name),
      intro: t?.intro || '', layout: t?.layout || 2, showMeta: t?.showMeta ?? true, showComments: t?.showComments ?? true,
      includeChecklists: t?.includeChecklists ?? false,
      photoIds: photos.filter((p) => t?.includeDocs || p.kind === 'photo').map((p) => p.id),
    };
    await db.put('reports', r);
    location.hash = `#/report/${r.id}`;
  };
  if (!tpls.length) return make(null);
  sheet(`<h2>New report</h2>
    <button class="opt" data-blank><span class="ic">＋</span><b class="grow">Standard photo report</b></button>
    <div class="section-title">From template</div>
    ${tpls.map((t) => `<button class="opt" data-tpl="${t.id}"><span class="ic">📑</span><span class="grow"><b>${esc(t.name)}</b><div class="small muted">${t.layout} per row${t.includeChecklists ? ' · checklists' : ''}</div></span></button>`).join('')}
  `, (el, close) => {
    $('[data-blank]', el).onclick = () => { close(); make(null); };
    $$('[data-tpl]', el).forEach((b) => (b.onclick = () => { close(); make(tpls.find((x) => x.id === b.dataset.tpl)); }));
  });
}
async function viewReportBuilder(id) {
  const r = await db.get('reports', id);
  if (!r) { history.back(); return; }
  setHeader('Report builder', { back: `#/project/${r.projectId}/reports`, actions: '<button class="btn sm gold" id="rPrev">Preview</button>' });
  const photos = (await db.byProject('photos', r.projectId)).sort((a, b) => a.takenAt - b.takenAt);
  const sel = new Set(r.photoIds);
  view.innerHTML = `
    <div class="stack">
      <label class="field"><span>Report title</span><input type="text" id="rTitle" value="${esc(r.title)}" /></label>
      <label class="field"><span>Summary / notes</span><textarea id="rIntro" placeholder="Scope of work, findings, recommendations…">${esc(r.intro)}</textarea></label>
      <label class="field"><span>Photos per row</span>
        <select id="rLayout">${[1, 2, 3].map((n) => `<option value="${n}" ${r.layout == n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div class="card" style="padding:4px 14px">
        <label class="switch"><span>Show date, GPS & author</span><input type="checkbox" id="rMeta" ${r.showMeta ? 'checked' : ''} /></label>
        <label class="switch"><span>Show photo comments</span><input type="checkbox" id="rCom" ${r.showComments ? 'checked' : ''} /></label>
        <label class="switch"><span>Include checklists</span><input type="checkbox" id="rCl" ${r.includeChecklists ? 'checked' : ''} /></label>
      </div>
    </div>
    <div class="row" style="margin:22px 0 10px"><div class="section-title grow" style="margin:0">Photos (<span id="selN">${sel.size}</span>/${photos.length})</div>
      <button class="btn sm" id="rAll">All</button><button class="btn sm" id="rNone">None</button></div>
    <div class="grid">${photos.map((p) => `<button class="tile ${sel.has(p.id) ? 'sel' : 'unsel'}" data-p="${p.id}"><img src="${urlOf(p.thumb)}" alt="" />${p.kind === 'doc' ? '<span class="badge">📄</span>' : ''}</button>`).join('')}</div>
    <button class="btn ghost danger block" id="rDel" style="margin-top:22px">Delete report</button>`;
  const persist = async () => {
    Object.assign(r, {
      title: $('#rTitle').value, intro: $('#rIntro').value, layout: +$('#rLayout').value,
      showMeta: $('#rMeta').checked, showComments: $('#rCom').checked, includeChecklists: $('#rCl').checked,
      photoIds: photos.filter((p) => sel.has(p.id)).map((p) => p.id),
    });
    await db.put('reports', r);
  };
  $$('input, textarea, select', view).forEach((el) => el.addEventListener('change', persist));
  const syncTiles = () => { $$('[data-p]').forEach((t) => { t.classList.toggle('sel', sel.has(t.dataset.p)); t.classList.toggle('unsel', !sel.has(t.dataset.p)); }); $('#selN').textContent = sel.size; persist(); };
  $$('[data-p]').forEach((t) => (t.onclick = () => { sel.has(t.dataset.p) ? sel.delete(t.dataset.p) : sel.add(t.dataset.p); syncTiles(); }));
  $('#rAll').onclick = () => { photos.forEach((p) => sel.add(p.id)); syncTiles(); };
  $('#rNone').onclick = () => { sel.clear(); syncTiles(); };
  $('#rPrev').onclick = async () => { await persist(); location.hash = `#/report/${id}/view`; };
  $('#rDel').onclick = async () => { if (confirm('Delete this report?')) { await db.del('reports', id); location.hash = `#/project/${r.projectId}/reports`; } };
}
async function viewReport(id) {
  const r = await db.get('reports', id);
  if (!r) { history.back(); return; }
  const [proj, s, allPhotos, checklists] = await Promise.all([db.get('projects', r.projectId), getSettings(), db.byProject('photos', r.projectId), r.includeChecklists ? db.byProject('checklists', r.projectId) : []]);
  const pm = new Map(allPhotos.map((p) => [p.id, p]));
  const photos = r.photoIds.map((x) => pm.get(x)).filter(Boolean);
  setHeader('Report', { back: `#/report/${id}`, actions: '<button class="btn sm gold" id="rPrint">Save PDF</button>' });
  const dataUrls = await Promise.all(photos.map((p) => blobToDataURL(p.blob)));
  view.innerHTML = `
    <p class="small muted no-print" style="margin-bottom:12px">Tap <b>Save PDF</b> → in the print dialog, choose <b>Save to Files</b> or <b>Share</b> (on iPhone, pinch out on the preview to get a PDF).</p>
    <article class="report">
      <header>
        <div><div class="co">${esc(s.company || 'Photo Report')}</div><h1>${esc(r.title)}</h1>
          <div style="font-size:13px;color:#555;margin-top:4px">${esc(proj?.name || '')}${proj?.address ? ' — ' + esc(proj.address) : ''}</div></div>
        <div style="font-size:12px;color:#555;text-align:right;white-space:nowrap">${esc(new Date().toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' }))}<br>${photos.length} photos</div>
      </header>
      ${r.intro ? `<div class="intro">${esc(r.intro)}</div>` : ''}
      ${photos.length ? `<h2>Photos</h2><div class="rgrid" style="grid-template-columns:repeat(${r.layout},1fr)">${photos.map((p, i) => `
        <figure><img src="${dataUrls[i]}" alt="" />
          ${r.showMeta ? `<figcaption>${esc(fmtTime(p.takenAt))}${p.author ? ' · ' + esc(p.author) : ''}${p.lat != null ? ` · ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : ''}${p.tags.length ? ' · ' + esc(p.tags.join(', ')) : ''}</figcaption>` : ''}
          ${r.showComments && p.comments.length ? `<figcaption>${p.comments.map((c) => `<b>${esc(c.by)}:</b> ${esc(c.text)}`).join('<br>')}</figcaption>` : ''}
        </figure>`).join('')}</div>` : ''}
      ${checklists.map((c) => `<h2>${esc(c.title)} (${c.items.filter((i) => i.done).length}/${c.items.length})</h2>
        ${c.items.map((i) => `<div class="rcheck">${i.done ? '☑' : '☐'} ${esc(i.text)}${i.note ? ` <span style="color:#666">— ${esc(i.note)}</span>` : ''}</div>`).join('')}`).join('')}
      <div class="foot">Generated ${esc(fmtTime(Date.now()))}${s.userName ? ' by ' + esc(s.userName) : ''}. Photos are GPS and time-stamped at capture.</div>
    </article>`;
  $('#rPrint').onclick = () => {
    sendWebhook('report.generated', { project: projPayload(proj), report: { id: r.id, title: r.title, photoCount: photos.length } }, s);
    window.print();
  };
}

/* Map */
let leafletP;
function loadLeaflet() {
  return (leafletP ||= new Promise((res, rej) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    js.onload = () => res(window.L); js.onerror = () => { leafletP = null; rej(); };
    document.head.appendChild(js);
  }));
}
async function viewMap() {
  setHeader('Map');
  const projects = (await db.all('projects')).filter((p) => p.lat != null);
  view.innerHTML = `<div id="mapEl"></div><p class="small muted" style="margin-top:10px">${projects.length} project${projects.length === 1 ? '' : 's'} with a GPS location. Tap a pin to open it.</p>`;
  let L;
  try { L = await loadLeaflet(); } catch { $('#mapEl').innerHTML = '<div class="empty">Map needs an internet connection.</div>'; return; }
  if (!$('#mapEl')) return;
  const map = L.map('mapEl', { zoomControl: false });
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
  const icon = L.divIcon({ className: '', html: '<div style="width:22px;height:22px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:#C9A84C;border:3px solid #0A0A1A;box-shadow:0 2px 6px rgba(0,0,0,.5)"></div>', iconSize: [22, 22], iconAnchor: [11, 22] });
  const pts = projects.map((p) => {
    L.marker([p.lat, p.lng], { icon }).addTo(map).bindPopup(`<b>${esc(p.name)}</b><br>${esc(p.address || '')}<br><a href="#/project/${p.id}">Open project →</a>`);
    return [p.lat, p.lng];
  });
  const fix = lastFix || (await getFix(5000));
  if (fix) { L.circleMarker([fix.lat, fix.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2F81F7', fillOpacity: 1 }).addTo(map); pts.push([fix.lat, fix.lng]); }
  if (pts.length > 1) map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
  else map.setView(pts[0] || [39.5, -98.35], pts.length ? 15 : 4);
  cleanup = () => map.remove();
}

/* Settings / integrations */
async function viewSettings() {
  setHeader('Settings');
  const s = await getSettings();
  const [nPhotos, nProj] = [(await db.all('photos')).length, (await db.all('projects')).length];
  const est = await navigator.storage?.estimate?.().catch(() => null);
  view.innerHTML = `
    <div class="section-title" style="margin-top:0">Profile</div>
    <div class="card stack">
      <label class="field"><span>Your name (shown on photos & comments)</span><input type="text" id="sName" value="${esc(s.userName)}" /></label>
      <label class="field"><span>Company name (shown on stamps & reports)</span><input type="text" id="sCo" value="${esc(s.company)}" /></label>
    </div>
    <div class="section-title">Camera</div>
    <div class="card" style="padding:4px 14px">
      <label class="switch"><span>Stamp date, time & GPS on photos</span><input type="checkbox" id="sStamp" ${s.stamp ? 'checked' : ''} /></label>
      <label class="switch"><span>Auto-file photos to nearest project</span><input type="checkbox" id="sAuto" ${s.autoFile ? 'checked' : ''} /></label>
      <label class="field" style="padding:6px 0 12px"><span>Auto-file radius</span>
        <select id="sRad">${[150, 300, 500, 1000, 2000].map((v) => `<option value="${v}" ${s.radiusFt == v ? 'selected' : ''}>${v} ft</option>`).join('')}</select></label>
    </div>
    <div class="section-title">Templates</div>
    <a class="card proj" href="#/templates"><div class="cover">⭐</div><div class="grow"><h4>Checklist & report templates</h4><div class="small muted">Reusable lists and report layouts</div></div><span class="gold-t">›</span></a>

    <div class="section-title">Integrations</div>
    <div class="card stack">
      <p class="small muted">Send every new photo, document, comment, completed checklist and report to a webhook. Point it at <b>Make.com</b>, <b>Zapier</b>, <b>GoHighLevel</b> or <b>n8n</b> to push jobs into your CRM / FSM (JobNimbus, AccuLynx, ServiceTitan, Jobber, HubSpot, Salesforce and more).</p>
      <label class="field"><span>Webhook URL</span><input type="url" id="sHook" value="${esc(s.webhookUrl)}" placeholder="https://hook.us1.make.com/…" /></label>
      <label class="switch"><span>Include full image (base64)</span><input type="checkbox" id="sImg" ${s.webhookImages ? 'checked' : ''} /></label>
      <button class="btn block" id="sTest">Send test event</button>
    </div>

    <div class="section-title">Data</div>
    <div class="card stack">
      <div class="small muted">${nProj} projects · ${nPhotos} photos & docs${est ? ` · ${(est.usage / 1048576).toFixed(1)} MB used` : ''}. Everything is stored on this device.</div>
      <button class="btn block" id="sPersist">🔒 Keep data from being cleared</button>
      <button class="btn block" id="sCsv">Export photo log (CSV)</button>
      <button class="btn block" id="sBackup">Export full backup</button>
      <label class="btn block">Restore backup<input type="file" id="sRestore" accept="application/json,.json" hidden /></label>
      <button class="btn ghost danger block" id="sWipe">Erase all data</button>
    </div>
    <p class="tiny muted" style="text-align:center;margin-top:20px">FieldCam · install it: Share → Add to Home Screen</p>`;
  const persist = async () => {
    await saveSettings({
      ...s, userName: $('#sName').value.trim(), company: $('#sCo').value.trim(), stamp: $('#sStamp').checked, autoFile: $('#sAuto').checked,
      radiusFt: +$('#sRad').value, webhookUrl: $('#sHook').value.trim(), webhookImages: $('#sImg').checked,
    });
    toast('Saved', 1000);
  };
  $$('input:not([type=file]), select', view).forEach((el) => el.addEventListener('change', persist));
  $('#sTest').onclick = async () => {
    await persist();
    if (!$('#sHook').value.trim()) return toast('Enter a webhook URL first');
    const ok = await sendWebhook('test', { message: 'FieldCam webhook test' });
    toast(ok ? 'Test event sent' : 'Could not reach webhook');
  };
  $('#sPersist').onclick = async () => {
    const ok = await navigator.storage?.persist?.();
    toast(ok ? 'Storage marked persistent' : 'Browser declined — add FieldCam to your Home Screen for best results');
  };
  $('#sCsv').onclick = async () => {
    const [photos, projects] = await Promise.all([db.all('photos'), db.all('projects')]);
    const pm = new Map(projects.map((p) => [p.id, p]));
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['id', 'type', 'project', 'address', 'taken_at', 'latitude', 'longitude', 'accuracy_ft', 'author', 'tags', 'comments']]
      .concat(photos.sort((a, b) => a.takenAt - b.takenAt).map((p) => [p.id, p.kind, pm.get(p.projectId)?.name, pm.get(p.projectId)?.address, new Date(p.takenAt).toISOString(), p.lat, p.lng, p.acc ? Math.round(p.acc * FT) : '', p.author, p.tags.join('; '), p.comments.map((c) => `${c.by}: ${c.text}`).join(' | ')]));
    download(new Blob([rows.map((r) => r.map(q).join(',')).join('\n')], { type: 'text/csv' }), `fieldcam-photo-log-${new Date().toISOString().slice(0, 10)}.csv`);
  };
  $('#sBackup').onclick = async () => {
    toast('Building backup…', 10000);
    const out = { app: 'fieldcam', version: 1, exportedAt: new Date().toISOString() };
    for (const st of STORES) out[st] = await db.all(st);
    for (const p of out.photos) for (const k of ['blob', 'thumb', 'original']) if (p[k]) p[k] = await blobToDataURL(p[k]);
    download(new Blob([JSON.stringify(out)], { type: 'application/json' }), `fieldcam-backup-${new Date().toISOString().slice(0, 10)}.json`);
    toast('Backup downloaded');
  };
  $('#sRestore').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'fieldcam') throw new Error();
      if (!confirm('Merge this backup into the data on this device?')) return;
      for (const st of STORES) for (const rec of data[st] || []) {
        if (st === 'photos') for (const k of ['blob', 'thumb', 'original']) if (rec[k]) rec[k] = await dataURLToBlob(rec[k]);
        await db.put(st, rec);
      }
      toast('Backup restored'); emitChange(); render();
    } catch { toast('That file isn’t a FieldCam backup'); }
  };
  $('#sWipe').onclick = async () => {
    if (!confirm('Erase ALL projects, photos, checklists and reports on this device? This cannot be undone.')) return;
    for (const st of STORES) if (st !== 'kv') await db.clear(st);
    await seedTemplates(true);
    toast('All data erased'); render();
  };
}

async function viewTemplates() {
  setHeader('Templates', { back: '#/settings' });
  const tpls = await db.all('templates');
  const cl = tpls.filter((t) => t.type === 'checklist'), rp = tpls.filter((t) => t.type === 'report');
  view.innerHTML = `
    <div class="row"><div class="section-title grow" style="margin-top:0">Checklist templates</div><button class="btn sm" id="newCT">＋ New</button></div>
    <div class="list">${cl.map((t) => `<button class="opt" data-e="${t.id}"><span class="ic">☑︎</span><span class="grow"><b>${esc(t.name)}</b><div class="small muted">${t.items.length} items · ${t.items.filter((i) => i.photoRequired).length} need photos</div></span></button>`).join('') || '<p class="small muted">None yet.</p>'}</div>
    <div class="row" style="margin-top:22px"><div class="section-title grow" style="margin:0">Report templates</div><button class="btn sm" id="newRT">＋ New</button></div>
    <div class="list" style="margin-top:10px">${rp.map((t) => `<button class="opt" data-e="${t.id}"><span class="ic">📑</span><span class="grow"><b>${esc(t.name)}</b><div class="small muted">${t.layout} per row${t.includeChecklists ? ' · includes checklists' : ''}</div></span></button>`).join('') || '<p class="small muted">None yet.</p>'}</div>`;
  $('#newCT').onclick = () => editTemplate({ id: uid(), type: 'checklist', name: '', items: [] }, true);
  $('#newRT').onclick = () => editTemplate({ id: uid(), type: 'report', name: '', title: '{project} Photo Report', intro: '', layout: 2, showMeta: true, showComments: true, includeChecklists: false, includeDocs: false }, true);
  $$('[data-e]').forEach((b) => (b.onclick = () => editTemplate(tpls.find((t) => t.id === b.dataset.e), false)));
}
function editTemplate(t, isNew) {
  const isCl = t.type === 'checklist';
  sheet(`
    <h2>${isNew ? 'New' : 'Edit'} ${isCl ? 'checklist' : 'report'} template</h2>
    <div class="stack">
      <label class="field"><span>Template name</span><input type="text" id="tName" value="${esc(t.name)}" /></label>
      ${isCl ? `<label class="field"><span>Items — one per line. Start a line with * to require a photo.</span>
        <textarea id="tItems" rows="9">${esc(t.items.map((i) => (i.photoRequired ? '* ' : '') + i.text).join('\n'))}</textarea></label>`
      : `<label class="field"><span>Report title ({project} = project name)</span><input type="text" id="tTitle" value="${esc(t.title)}" /></label>
        <label class="field"><span>Default summary text</span><textarea id="tIntro">${esc(t.intro)}</textarea></label>
        <label class="field"><span>Photos per row</span><select id="tLayout">${[1, 2, 3].map((n) => `<option ${t.layout == n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        <div class="card" style="padding:4px 14px">
          <label class="switch"><span>Show date, GPS & author</span><input type="checkbox" id="tMeta" ${t.showMeta ? 'checked' : ''} /></label>
          <label class="switch"><span>Show comments</span><input type="checkbox" id="tCom" ${t.showComments ? 'checked' : ''} /></label>
          <label class="switch"><span>Include checklists</span><input type="checkbox" id="tCl" ${t.includeChecklists ? 'checked' : ''} /></label>
          <label class="switch"><span>Include scanned documents</span><input type="checkbox" id="tDocs" ${t.includeDocs ? 'checked' : ''} /></label>
        </div>`}
      <button class="btn gold block" id="tSave">Save template</button>
      ${isNew ? '' : '<button class="btn ghost danger block" id="tDel">Delete template</button>'}
    </div>`, (el, close) => {
    $('#tSave', el).onclick = async () => {
      t.name = $('#tName', el).value.trim();
      if (!t.name) return toast('Name the template');
      if (isCl) {
        t.items = $('#tItems', el).value.split('\n').map((l) => l.trim()).filter(Boolean)
          .map((l) => ({ photoRequired: l.startsWith('*'), text: l.replace(/^\*\s*/, '') }));
      } else {
        Object.assign(t, { title: $('#tTitle', el).value, intro: $('#tIntro', el).value, layout: +$('#tLayout', el).value, showMeta: $('#tMeta', el).checked, showComments: $('#tCom', el).checked, includeChecklists: $('#tCl', el).checked, includeDocs: $('#tDocs', el).checked });
      }
      await db.put('templates', t); close(); render();
    };
    $('#tDel', el)?.addEventListener('click', async () => { if (confirm('Delete template?')) { await db.del('templates', t.id); close(); render(); } });
  });
}

async function seedTemplates(force = false) {
  const s = await db.get('kv', 'seeded');
  if (s && !force) return;
  const cl = (name, lines) => ({ id: uid(), type: 'checklist', name, items: lines.map((l) => ({ photoRequired: l.startsWith('*'), text: l.replace(/^\*\s*/, '') })) });
  const list = [
    cl('Pre-Job Walkthrough', ['* Front of property', '* Existing damage / conditions', 'Confirm scope with customer', 'Note access & parking', '* Utility shutoffs located', 'Material drop location agreed']),
    cl('Roof Inspection', ['* All four elevations', '* Shingle condition close-up', '* Flashing & penetrations', '* Gutters & downspouts', 'Check attic ventilation', '* Interior leak evidence', 'Measure / count squares']),
    cl('Job Completion', ['* Finished work — wide shot', '* Finished work — detail', '* Site cleaned up', 'Magnet sweep for nails', 'Customer walkthrough done', 'Customer signature collected']),
    cl('Daily Safety', ['PPE worn by all crew', 'Ladders secured', '* Fall protection in place', 'First aid kit on site', 'Hazards communicated']),
    { id: uid(), type: 'report', name: 'Inspection Report', title: '{project} — Inspection Report', intro: 'Findings:\n\nRecommendations:\n', layout: 2, showMeta: true, showComments: true, includeChecklists: true, includeDocs: false },
    { id: uid(), type: 'report', name: 'Before & After', title: '{project} — Before & After', intro: 'Thank you for choosing us. Below is a record of the work completed.', layout: 2, showMeta: false, showComments: false, includeChecklists: false, includeDocs: false },
    { id: uid(), type: 'report', name: 'Insurance Claim Photos', title: '{project} — Damage Documentation', intro: 'Date of loss:\nClaim #:\nAdjuster:\n', layout: 1, showMeta: true, showComments: true, includeChecklists: false, includeDocs: true },
  ];
  for (const t of list) await db.put('templates', t);
  await db.put('kv', { id: 'seeded', at: Date.now() });
}

/* ---------------- Router ---------------- */

let cleanup = null;
const routes = [
  [/^#\/feed$/, viewFeed],
  [/^#\/projects$/, viewProjects],
  [/^#\/project\/([^/]+)(?:\/(\w+))?$/, viewProject],
  [/^#\/photo\/([^/]+)$/, viewPhoto],
  [/^#\/annotate\/([^/]+)$/, viewAnnotate],
  [/^#\/scan$/, viewScan],
  [/^#\/checklist\/([^/]+)$/, viewChecklist],
  [/^#\/report\/([^/]+)$/, viewReportBuilder],
  [/^#\/report\/([^/]+)\/view$/, viewReport],
  [/^#\/map$/, viewMap],
  [/^#\/settings$/, viewSettings],
  [/^#\/templates$/, viewTemplates],
];
let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const h = location.hash || '#/feed';
  try { cleanup?.(); } catch {}
  cleanup = null;
  revokeAll();
  const nav = h.split('/')[1];
  $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav || (nav === 'project' && a.dataset.nav === 'projects')));
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      try { await fn(...m.slice(1)); } catch (e) { console.error(e); if (seq === renderSeq) view.innerHTML = `<div class="empty">Something went wrong.<br><span class="small">${esc(e.message)}</span></div>`; }
      return;
    }
  }
  location.replace('#/feed');
}
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); render(); });

(async function init() {
  await seedTemplates();
  if (!location.hash) location.replace('#/feed');
  render();
  getFix(6000);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
