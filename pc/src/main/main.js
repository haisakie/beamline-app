'use strict';
// Beamline desktop app: main process.
// - A Chromium browser (tabs are <webview>s in one shared, persistent session)
// - Ad and pop-up blocking for that session
// - The video finder, fed by the session's network traffic
// - The relay server, and Send to TV for Roku

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, session, Menu, shell, safeStorage, clipboard } = require('electron');
const { RokuLog } = require('../core/rokulog');
const rokudev = require('../core/rokudev');
const shield = require('../core/shield');
const firewall = require('../core/firewall');
const badsites = require('../core/badsites');
const { isNewer } = require('../core/updater');
const { spawn } = require('child_process');
const { Updater } = require('../core/updater');
const tvbrowse = require('./tvbrowse');
const pcAnnounce = require('./announce');
const vpnModule = require('./vpn');
let vpn = null;
const { RelayServer } = require('../core/relay');
const { VideoFinder } = require('../core/finder');
const hls = require('../core/hls');
const roku = require('../core/roku');
const dlna = require('../core/dlna');
const cast = require('../core/cast');

const PARTITION = 'persist:browse';
const finder = new VideoFinder();
const relay = new RelayServer({ port: 48650, ffmpegPath: ffmpegPath() }); // fixed, so TVs remember it

// FFmpeg repackages streams for DLNA TVs (copy only, never re-encodes).
function ffmpegPath() {
  try { return require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked'); } catch (_) { return 'ffmpeg'; }
}
let win = null;
let blocker = null;
const blockedCount = new Map(); // tabId -> number
const playback = new Map(); // ip -> { sid, mode, candidate, title, tabId, lastStatus }

// ---------- small persistent store (known TVs, their decoder abilities) ----------
const storePath = () => path.join(app.getPath('userData'), 'state.json');
let store = { tvs: {}, lastTv: '', recent: [], session: null };
function loadStore() {
  try { store = { ...store, ...JSON.parse(fs.readFileSync(storePath(), 'utf8')) }; } catch (_) { /* first run */ }
  for (const k of Object.keys(store.tvs)) if (!store.tvs[k].type) delete store.tvs[k]; // from 0.1.0
}
function saveStore() { try { fs.writeFileSync(storePath(), JSON.stringify(store)); } catch (_) { /* ignore */ } }
let saveTimer = null;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveStore, 5000); }

function send(channel, payload) { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); }

// ---------- ad blocker (Brave-level) ----------
// Ads, trackers, cookie banners, crypto miners and other annoyances: the
// uBlock Origin / EasyList / EasyPrivacy set plus AdGuard's tracker lists and
// HaGeZi's Multi PRO, with cosmetic filtering (hides leftover ad boxes) and
// scriptlets (defuse anti-adblock and in-page ad scripts).
const UBO = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/';
const AD_LISTS = [
  `${UBO}filters.txt`, `${UBO}badware.txt`, `${UBO}privacy.txt`, `${UBO}quick-fixes.txt`, `${UBO}unbreak.txt`,
  `${UBO}annoyances-cookies.txt`, `${UBO}resource-abuse.txt`,
  'https://filters.adtidy.org/extension/ublock/filters/3.txt',  // AdGuard Tracking Protection
  'https://filters.adtidy.org/extension/ublock/filters/17.txt', // AdGuard URL Tracking
  'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt',
];
// Malware, phishing and scam sites, blocked as whole pages (badsites.js)
// as well as inside pages.
const BAD_SITE_LISTS = [
  `${UBO}badware.txt`,
  'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-ag-online.txt',
  'https://malware-filter.gitlab.io/malware-filter/phishing-filter-ag.txt',
  'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/tif.medium.txt',
  'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/fake.txt',
  'https://raw.githubusercontent.com/durablenapkin/scamblocklist/master/adguard.txt',
  "https://raw.githubusercontent.com/DandelionSprout/adfilt/master/Dandelion%20Sprout's%20Anti-Malware%20List.txt",
];
const LIST_FRESH_MS = 12 * 3600 * 1000;
let adblock = null; // the @ghostery/adblocker-electron module
let badSites = new Set();
const listsDir = () => path.join(app.getPath('userData'), 'filters');

// One list, from the copy on disk if it's fresh, otherwise downloaded. If a
// download fails, the older copy is used, so one site being down never
// leaves Beamline without protection.
async function getList(url, { force = false } = {}) {
  const file = path.join(listsDir(), require('crypto').createHash('sha1').update(url).digest('hex') + '.txt');
  let st = null;
  try { st = await fs.promises.stat(file); } catch (_) { /* not saved yet */ }
  if (st && !force && Date.now() - st.mtimeMs < LIST_FRESH_MS) return fs.promises.readFile(file, 'utf8');
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = await r.text();
    if (text.length < 50) throw new Error('empty list');
    await fs.promises.mkdir(listsDir(), { recursive: true });
    await fs.promises.writeFile(file, text);
    return text;
  } catch (err) {
    if (st) return fs.promises.readFile(file, 'utf8');
    console.error('Filter list unavailable:', url, err.message);
    return null;
  }
}

async function loadLists(urls, opts) {
  const texts = await Promise.all(urls.map((u) => getList(u, opts).catch(() => null)));
  return { texts: texts.filter(Boolean), loaded: texts.filter(Boolean).length, total: urls.length };
}

async function buildBadSites(opts) {
  const { texts } = await loadLists(BAD_SITE_LISTS, opts);
  const set = new Set();
  for (const t of texts) badsites.parse(t, set);
  if (set.size) badSites = set;
}

async function buildBlocker(ses, opts = {}) {
  const { ElectronBlocker } = adblock;
  const engineFile = path.join(listsDir(), 'engine.bin');
  let next = null;
  if (!opts.force) {
    try {
      const st = await fs.promises.stat(engineFile);
      if (Date.now() - st.mtimeMs < LIST_FRESH_MS) next = ElectronBlocker.deserialize(await fs.promises.readFile(engineFile));
    } catch (_) { /* no saved engine, or from another version */ }
  }
  if (!next) {
    const { texts, loaded } = await loadLists([...(adblock.fullLists || []), ...AD_LISTS], opts);
    if (loaded >= 3) {
      next = ElectronBlocker.parse(texts.join('\n'), { enableCompression: true, loadCosmeticFilters: true, loadNetworkFilters: true, loadExtendedSelectors: true, enableHtmlFiltering: true });
    } else {
      next = await ElectronBlocker.fromPrebuiltFull(fetch); // offline on first start
    }
    try { await fs.promises.mkdir(listsDir(), { recursive: true }); await fs.promises.writeFile(engineFile, next.serialize()); } catch (_) { /* disk full */ }
  }
  // Sites where you turned the shield off stay off.
  try { for (const st of store.shieldOff || []) next.updateFromDiff({ added: [`@@||${st}^$document`] }); } catch (_) { /* older engine */ }
  if (blocker) { try { blocker.disableBlockingInSession(ses); } catch (_) { /* */ } }
  blocker = next;
  blocker.enableBlockingInSession(ses);
  blocker.on('request-blocked', (request) => countBlocked(request.tabId));
  blocker.on('request-redirected', (request) => countBlocked(request.tabId));
}

async function setupAdBlocker(ses) {
  try {
    adblock = require('@ghostery/adblocker-electron');
    await Promise.all([buildBlocker(ses), buildBadSites()]);
    // Lists change all the time (new scam sites appear hourly): refresh.
    setInterval(() => { buildBlocker(ses, { force: true }).catch(() => {}); buildBadSites({ force: true }).catch(() => {}); }, LIST_FRESH_MS);
  } catch (err) {
    console.error('Ad blocker failed to start:', err.message);
    send('notice', 'The ad blocker could not start. Restart Beamline to try again.');
  }
}

// ---------- Beamline Shield ----------
const gestures = new Map();     // tab -> { at, href } of your last real click or key press
const trustedSites = new Map(); // tab -> Set of sites you've been on in this tab
const shieldStats = new Map();  // tab -> { counts, log }
const allowedSites = new Map(); // tab -> Set of sites you allowed with "Allow"

function stats(id) {
  if (!shieldStats.has(id)) shieldStats.set(id, { counts: { ads: 0, popups: 0, redirects: 0, downloads: 0, traps: 0 }, log: [] });
  return shieldStats.get(id);
}
function shieldOffFor(url) { const st = shield.site(url); return !!st && (store.shieldOff || []).includes(st); }
function pageUrl(id) { const { webContents } = require('electron'); const wc = webContents.fromId(id); return wc ? wc.getURL() : ''; }

function record(id, kind, detail) {
  if (id === undefined || id === null) return;
  const st = stats(id);
  st.counts[kind] = (st.counts[kind] || 0) + 1;
  if (detail) st.log = [{ ...detail, kind, at: Date.now() }, ...st.log].slice(0, 30);
  const total = Object.values(st.counts).reduce((a, b) => a + b, 0);
  blockedCount.set(id, total);
  send('blocked-count', { tabId: id, count: total });
  send('shield-update', { tabId: id, counts: st.counts, log: st.log.slice(0, 6), off: shieldOffFor(pageUrl(id)) });
}

function countBlocked(id) { record(id, 'ads'); }

// Would the filter lists block this page from opening? Used for pop-ups,
// pop-unders and redirects. Same-site navigation is never blocked here.
function blockedNavigation(url, fromUrl, type = 'main_frame') {
  if (!blocker || !adblock || !/^https?:/i.test(url)) return false;
  try {
    const sameSite = fromUrl && new URL(url).hostname.split('.').slice(-2).join('.') === new URL(fromUrl).hostname.split('.').slice(-2).join('.');
    if (sameSite) return false;
    for (const t of [type, 'popup']) {
      try {
        const req = adblock.Request.fromRawDetails({ url, sourceUrl: fromUrl || '', type: t });
        if (blocker.match(req).match) return true;
      } catch (_) { /* type not supported by this version */ }
    }
  } catch (_) { /* bad URL */ }
  return false;
}

// ---------- Dangerous sites, fake checks and the clipboard ----------
const allowedBlocked = new Set(); // sites you chose to open anyway (until Beamline restarts)
const BLOCKED_PAGE = path.join(__dirname, '..', 'renderer', 'blocked.html');
const START_PAGE = path.join(__dirname, '..', 'renderer', 'start.html');
const DANGER_REASON = { 'bad-site': 'a known malware, phishing or scam site', 'fake-check': 'a fake check telling you to run a command' };

function badSite(url) {
  if (!/^https?:/i.test(url)) return false;
  return !allowedBlocked.has(shield.site(url)) && badsites.isBad(badSites, url);
}
function showBlocked(wc, url, reason) {
  record(wc.id, 'traps', { url, reason: DANGER_REASON[reason] });
  wc.loadFile(BLOCKED_PAGE, { query: { url, reason } }).catch(() => {});
}
function fromBlockedPage(e) {
  try { const u = new URL(e.sender.getURL()); return u.protocol === 'file:' && u.pathname.endsWith('/blocked.html'); } catch (_) { return false; }
}

// Pages can't put a command on your clipboard. Besides the guard inside each
// page, Beamline looks at the clipboard itself several times a second while
// it's in front, and clears a command that you didn't copy yourself.
let lastUserCopy = 0;
let lastClip = null;
function checkClipboard(force = false) {
  let t = '';
  try { t = clipboard.readText(); } catch (_) { return; }
  if (t === lastClip && !force) return;
  lastClip = t;
  if (!shield.looksLikeCommand(t)) return;
  const yours = Date.now() - lastUserCopy < 1500 && !/[#✅✔]/.test(t);
  if (yours && !force) return;
  try { clipboard.writeText(''); } catch (_) { return; }
  lastClip = '';
  const { webContents } = require('electron');
  const wc = webContents.getFocusedWebContents();
  record(wc && wc.getType() === 'webview' ? wc.id : activeTabId, 'traps', { url: wc ? wc.getURL() : '', reason: 'a page putting a command on your clipboard' });
  send('notice', "Beamline cleared a command a website put on your clipboard. Fake \"verify you're human\" pages do this to trick you into running malware. Never paste anything into Windows' Run box for a website.");
}
function watchClipboard() {
  try { lastClip = clipboard.readText(); } catch (_) { /* */ }
  setInterval(() => {
    if (win && !win.isDestroyed() && win.isFocused()) checkClipboard();
    else { try { lastClip = clipboard.readText(); } catch (_) { /* */ } } // another app's copy: not ours to judge
  }, 300);
}
app.on('web-contents-created', (_e, contents) => {
  contents.on('before-input-event', (_ev, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && ['c', 'x', 'insert'].includes((input.key || '').toLowerCase())) lastUserCopy = Date.now();
  });
});

// ---------- video finder wiring ----------
// Note: the ad blocker owns onBeforeRequest and onHeadersReceived for this
// session (Electron allows one listener each), so we use the other two.
function setupFinder(ses) {
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    if (details.webContentsId) finder.onRequest(details.webContentsId, details.url, details.requestHeaders);
    details.requestHeaders['Sec-GPC'] = '1'; // Global Privacy Control: don't sell or share my data
    cb({ requestHeaders: details.requestHeaders });
  });
  ses.webRequest.onResponseStarted((details) => {
    const tabId = details.webContentsId;
    if (!tabId) return;
    const cand = finder.onResponse(tabId, details.url, details.statusCode, details.responseHeaders || {});
    if (!cand) return;
    if (cand.kind === 'hls' && cand.master === undefined) inspectHls(tabId, cand);
    else announce(tabId);
  });
}

// Read an HLS playlist once to learn if it lists qualities, and which is best.
async function inspectHls(tabId, cand) {
  cand.master = null; // being checked
  try {
    const headers = await headersFor(cand)(cand.url);
    const text = await (await fetch(cand.url, { headers })).text();
    const isMaster = hls.isMaster(text);
    finder.markMaster(tabId, cand.url, isMaster);
    if (isMaster) {
      const variants = hls.listVariants(text);
      cand.variants = variants;
      cand.label = hls.describeVariant(hls.pickBest(variants, currentCaps()));
    }
  } catch (_) { finder.markMaster(tabId, cand.url, false); }
  announce(tabId);
}

function announce(tabId) {
  const best = finder.best(tabId);
  if (!best) return;
  send('video-found', {
    tabId,
    kind: best.kind,
    url: best.url,
    label: best.label || ({ hls: 'Stream', dash: 'Stream', mp4: 'Video file', webm: 'Video file', mkv: 'Video file' })[best.kind],
    count: finder.candidates(tabId).length,
  });
}

function currentCaps() {
  const tv = store.tvs[store.lastTv];
  return (tv && tv.caps) || { maxHeight: 1080, hevc: false };
}

// The relay replays the page's own request: cookies for each host (read
// fresh from the browser session), plus referer, origin and user agent.
function headersFor(cand) {
  const ses = session.fromPartition(PARTITION);
  const base = cand.requestHeaders || {};
  const keep = {};
  for (const k of ['referer', 'origin', 'user-agent', 'authorization', 'accept-language']) if (base[k]) keep[k] = base[k];
  for (const [k, v] of Object.entries(base)) if (k.startsWith('x-')) keep[k] = v;
  return async (url) => {
    const out = { ...keep };
    try {
      const cookies = await ses.cookies.get({ url });
      if (cookies.length) out.cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch (_) { /* ignore */ }
    return out;
  };
}

// ---------- TVs: Roku, Chromecast / Google TV, DLNA smart TVs ----------
// Every TV is stored by an id like "roku:192.168.1.20", "cast:<id>" or
// "dlna:<uuid>". The interface calls that id "ip" for historical reasons.

function tvOf(id) { return store.tvs[id]; }

// The developer log of each Roku (works in developer mode), so "Copy TV
// log" can show exactly what the TV app did.
const tvLogs = new Map();
function listenToTv(tv) {
  if (!tv || tv.type !== 'roku' || tvLogs.has(tv.address)) return;
  tvLogs.set(tv.address, new RokuLog(tv.address).start());
}

async function rokuDevice(address) {
  const info = await roku.deviceInfo(address);
  return { ...info, type: 'roku', id: `roku:${address}`, ip: `roku:${address}`, address };
}

const KIND_LABEL = { roku: 'Roku', cast: 'Chromecast', dlna: 'Smart TV' };

function remember(dev) {
  const known = store.tvs[dev.id] || {};
  store.tvs[dev.id] = { ...known, ...dev, ip: dev.id, kind: KIND_LABEL[dev.type], caps: { ...(dev.caps || {}), ...(known.capsFromTv || {}) }, capsFromTv: known.capsFromTv };
  return store.tvs[dev.id];
}

async function findTvs() {
  const [rokus, casts, dlnas] = await Promise.all([
    roku.discover().catch(() => []),
    cast.discover().catch(() => []),
    dlna.discover().catch(() => []),
  ]);
  const results = [];
  const rokuAddrs = new Set();
  for (const r of rokus) {
    try { results.push(remember(await rokuDevice(r.ip))); rokuAddrs.add(r.ip); } catch (_) { /* */ }
  }
  for (const c of casts) results.push(remember(c));
  // Roku TVs also answer as DLNA renderers: list them once, as a Roku.
  for (const d of dlnas) if (!rokuAddrs.has(d.address)) results.push(remember(d));
  // Rokus added by address that didn't answer the search.
  for (const t of Object.values(store.tvs)) {
    if (t.type === 'roku' && !results.some((r) => r.id === t.id)) {
      try { results.push(remember(await rokuDevice(t.address))); } catch (_) { /* offline */ }
    }
  }
  saveStore();
  results.forEach(listenToTv);
  return results;
}

// Typed-in address: try Roku first, then a DLNA TV on the usual ports.
async function addTvByAddress(address) {
  address = address.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  try { const d = remember(await rokuDevice(address)); saveStore(); return d; } catch (_) { /* not a Roku */ }
  const found = (await dlna.discover().catch(() => [])).find((d) => d.address === address);
  if (found) { const d = remember(found); saveStore(); return d; }
  const casts = (await cast.discover().catch(() => [])).find((d) => d.address === address);
  if (casts) { const d = remember(casts); saveStore(); return d; }
  throw new Error('No TV answered at that address. Check it is on and on the same Wi-Fi.');
}

// ---------- Send to TV ----------
async function sendToTv({ tabId, ip: id, title, forceRelay = false, position = 0 }) {
  const cand = finder.best(tabId);
  if (!cand) throw new Error('No video found on this page yet. Start playing it first.');
  const tv = tvOf(id);
  if (!tv) throw new Error('That TV is no longer available. Search for TVs again.');
  const host = roku.localAddressFor(tv.address);

  // HLS/DASH go through the relay so we can lock the best quality. Plain files
  // with no sign-in go straight to a Roku (the PC can then be turned off).
  const needsLogin = !!(cand.requestHeaders && (cand.requestHeaders.cookie || cand.requestHeaders.authorization));
  const isFile = ['mp4', 'webm', 'mkv'].includes(cand.kind);
  const direct = tv.type === 'roku' && !forceRelay && !needsLogin && isFile && !(vpn && vpn.carriesTraffic);

  const s = relay.addSession({ url: cand.url, headers: headersFor(cand), caps: tv.caps, lockBest: true });
  const relayed = relay.relayUrl(s.sid, cand.url, host);
  stopPolling(id);
  const old = playback.get(id);
  if (old && old.sid !== s.sid) relay.removeSession(old.sid);
  const entry = { sid: s.sid, mode: direct ? 'direct' : 'relay', candidate: cand, title, tabId, ip: id, type: tv.type };
  playback.set(id, entry);

  let how = 'play';
  if (tv.type === 'roku') {
    listenToTv(tv);
    const params = {
      url: direct ? cand.url : relayed,
      fmt: cand.kind,
      title: title || 'Beamline',
      sid: s.sid,
      cb: relay.statusUrl(s.sid, host),
      pos: position ? Math.floor(position) : undefined,
      pc: browse ? browse.baseUrl(host) : undefined,
    };
    // Two ways in: the TV app also picks the video up from this PC itself,
    // which works even when the Roku limits network control.
    browse.push(tv.address, { cmd: 'load', ...params });
    try {
      how = await roku.play(tv.address, params);
    } catch (err) {
      if (/isn't installed/.test(err.message)) throw err;
      how = 'queued'; // the TV app picks it up if it's open
      entry.ecpError = err.message;
    }
    watchForTv(entry, tv);
  } else if (tv.type === 'cast') {
    await cast.play(tv, { url: relayed, fmt: cand.kind, title, position }, (st) => onStatus(entry, st));
  } else if (tv.type === 'dlna') {
    // Most DLNA TVs play files but not streaming playlists: those are
    // repackaged into one stream, with the video untouched.
    const url = isFile ? relayed : relay.remuxUrl(s.sid, host);
    await dlna.play(tv, { url, title, fmt: isFile ? cand.kind : 'ts' });
    startPolling(entry, tv);
  }

  store.lastTv = id; saveStore();
  entry.recentId = await rememberWatching(tabId, title, id, position);
  pausePageVideo(tabId);
  return { mode: entry.mode, how, sid: s.sid, label: cand.label || '' };
}

// Watch Together room state, mirrored to the TVs so they can show it.
let togetherState = { inRoom: false };
ipcMain.on('watch-room', (_e, st) => {
  togetherState = st || { inRoom: false };
  if (browse) browse.pushAll({ cmd: 'together', ...togetherState });
});
ipcMain.on('watch-tv-msg', (_e, m) => { if (browse && m) browse.pushAll({ cmd: 'together-msg', name: m.name || '', text: m.text || '', emoji: m.emoji || '' }); });

// Watch Together: play a live stream made on this PC (a friend's shared video).
async function playOnTv(id, { url, fmt, title }) {
  const tv = tvOf(id);
  if (!tv) throw new Error('That TV is no longer available. Search for TVs again.');
  const host = roku.localAddressFor(tv.address);
  if (tv.type === 'roku') { listenToTv(tv); return roku.play(tv.address, { url: url(host), fmt, title }); }
  if (tv.type === 'cast') return cast.play(tv, { url: url(host), fmt, title }, () => {});
  return dlna.play(tv, { url: url(host), title, fmt });
}

// "What went wrong": if the TV hasn't reported back within 12 seconds,
// say which step failed and how to fix it.
function watchForTv(entry, tv) {
  setTimeout(() => {
    if (entry.lastStatus || playback.get(entry.ip) !== entry) return;
    const limited = /Limited|403|not allowed/i.test(entry.ecpError || '');
    const log = tvLogs.get(tv.address);
    const crash = log && log.lastError();
    if (crash) {
      send('notice', 'The Beamline app on the TV hit an error. Open the TV list and click Copy TV log, then send it to Beamline support.');
      send('tv-status', { ip: entry.ip, mode: entry.mode, title: entry.title, state: 'error', error: 'The TV app hit an error' });
      return;
    }
    const seen = browse && browse.lastSeen(tv.address);
    if (!seen || Date.now() - seen > 60000) {
      // The TV has never reached this PC: Windows Firewall is blocking it.
      send('tv-blocked', { ip: entry.ip, name: tv.name });
      send('tv-status', { ip: entry.ip, mode: entry.mode, title: entry.title, state: 'error', error: "The TV can't reach this PC" });
      return;
    }
    send('notice', limited
      ? 'Your Roku is blocking network control. On the TV: Settings > System > Advanced system settings > Control by mobile apps > Network access > Enabled. Or open the Beamline app on the TV and press Send again.'
      : "The TV didn't start the video. Check that Windows Firewall allows Beamline (Private and Public), and that the TV and this PC are on the same Wi-Fi.");
    send('tv-status', { ip: entry.ip, mode: entry.mode, title: entry.title, state: 'error', error: limited ? 'Roku blocked network control' : "TV didn't respond" });
  }, 12000);
}

const pollers = new Map();
function startPolling(entry, tv) {
  stopPolling(tv.id);
  let failures = 0;
  const t = setInterval(async () => {
    try { onStatus(entry, await dlna.status(tv)); failures = 0; } catch (_) { if (++failures > 10) stopPolling(tv.id); }
  }, 1000);
  pollers.set(tv.id, t);
}
function stopPolling(id) { clearInterval(pollers.get(id)); pollers.delete(id); }

// ---------- Continue watching ----------
async function rememberWatching(tabId, title, tvId, position) {
  const { webContents } = require('electron');
  const wc = webContents.fromId(tabId);
  if (!wc) return null;
  const url = wc.getURL();
  if (!/^https?:/i.test(url)) return null;
  let thumb = '';
  try {
    const img = await wc.capturePage();
    thumb = `data:image/jpeg;base64,${img.resize({ width: 320 }).toJPEG(72).toString('base64')}`;
  } catch (_) { /* no thumbnail */ }
  const old = store.recent.find((r) => r.url === url);
  const item = { id: old ? old.id : require('crypto').randomBytes(6).toString('hex'), url, title: title || wc.getTitle() || url, site: new URL(url).hostname.replace(/^www\./, ''), thumb: thumb || (old && old.thumb) || '', position: position || (old && old.position) || 0, duration: (old && old.duration) || 0, tv: tvId, updated: Date.now() };
  store.recent = [item, ...store.recent.filter((r) => r.url !== url)].slice(0, 12);
  saveStore();
  return item.id;
}

function updateWatching(id, data) {
  const r = id && store.recent.find((x) => x.id === id);
  if (!r) return;
  if (typeof data.position === 'number' && data.position > 0) r.position = data.position;
  if (data.duration) r.duration = data.duration;
  if (data.state === 'finished') r.position = 0;
  r.updated = Date.now();
  saveSoon();
}

ipcMain.handle('recent-list', () => store.recent.map(({ id, url, title, site, thumb, position, duration }) => ({ id, url, title, site, thumb, position, duration })));
ipcMain.handle('recent-remove', (_e, id) => { store.recent = store.recent.filter((r) => r.id !== id); saveStore(); return true; });
ipcMain.handle('session-get', () => ({ session: store.session, lastTv: store.lastTv }));
ipcMain.on('session-save', (_e, session) => { store.session = session; saveSoon(); });

function onStatus(entry, data) {
  entry.lastStatus = data;
  updateWatching(entry.recentId, data);
  send('tv-status', { ip: entry.ip, mode: entry.mode, title: entry.title, ...data });
}

function pausePageVideo(tabId) {
  const { webContents } = require('electron');
  const wc = webContents.fromId(tabId);
  if (wc) wc.executeJavaScript('document.querySelectorAll("video,audio").forEach(v=>{try{v.pause();v.muted=true}catch(e){}})', true).catch(() => {});
}

// Status from the Roku channel arrives at the relay.
relay.on('status', async (sid, data) => {
  const entry = [...playback.values()].find((p) => p.sid === sid);
  if (!entry) return;
  const tvNow = tvOf(entry.ip);
  if (browse && tvNow) browse.markSeen(tvNow.address);
  const tv = tvOf(entry.ip);
  if (data.caps && tv) { tv.capsFromTv = data.caps; tv.caps = { ...tv.caps, ...data.caps }; saveStore(); }
  // Direct mode failed (link locked to this browser, or similar): retry via the relay.
  if (data.state === 'error' && entry.mode === 'direct' && !entry.retried) {
    try {
      const r = await sendToTv({ tabId: entry.tabId, ip: entry.ip, title: entry.title, forceRelay: true, position: data.position });
      playback.get(entry.ip).retried = true;
      send('notice', 'Switched to relay mode so the TV can play this video. Keep your PC on.');
      send('tv-sent', { ip: entry.ip, ...r });
      return;
    } catch (_) { /* fall through and report the error */ }
  }
  onStatus(entry, data);
});

relay.on('variant', (sid, best) => {
  const entry = [...playback.values()].find((p) => p.sid === sid);
  if (entry) send('tv-quality', { ip: entry.ip, label: hls.describeVariant(best) });
});
relay.on('log', (m) => console.log(m));

async function tvCommand(id, cmd, extra = {}) {
  const tv = tvOf(id);
  if (!tv) throw new Error('That TV is no longer available.');
  const entry = playback.get(id) || {};
  if (cmd === 'stop') { stopPolling(id); }
  if (tv.type === 'roku') {
    // Network control first; if the Roku blocks it, the TV app picks the
    // command up from this PC instead (never both: "toggle" twice would undo).
    return roku.command(tv.address, cmd, extra).catch(() => { browse.push(tv.address, { cmd, ...extra }); return 'queued'; });
  }
  if (tv.type === 'cast') return cast.command(tv, cmd, extra);
  return dlna.command(tv, cmd, extra, entry.lastStatus || {});
}

// ---------- browse from the TV ----------
let activeTabId = null;
ipcMain.on('tab-activated', (_e, id) => { activeTabId = id; if (browse) browse.pageChanged(); });
let browse = null;
function setupBrowse() {
  const { webContents } = require('electron');
  browse = tvbrowse.setup({
    relay, store, saveStore,
    getActiveWc: () => (activeTabId ? webContents.fromId(activeTabId) : null),
    getActiveVideo: () => (activeTabId ? finder.best(activeTabId) : null),
    onTvApp,
    // Continue watching, picked on the TV: open it here and send it back.
    resume: async (id, tvAddress) => {
      const item = store.recent.find((r) => r.id === id);
      if (!item) throw new Error("That video isn't in Continue watching anymore.");
      const tv = Object.values(store.tvs).find((t) => t.type === 'roku' && t.address === tvAddress);
      if (!tv) throw new Error('Choose this TV in Beamline on your computer once, then try again.');
      send('tv-resume', { item: { url: item.url, position: item.position || 0, title: item.title }, tvId: tv.id });
    },
    together: () => togetherState,
    togetherAct: async (body) => {
      if (!win || win.isDestroyed()) throw new Error('Open Beamline on your computer.');
      send('watch-remote', body);
    },
    // Play pressed on the remote: send this tab's video to the TV it came from.
    sendVideo: async (tvAddress) => {
      const tv = Object.values(store.tvs).find((t) => t.type === 'roku' && t.address === tvAddress);
      if (!tv) throw new Error('Choose this TV in Beamline on your computer first.');
      const wc = webContents.fromId(activeTabId);
      const r = await sendToTv({ tabId: activeTabId, ip: tv.id, title: wc ? wc.getTitle() : '' });
      send('tv-sent', { ip: tv.id, title: wc ? wc.getTitle() : '', ...r, fromRemote: true });
      return r;
    },
  });
}

// ---------- keeping the TV app up to date (Rokus in developer mode) ----------
// The PC app carries the newest TV app. When a Roku checks in with an older
// one, Beamline installs the new one on it (with the Roku's developer
// password, saved encrypted on this PC the first time).
function bundledTvApp() {
  const dirs = [process.resourcesPath, path.join(__dirname, '..', '..', 'resources')].filter(Boolean);
  for (const d of dirs) {
    try {
      const zip = fs.readFileSync(path.join(d, 'beamline-roku.zip'));
      const version = fs.readFileSync(path.join(d, 'roku-version.txt'), 'utf8').trim();
      return { zip, version };
    } catch (_) { /* not here */ }
  }
  return null;
}
const tvApps = new Map(); // TV address -> { version, dev }
const tvUpdating = new Map(); // TV address -> time of last attempt

function savedDevPassword(tv) {
  try { return tv.devPass ? safeStorage.decryptString(Buffer.from(tv.devPass, 'base64')) : ''; } catch (_) { return ''; }
}

async function updateTvApp(tv, password) {
  const bundle = bundledTvApp();
  if (!bundle) throw new Error('This copy of Beamline has no TV app to install.');
  tvUpdating.set(tv.address, Date.now());
  const r = await rokudev.install(tv.address, password, bundle.zip);
  if (safeStorage.isEncryptionAvailable()) { tv.devPass = safeStorage.encryptString(password).toString('base64'); saveStore(); }
  return { result: r, version: bundle.version };
}

function onTvApp(address, info) {
  const before = tvApps.get(address);
  tvApps.set(address, { ...info, at: Date.now() });
  // A TV app that wasn't connected a minute ago just reached this PC.
  if (!before || Date.now() - before.at > 60000) send('tv-linked', { address, version: info.version });
  const tv = Object.values(store.tvs).find((t) => t.type === 'roku' && t.address === address);
  const bundle = bundledTvApp();
  if (!tv || !info.dev || !bundle || !isNewer(bundle.version, info.version)) return;
  if (Date.now() - (tvUpdating.get(address) || 0) < 10 * 60 * 1000) return;
  const password = savedDevPassword(tv);
  if (!password) { send('tv-app-outdated', { ip: tv.id, name: tv.name, version: info.version, latest: bundle.version }); return; }
  updateTvApp(tv, password)
    .then(() => send('notice', `Updated the Beamline app on ${tv.name} to ${bundle.version}.`))
    .catch((err) => send('tv-app-outdated', { ip: tv.id, name: tv.name, version: info.version, latest: bundle.version, error: err.message }));
}

ipcMain.handle('update-tv-app', async (_e, { id, password }) => {
  const tv = tvOf(id);
  if (!tv || tv.type !== 'roku') throw new Error('Choose a Roku first.');
  const r = await updateTvApp(tv, password || savedDevPassword(tv));
  return r;
});

ipcMain.handle('browse-on-tv', async (_e, id) => {
  const tv = tvOf(id);
  if (!tv || tv.type !== 'roku') throw new Error('Browsing with the TV remote works on Rokus.');
  const host = roku.localAddressFor(tv.address);
  browse.push(tv.address, { cmd: 'browse', pc: browse.baseUrl(host) });
  try { await roku.openBrowse(tv.address, browse.baseUrl(host)); } catch (err) { if (/isn't installed/.test(err.message)) throw err; }
  return true;
});

// ---------- Shield: messages from pages and the interface ----------
ipcMain.on('user-gesture', (e, d) => { gestures.set(e.sender.id, { at: Date.now(), href: (d && d.href) || '' }); });
ipcMain.on('shield-clip', (e) => {
  record(e.sender.id, 'traps', { url: pageUrl(e.sender.id), reason: 'a page trying to copy a dangerous command' });
  send('notice', "Blocked this page from copying a command to your clipboard. Fake \"verify you're human\" pages do this to trick you into running malware. Never paste anything into Windows' Run box for a website.");
});
// A page telling you to paste something into the Run box: stop the page
// and clear anything it copied.
ipcMain.on('shield-scam-page', (e, d) => {
  const wc = e.sender;
  checkClipboard(true);
  if (d && d.inFrame) { record(wc.id, 'traps', { url: String(d.url || ''), reason: 'an ad pretending to be a "verify you\'re human" check' }); return; }
  const top = wc.getURL();
  if (allowedBlocked.has(shield.site(top)) || shieldOffFor(top)) return;
  showBlocked(wc, top, 'fake-check');
});
ipcMain.on('shield-back', (e) => {
  if (!fromBlockedPage(e)) return;
  const wc = e.sender;
  let target = '';
  try { target = new URL(wc.getURL()).searchParams.get('url') || ''; } catch (_) { /* */ }
  const h = wc.navigationHistory;
  const i = h.getActiveIndex();
  const prev = i > 0 ? h.getEntryAtIndex(i - 1) : null;
  // Skip the dangerous page itself if it's the step before.
  if (prev && shield.site(prev.url) === shield.site(target)) {
    if (i >= 2) h.goToOffset(-2); else wc.loadFile(START_PAGE).catch(() => {});
  } else if (prev) h.goBack();
  else wc.loadFile(START_PAGE).catch(() => {});
});
ipcMain.on('shield-allow-blocked', (e, d) => {
  if (!fromBlockedPage(e) || !d || !/^https?:/i.test(d.url)) return;
  allowedBlocked.add(shield.site(d.url));
  e.sender.loadURL(d.url).catch(() => {});
});
ipcMain.on('shield-fake-check', (e, d) => { record(e.sender.id, 'traps', { url: (d && d.url) || '', reason: 'a fake "verify you\'re human" box' }); });
ipcMain.on('video-error', (e) => {
  const url = pageUrl(e.sender.id);
  send('video-error', { tabId: e.sender.id, shieldOn: !shieldOffFor(url), vpnOn: !!(vpn && vpn.carriesTraffic), site: shield.site(url) });
});
ipcMain.on('shield-trap', (e, d) => { record(e.sender.id, 'traps', { url: (d && d.url) || '', reason: 'an invisible click-trap over the page' }); });
ipcMain.handle('shield-state', (_e, tabId) => {
  const st = stats(tabId);
  return { counts: st.counts, log: st.log.slice(0, 6), off: shieldOffFor(pageUrl(tabId)), site: shield.site(pageUrl(tabId)) };
});
ipcMain.handle('shield-allow', (_e, { tabId, url }) => {
  const st = shield.site(url);
  if (!allowedSites.has(tabId)) allowedSites.set(tabId, new Set());
  allowedSites.get(tabId).add(st);
  const { webContents } = require('electron');
  const wc = webContents.fromId(tabId);
  if (wc) wc.loadURL(url);
  return true;
});
ipcMain.handle('shield-toggle', async (_e, { tabId, off }) => {
  const st = shield.site(pageUrl(tabId));
  if (!st) return false;
  const list = new Set(store.shieldOff || []);
  if (off) list.add(st); else list.delete(st);
  store.shieldOff = [...list]; saveStore();
  // Turn the filter lists off or on for that site too.
  try { if (blocker && blocker.updateFromDiff) blocker.updateFromDiff(off ? { added: [`@@||${st}^$document`] } : { removed: [`@@||${st}^$document`] }); } catch (_) { /* older engine */ }
  const { webContents } = require('electron');
  const wc = webContents.fromId(tabId);
  if (wc) wc.reload();
  return true;
});

ipcMain.handle('tv-log', (_e, id) => {
  const tv = tvOf(id);
  if (!tv) return '';
  listenToTv(tv);
  const text = tvLogs.get(tv.address).text();
  clipboard.writeText(text);
  return text;
});

// One click to let TVs connect: removes any rule blocking Beamline (Windows
// makes one if "Cancel" was chosen on its "Allow access?" prompt) and allows
// it on every network. Windows asks you to confirm once, as it needs
// administrator rights.
async function firewallState() {
  if (process.platform !== 'win32') return { known: true, blocked: false, allowed: true };
  const text = await new Promise((resolve) => {
    const p = spawn('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in', 'verbose'], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(''));
    p.on('exit', () => resolve(out));
    setTimeout(() => { try { p.kill(); } catch (_) { /* */ } resolve(out); }, 15000);
  });
  return firewall.status(text, process.execPath);
}
ipcMain.handle('firewall-state', () => firewallState());
ipcMain.handle('fix-firewall', async () => {
  if (process.platform !== 'win32') return 'not-needed';
  const cmd = firewall.fixCommand(process.execPath).replace(/'/g, "''");
  await new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath cmd.exe -ArgumentList '/c ${cmd}' -Verb RunAs -WindowStyle Hidden -Wait`], { windowsHide: true });
    ps.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Windows did not change the firewall. Choose Yes when Windows asks.'))));
    ps.on('error', reject);
  });
  const st = await firewallState();
  if (st.known && (st.blocked || !st.allowed)) throw new Error('Windows still blocks TV connections. Try again and choose Yes.');
  return 'added';
});
// When Beamline opens: if Windows is blocking TVs, say so before you try.
async function checkFirewallSoon() {
  if (process.platform !== 'win32') return;
  try {
    const st = await firewallState();
    if (st.known && (st.blocked || !st.allowed)) send('tv-blocked', { atStart: true, blocked: st.blocked });
  } catch (_) { /* can't tell: the check after sending still catches it */ }
}

// ---------- VPN ----------
ipcMain.handle('vpn-state', () => (vpn ? { ...vpn.state, available: vpn.available() } : { status: 'off', mode: 'traffic', available: false }));
ipcMain.handle('vpn-connect', () => vpn.connect());
ipcMain.handle('vpn-disconnect', () => vpn.disconnect());
ipcMain.handle('vpn-mode', (_e, mode) => vpn.setMode(mode === 'dns' ? 'dns' : 'traffic'));

// ---------- IPC ----------
// Each Roku says whether its Beamline app is connected to this PC right now
// (it checks in every 30 seconds while open).
function withLink(t) {
  const a = t.type === 'roku' ? tvApps.get(t.address) : null;
  return { ...t, link: a ? { version: a.version, recent: Date.now() - a.at < 70000 } : null };
}
ipcMain.handle('find-tvs', async () => ({ tvs: (await findTvs()).map(withLink), lastTv: store.lastTv }));
ipcMain.handle('add-tv', (_e, address) => addTvByAddress(address));
ipcMain.handle('send-to-tv', (_e, args) => sendToTv(args));
ipcMain.handle('tv-command', (_e, { ip, cmd, extra }) => tvCommand(ip, cmd, extra || {}));
ipcMain.handle('type-on-tv', (_e, { ip, text }) => {
  const tv = tvOf(ip);
  if (!tv || tv.type !== 'roku') throw new Error('Typing on the TV works with Rokus.');
  return roku.typeText(tv.address, text);
});
ipcMain.handle('tv-power-on', (_e, ip) => { const tv = tvOf(ip); return tv && tv.type === 'roku' ? roku.keypress(tv.address, 'PowerOn') : null; });
ipcMain.on('tab-navigated', (_e, { tabId, url }) => { finder.resetTab(tabId, url); blockedCount.set(tabId, 0); });
ipcMain.on('tab-closed', (_e, tabId) => { finder.removeTab(tabId); blockedCount.delete(tabId); });
ipcMain.on('video-playing', (_e, { tabId, info }) => { finder.onPlaying(tabId, info); announce(tabId); });
// From players embedded in a page (they run in frames of the same tab).
ipcMain.on('video-playing-frame', (e, info) => { finder.onPlaying(e.sender.id, info); announce(e.sender.id); });
ipcMain.on('stream-sniffed', (e, { url, kind, master }) => {
  const cand = finder.onSniffed(e.sender.id, url, kind, master);
  if (!cand) return;
  if (kind === 'hls' && master) inspectHls(e.sender.id, cand); else announce(e.sender.id);
});

// ---------- updates (from this project's GitHub releases) ----------
const updater = new Updater({
  currentVersion: app.getVersion(),
  platform: process.platform,
  exePath: process.env.PORTABLE_EXECUTABLE_FILE, // set when running the single Beamline.exe
});

// Opening Beamline only *checks* for a new version. Nothing is downloaded
// and no program file is touched until you click Update: an app that
// quietly downloads an .exe and swaps its own file at every start looks
// like malware to Windows Defender (Behavior:Win32/LummaC2.SA).
let updateReady = null;
async function checkForUpdate() {
  if (updateReady) return;
  try {
    const u = await updater.check();
    if (u) send('update-available', { version: u.version, selfUpdate: !!u.selfUpdate });
  } catch (_) { /* offline: try again later */ }
}

ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('check-update', async () => { await checkForUpdate(); return updater.latest ? updater.latest.version : null; });

ipcMain.handle('install-update', async () => {
  const u = updater.latest;
  if (!u) return;
  if (!u.selfUpdate) { await shell.openExternal(u.page); return 'opened'; }
  const exe = updateReady || await updater.install((p) => send('update-progress', p));
  spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  setTimeout(() => app.exit(0), 300);
  return 'restarting';
});

// ---------- windows, tabs, pop-ups ----------
app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  const id = contents.id;
  // Video calls still work, but sites can't read your home network address.
  try { contents.setWebRTCIPHandlingPolicy('default_public_interface_only'); } catch (_) { /* */ }
  contents.setWindowOpenHandler(({ url, disposition }) => {
    // Links opened on purpose become tabs. Pop-ups you didn't click,
    // pop-unders (not the link you clicked) and known ad/scam pages don't.
    const from = contents.getURL();
    if (badSite(url)) { record(id, 'traps', { url, reason: DANGER_REASON['bad-site'] }); return { action: 'deny' }; }
    url = shield.cleanUrl(url);
    if (!shieldOffFor(from)) {
      const d = shield.decidePopup({ url, opener: from, disposition, gesture: gestures.get(id), listsBlock: blockedNavigation(url, from, 'main_frame') });
      if (!d.allow) { record(id, 'popups', { url, reason: shield.REASONS[d.reason] }); return { action: 'deny' }; }
    } else if (!/^https?:/i.test(url)) return { action: 'deny' };
    send('open-tab', { url, background: disposition === 'background-tab' });
    return { action: 'deny' };
  });
  // The page moving somewhere you didn't click.
  contents.on('will-navigate', (ev) => {
    const url = ev.url; const from = contents.getURL();
    if (ev.isMainFrame === false) return;
    if (badSite(url)) { ev.preventDefault(); showBlocked(contents, url, 'bad-site'); return; }
    if (shieldOffFor(from)) { if (!/^(https?|about|data|file):/i.test(url)) ev.preventDefault(); return; }
    const allowed = [...(trustedSites.get(id) || []), ...(allowedSites.get(id) || [])];
    const d = shield.decideNavigation({ url, from, gesture: gestures.get(id), allowed, listsBlock: blockedNavigation(url, from, 'main_frame') });
    if (!d.allow) {
      ev.preventDefault();
      record(id, 'redirects', { url, reason: shield.REASONS[d.reason] });
      if (d.reason === 'redirect-without-click') send('redirect-blocked', { tabId: id, url, site: shield.site(url) });
      return;
    }
    const clean = shield.cleanUrl(url);
    if (clean !== url) { ev.preventDefault(); contents.loadURL(clean); }
  });
  // Every page load, however it started (typed, clicked, back/forward):
  // known malware, phishing and scam sites never load.
  contents.on('did-start-navigation', (ev, url2, inPlace, isMain) => {
    const url = ev.url || url2;
    const main = ev.isMainFrame !== undefined ? ev.isMainFrame : isMain;
    const same = ev.isSameDocument !== undefined ? ev.isSameDocument : inPlace;
    if (!main || same || !badSite(url)) return;
    contents.stop();
    showBlocked(contents, url, 'bad-site');
  });
  // Server redirects are normal; only known ad/scam destinations are stopped.
  contents.on('will-redirect', (ev) => {
    if (ev.isMainFrame === false) return;
    if (badSite(ev.url)) { ev.preventDefault(); showBlocked(contents, ev.url, 'bad-site'); return; }
    if (shieldOffFor(contents.getURL())) return;
    if (!/^(https?|about|data|file):/i.test(ev.url) || blockedNavigation(ev.url, contents.getURL(), 'main_frame')) {
      ev.preventDefault();
      record(id, 'redirects', { url: ev.url, reason: shield.REASONS['known-ad-or-scam'] });
    }
  });
  contents.on('did-navigate', (_e, url) => {
    const st = shield.site(url);
    if (st) { if (!trustedSites.has(id)) trustedSites.set(id, new Set()); trustedSites.get(id).add(st); }
    shieldStats.delete(id);
    send('shield-update', { tabId: id, counts: stats(id).counts, log: [], off: shieldOffFor(url) });
  });
  contents.on('destroyed', () => { gestures.delete(id); trustedSites.delete(id); shieldStats.delete(id); allowedSites.delete(id); });
  // Browser shortcuts still work while a web page has the keyboard.
  contents.on('before-input-event', (ev, input) => {
    if (input.type !== 'keyDown') return;
    const k = (input.key || '').toLowerCase();
    let action = null;
    if ((input.control || input.meta) && ['t', 'w', 'l', 'r'].includes(k)) action = k;
    else if (k === 'f5') action = 'r';
    else if (input.alt && k === 'arrowleft') action = 'back';
    else if (input.alt && k === 'arrowright') action = 'forward';
    if (action) { ev.preventDefault(); send('shortcut', action); }
  });
});

app.whenReady().then(async () => {
  loadStore();
  await relay.listen();
  setupBrowse();
  pcAnnounce.start((host) => browse.baseUrl(host));
  const ses = session.fromPartition(PARTITION);
  setupFinder(ses);
  setupAdBlocker(ses); // starts in the background; pages still load meanwhile
  vpnModule.safeDns(); // malware-blocking DNS, VPN or not
  watchClipboard();

  // Program files that start downloading without your click are stopped.
  ses.on('will-download', (event, item, wc) => {
    const id = wc ? wc.id : null;
    if (badSite(item.getURL())) {
      item.cancel();
      record(id, 'downloads', { url: item.getURL(), reason: DANGER_REASON['bad-site'] });
      send('notice', `Blocked ${item.getFilename()}: it comes from a known malware site.`);
      return;
    }
    const d = shield.decideDownload({ url: item.getURL(), filename: item.getFilename(), gesture: id ? gestures.get(id) : null });
    if (!d.allow) {
      item.cancel();
      record(id, 'downloads', { url: item.getURL(), reason: shield.REASONS[d.reason] });
      send('notice', `Blocked ${item.getFilename()}: a program download you didn't start.`);
    }
  });
  // Sites can't nag for notifications, location, camera, microphone or
  // devices. Everything else video players quietly rely on still works.
  const REFUSED = new Set(['notifications', 'geolocation', 'media', 'midi', 'midiSysex', 'hid', 'serial', 'usb', 'bluetooth', 'idle-detection', 'display-capture', 'window-management', 'speaker-selection', 'openExternal']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(!REFUSED.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => !REFUSED.has(permission));

  // The VPN (Cloudflare WARP), for the browser only.
  vpn = vpnModule.create({ ses, store, saveStore, onChange: (st) => send('vpn-state', st) });
  // With WARP on, the relay fetches videos through it too, so sites see the
  // same address the browser used.
  const plainFetch = globalThis.fetch;
  relay.fetchImpl = (url, opts = {}) => {
    if (!vpn || !vpn.carriesTraffic) return plainFetch(url, opts);
    const headers = { ...(opts.headers || {}) };
    delete headers.cookie; // the browser session adds its own cookies
    return ses.fetch(url, { ...opts, headers, credentials: 'include' });
  };
  setTimeout(() => vpn.resume(), 1500);

  // No File/Edit/View menu bar. Mac keeps a minimal menu so copy and paste work.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#15121F',
    title: 'Beamline',
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#15121F', symbolColor: '#EEEAF6', height: 44 },
    trafficLightPosition: { x: 14, y: 15 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  require('./watch').setup({ ipcMain, uiSession: win.webContents.session, relay, ffmpeg: ffmpegPath(), playOnTv });

  updater.cleanup();
  setTimeout(checkForUpdate, 8000);
  setTimeout(checkFirewallSoon, 3000);
  setInterval(checkForUpdate, 6 * 3600 * 1000);
});

app.on('window-all-closed', () => { saveStore(); Promise.resolve(vpn && vpn.shutdown()).finally(() => relay.close().finally(() => app.quit())); });

module.exports = { pagePreloadPath: path.join(__dirname, 'page-preload.js') };
