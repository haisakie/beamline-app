'use strict';
/* global beamline */
// Beamline browser interface: tabs, address bar, Send to TV, TV picker,
// and the "Now on TV" controls.

const HOME = beamline.startPage;
const blockedTarget = (url) => { try { const u = new URL(url); return u.protocol === 'file:' && u.pathname.endsWith('/blocked.html') ? u.searchParams.get('url') || '' : null; } catch (_) { return null; } };
const isStart = (url) => !url || (url.startsWith('file:') && blockedTarget(url) === null);
const $ = (id) => document.getElementById(id);

document.body.classList.add(`os-${({ win32: 'win', darwin: 'mac' })[beamline.platform] || 'linux'}`);

const tabs = [];
let active = null;
let tvs = [];
let currentTv = '';
let nowPlaying = null; // { ip, duration, state, mode }
let seeking = false;

// ---------- helpers ----------
function toUrl(text) {
  const t = text.trim();
  if (!t) return HOME;
  if (/^[a-z]+:\/\//i.test(t) || /^about:/i.test(t)) return t;
  if (!/\s/.test(t) && /^[^\s]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t)) return `https://${t}`;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(t) || /^\d+\.\d+\.\d+\.\d+(:\d+)?(\/.*)?$/.test(t)) return `http://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

let toastTimer = null;
function toast(msg, ms = 4500) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// ---------- tabs ----------
function newTab(url = HOME, focus = true) {
  const wv = document.createElement('webview');
  wv.setAttribute('partition', 'persist:browse');
  wv.setAttribute('preload', beamline.pagePreload);
  wv.setAttribute('allowpopups', '');
  // Run Beamline's page script in embedded players too (it finds videos there).
  wv.setAttribute('webpreferences', 'nodeIntegrationInSubFrames=yes, contextIsolation=yes');
  wv.setAttribute('src', url);
  const tab = { wv, wcId: null, title: 'New tab', url, video: null, blocked: 0, el: null };

  const el = document.createElement('div');
  el.className = 'tab';
  el.setAttribute('role', 'tab');
  el.innerHTML = '<span class="pix"></span><button class="t"></button><button class="x" title="Close tab (Ctrl+W)" aria-label="Close tab"><svg viewBox="0 0 16 16" width="12" height="12"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>';
  el.querySelector('.t').addEventListener('click', () => activate(tab));
  el.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab); });
  tab.el = el;

  wv.addEventListener('dom-ready', () => {
    if (!tab.wcId) { tab.wcId = wv.getWebContentsId(); if (tab === active) beamline.tabActivated(tab.wcId); }
    // Continue watching: tell the page where to jump the video to.
    if (tab.pendingResume) { wv.send('resume-at', tab.pendingResume); tab.pendingResume = 0; }
  });
  wv.addEventListener('did-navigate', (e) => {
    tab.url = e.url; tab.video = null; tab.blocked = 0;
    tab.blockedRedirect = null; if (tab === active) { $('redirectBar').hidden = true; $('videoBar').hidden = true; }
    if (tab.resume && tab.resume.url !== e.url) tab.resume = null;
    saveSession();
    if (!tab.wcId) { try { tab.wcId = wv.getWebContentsId(); } catch (_) { /* not attached yet */ } }
    if (tab.wcId) beamline.tabNavigated(tab.wcId, e.url);
    refresh(tab);
  });
  wv.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) { tab.url = e.url; refresh(tab); } });
  wv.addEventListener('page-title-updated', (e) => { tab.title = e.title; refresh(tab); });
  wv.addEventListener('focus', closePanel);
  wv.addEventListener('ipc-message', (e) => {
    if (e.channel === 'video-playing' && tab.wcId) beamline.videoPlaying(tab.wcId, e.args[0]);
    if (e.channel === 'open-recent') {
      const item = e.args[0];
      tab.resume = { url: item.url, position: item.position };
      tab.pendingResume = item.position;
      wv.loadURL(item.url);
    }
  });

  $('views').appendChild(wv);
  $('tabs').appendChild(el);
  tabs.push(tab);
  if (focus || !active) activate(tab);
  return tab;
}

let sessionTimer = null;
function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    beamline.saveSession({ tabs: tabs.map((t) => (isStart(t.url) || blockedTarget(t.url) !== null ? '' : t.url)), active: tabs.indexOf(active) });
  }, 800);
}

function activate(tab) {
  active = tab;
  if (tab.blockedRedirect) showRedirectBar(tab.blockedRedirect); else if ($('redirectBar')) $('redirectBar').hidden = true;
  if (tab.wcId) beamline.tabActivated(tab.wcId);
  saveSession();
  for (const t of tabs) {
    t.wv.classList.toggle('active', t === tab);
    t.el.classList.toggle('active', t === tab);
  }
  sizeViews();
  refresh(tab);
}

// Belt and braces for Electron's <webview> sizing: give the visible page the
// exact pixel size of the area, and shrink hidden ones to nothing.
function sizeViews() {
  const box = $('views').getBoundingClientRect();
  for (const t of tabs) {
    t.wv.style.width = t === active ? `${Math.round(box.width)}px` : '0px';
    t.wv.style.height = t === active ? `${Math.round(box.height)}px` : '0px';
  }
}
new ResizeObserver(sizeViews).observe($('views'));

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  if (tab.wcId) beamline.tabClosed(tab.wcId);
  tab.wv.remove(); tab.el.remove(); tabs.splice(i, 1);
  if (!tabs.length) newTab();
  else if (tab === active) activate(tabs[Math.max(0, i - 1)]);
  saveSession();
}

function tabByWc(id) { return tabs.find((t) => t.wcId === id); }

function refresh(tab) {
  tab.el.querySelector('.t').textContent = isStart(tab.url) ? 'New tab' : blockedTarget(tab.url) !== null ? 'Blocked' : (tab.title || tab.url);
  tab.el.classList.toggle('has-video', !!tab.video);
  tab.el.setAttribute('aria-selected', String(tab === active));
  if (tab !== active) return;
  if (document.activeElement !== $('address')) $('address').value = isStart(tab.url) ? '' : blockedTarget(tab.url) ?? tab.url;
  $('blocked').textContent = tab.blocked;
  const send = $('send');
  const wasDisabled = send.disabled;
  send.disabled = !tab.video;
  const resumeAt = tab.resume && tab.resume.position > 5 ? tab.resume.position : 0;
  $('sendLabel').textContent = tab.video ? (resumeAt ? `Resume at ${fmtTime(resumeAt)}` : (tab.video.label || 'Video found')) : 'Play a video first';
  if (wasDisabled && tab.video) { send.classList.remove('found'); void send.offsetWidth; send.classList.add('found'); }
  try {
    $('back').disabled = !tab.wv.canGoBack();
    $('forward').disabled = !tab.wv.canGoForward();
  } catch (_) { /* webview not ready */ }
}

// ---------- toolbar ----------
$('addressForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const url = toUrl($('address').value);
  active.wv.loadURL(url);
  active.wv.focus();
});
$('address').addEventListener('focus', () => { $('address').select(); closePanel(); });
$('back').addEventListener('click', () => active.wv.goBack());
$('forward').addEventListener('click', () => active.wv.goForward());
$('reload').addEventListener('click', () => (active.wv.isLoading() ? active.wv.stop() : active.wv.reload()));
$('newTab').addEventListener('click', () => { newTab(); $('address').focus(); });
// ---------- Shield ----------
function renderShield(st) {
  $('cAds').textContent = st.counts.ads || 0;
  $('cPopups').textContent = st.counts.popups || 0;
  $('cRedirects').textContent = st.counts.redirects || 0;
  $('cTraps').textContent = st.counts.traps || 0;
  $('cDownloads').textContent = st.counts.downloads || 0;
  if (st.site !== undefined) $('shieldSite').textContent = st.site ? (st.off ? `Off on ${st.site}` : `On for ${st.site}`) : 'On';
  $('shieldOn').checked = !st.off;
  const log = $('shieldLog'); log.innerHTML = '';
  for (const item of st.log || []) {
    const p = document.createElement('p');
    let host = ''; try { host = new URL(item.url).hostname; } catch (_) { /* none */ }
    p.innerHTML = '<b></b> ';
    p.querySelector('b').textContent = host || 'Blocked';
    p.append(item.reason || '');
    log.appendChild(p);
  }
}
async function openShield() {
  if (!active.wcId) return;
  renderShield(await beamline.shieldState(active.wcId));
  $('shieldPanel').hidden = false;
}
$('shield').addEventListener('click', () => { if ($('shieldPanel').hidden) openShield(); else $('shieldPanel').hidden = true; });
$('shieldOn').addEventListener('change', async () => {
  await beamline.shieldToggle(active.wcId, !$('shieldOn').checked);
  renderShield(await beamline.shieldState(active.wcId));
  toast($('shieldOn').checked ? 'Shield is back on for this site.' : 'Shield is off for this site. The page reloads without blocking.');
});
beamline.onShieldUpdate((u) => {
  if (!$('shieldPanel').hidden && active && u.tabId === active.wcId) beamline.shieldState(active.wcId).then(renderShield);
});
let blockedRedirect = null;
beamline.onRedirectBlocked((r) => {
  const tab = tabByWc(r.tabId);
  if (!tab) return;
  tab.blockedRedirect = r;
  if (tab === active) showRedirectBar(r);
});
function showRedirectBar(r) {
  blockedRedirect = r;
  $('redirectText').innerHTML = 'Stopped this page from sending you to <b></b>, which you didn\'t click.';
  $('redirectText').querySelector('b').textContent = r.site;
  $('redirectBar').hidden = false;
}
$('redirectAllow').addEventListener('click', () => {
  if (!blockedRedirect) return;
  beamline.shieldAllow(blockedRedirect.tabId, blockedRedirect.url);
  const tab = tabByWc(blockedRedirect.tabId); if (tab) tab.blockedRedirect = null;
  $('redirectBar').hidden = true;
});
$('redirectDismiss').addEventListener('click', () => {
  const tab = blockedRedirect && tabByWc(blockedRedirect.tabId); if (tab) tab.blockedRedirect = null;
  $('redirectBar').hidden = true;
});

function shortcut(action) {
  if (action === 't') { newTab(); $('address').focus(); }
  else if (action === 'w') closeTab(active);
  else if (action === 'l') { $('address').focus(); $('address').select(); }
  else if (action === 'r') active.wv.reload();
  else if (action === 'back' && active.wv.canGoBack()) active.wv.goBack();
  else if (action === 'forward' && active.wv.canGoForward()) active.wv.goForward();
}
beamline.onShortcut(shortcut);

document.addEventListener('keydown', (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { closePanel(); return; }
  if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); shortcut('r'); return; }
  if (mod && e.key.toLowerCase() === 't') { e.preventDefault(); newTab(); $('address').focus(); }
  else if (mod && e.key.toLowerCase() === 'w') { e.preventDefault(); closeTab(active); }
  else if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); $('address').focus(); }
  else if (nowPlaying && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    if (e.key === ' ') { e.preventDefault(); tv('toggle'); }
    if (e.key === 'ArrowRight') tv('skip', { by: 10 });
    if (e.key === 'ArrowLeft') tv('skip', { by: -10 });
  }
});

// ---------- from the main process ----------
beamline.onVideoFound((v) => {
  const tab = tabByWc(v.tabId);
  if (!tab) return;
  tab.video = v;
  refresh(tab);
});
beamline.onBlockedCount(({ tabId, count }) => {
  const tab = tabByWc(tabId);
  if (tab) { tab.blocked = count; refresh(tab); }
});
beamline.onOpenTab(({ url, background }) => newTab(url, !background));
beamline.onNotice((msg) => toast(msg, 7000));

// ---------- TVs ----------
function renderTvs() {
  const list = $('tvList');
  list.innerHTML = '';
  if (!tvs.length) {
    list.innerHTML = '<p class="empty">No TVs found yet. Make sure your TVs are on and on the same Wi-Fi as this computer. If Windows asked whether to let Beamline use your network, choose Allow. Then search again, or add a TV by its address.</p>';
    return;
  }
  for (const t of tvs) {
    const b = document.createElement('button');
    b.className = `tv${t.ip === currentTv ? ' selected' : ''}`;
    const res = t.caps && t.caps.maxHeight >= 2160 ? '4K' : 'HD';
    b.innerHTML = '<span class="screen"></span><span class="info"><div class="name"></div><div class="sub"></div></span><span class="res"></span>';
    b.querySelector('.name').textContent = t.name;
    let sub = `${t.model || t.kind}, ${t.address || ''}`;
    if (t.type === 'roku') sub += t.link && t.link.recent ? ` · Beamline app connected (${t.link.version})` : ' · Open Beamline on this TV to connect';
    b.querySelector('.sub').textContent = sub;
    if (t.type === 'roku') b.classList.toggle('linked', !!(t.link && t.link.recent));
    b.querySelector('.res').textContent = `${t.kind || 'TV'} ${res}`;
    b.addEventListener('click', () => { chooseTv(t.ip); $('tvPanel').hidden = true; });
    list.appendChild(b);
  }
}

function chooseTv(ip) {
  currentTv = ip;
  const t = tvs.find((x) => x.ip === ip);
  $('tvName').textContent = t ? t.name : ip;
  $('tvDot').classList.add('on');
  $('typeForm').hidden = !(t && t.type === 'roku');
  $('browseOnTv').hidden = !(t && t.type === 'roku');
  $('copyTvLog').hidden = !(t && t.type === 'roku');
  renderTvs();
}

async function findTvs() {
  $('tvList').innerHTML = '<p class="empty">Looking for TVs on your Wi-Fi&hellip;</p>';
  try {
    const r = await beamline.findTvs();
    tvs = r.tvs;
    if (!currentTv && r.lastTv && tvs.some((t) => t.ip === r.lastTv)) chooseTv(r.lastTv);
    else if (!currentTv && tvs.length === 1) chooseTv(tvs[0].ip);
    renderTvs();
  } catch (err) { $('tvList').textContent = `Couldn't search: ${err.message}`; }
}

function closePanel() { $('tvPanel').hidden = true; $('shieldPanel').hidden = true; $('vpnPanel').hidden = true; }
$('tvButton').addEventListener('click', () => {
  $('tvPanel').hidden = !$('tvPanel').hidden;
  if (!$('tvPanel').hidden) findTvs();
});
// Clicking anywhere else closes the TV list.
document.addEventListener('mousedown', (e) => {
  if ($('tvPanel').hidden && $('shieldPanel').hidden && $('vpnPanel').hidden) return;
  if ($('vpnPanel').contains(e.target) || $('vpnBtn').contains(e.target)) return;
  if ($('tvPanel').contains(e.target) || $('tvButton').contains(e.target)) return;
  if ($('shieldPanel').contains(e.target) || $('shield').contains(e.target)) return;
  closePanel();
});
$('browseOnTv').addEventListener('click', async () => {
  if (!currentTv) return;
  closePanel();
  try {
    await beamline.browseOnTv(currentTv);
    toast('Your TV now shows this browser. Use the Roku remote: arrows move, OK selects, Back goes back.', 7000);
  } catch (err) { toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000); }
});
$('copyTvLog').addEventListener('click', async () => {
  if (!currentTv) return;
  const text = await beamline.copyTvLog(currentTv);
  const lines = text.split('\n').length - 1;
  toast(lines > 0 ? `Copied the TV log (${lines} lines). Paste it into your message to Beamline support.` : 'Copied. The log is empty so far: open Beamline on the TV, try again, then copy the log.', 7000);
});
$('setupHelp').addEventListener('click', () => {
  closePanel();
  newTab('https://github.com/haisakie/beamline-app#set-up-your-roku-once-about-5-minutes');
});
$('findTvs').addEventListener('click', findTvs);
$('addTvForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const ip = $('tvIp').value.trim();
  if (!ip) return;
  try {
    const t = await beamline.addTv(ip);
    tvs = [...tvs.filter((x) => x.ip !== t.ip), t];
    chooseTv(t.ip);
    $('tvIp').value = '';
  } catch (err) { toast(`Couldn't reach a Roku at ${ip}: ${err.message}`); }
});

// ---------- Send to TV ----------
$('send').addEventListener('click', async () => {
  if (!currentTv) { $('tvPanel').hidden = false; await findTvs(); if (!currentTv) return; }
  const tab = active;
  $('send').disabled = true;
  $('sendLabel').textContent = 'Sending to your TV';
  try {
    const position = tab.resume && tab.resume.position > 5 ? tab.resume.position : 0;
    const r = await beamline.sendToTv({ tabId: tab.wcId, ip: currentTv, title: tab.title, position });
    tab.resume = null;
    showNowPlaying({ ip: currentTv, title: tab.title, mode: r.mode, label: r.label });
  } catch (err) {
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000);
  } finally { refresh(tab); }
});

function showNowPlaying({ ip, title, mode, label }) {
  nowPlaying = { ip, duration: 0, state: 'loading', mode };
  $('nowPlaying').hidden = false;
  $('npTitle').textContent = title || 'Now on TV';
  $('npState').textContent = 'Starting on TV';
  $('npQuality').textContent = label || '';
  setMode(mode);
}

function setMode(mode) {
  const el = $('npMode');
  el.className = `mode ${mode}`;
  el.textContent = mode === 'direct' ? 'Safe to turn off your PC' : 'Keep your PC on';
  el.title = mode === 'direct' ? 'The TV is getting the video straight from the website.' : 'The video is going through this computer, so keep it on until the video ends.';
}

beamline.onTvSent((r) => {
  if (r.fromRemote) { showNowPlaying({ ip: r.ip, title: r.title, mode: r.mode, label: r.label }); return; }
  if (nowPlaying && r.ip === nowPlaying.ip) { nowPlaying.mode = r.mode; setMode(r.mode); }
});
beamline.onTvQuality(({ ip, label }) => { if (nowPlaying && ip === nowPlaying.ip) $('npQuality').textContent = label; });
beamline.onTvStatus((s) => {
  if (!nowPlaying || s.ip !== nowPlaying.ip) return;
  nowPlaying.state = s.state;
  if (typeof s.position === 'number') { nowPlaying.position = s.position; nowPlaying.positionAt = Date.now(); }
  const names = { playing: 'Playing on TV', paused: 'Paused', buffering: 'Buffering', loading: 'Starting on TV', stopped: 'Stopped', finished: 'Finished', error: "The TV couldn't play this video" };
  $('npState').textContent = s.error ? `${names.error}: ${s.error}` : (names[s.state] || s.state);
  $('npPauseIcon').hidden = s.state !== 'playing';
  $('npPlayIcon').hidden = s.state === 'playing';
  if (s.duration) { nowPlaying.duration = s.duration; $('npSeek').max = Math.floor(s.duration); $('npDuration').textContent = fmtTime(s.duration); }
  if (!seeking && typeof s.position === 'number') { $('npSeek').value = Math.floor(s.position); $('npTime').textContent = fmtTime(s.position); paintSeek(); }
  if (s.state === 'stopped' || s.state === 'finished') setTimeout(() => { if (nowPlaying && ['stopped', 'finished'].includes(nowPlaying.state)) $('nowPlaying').hidden = true; }, 4000);
});

function paintSeek() {
  const el = $('npSeek');
  const max = Number(el.max) || 1;
  el.style.setProperty('--p', `${(Number(el.value) / max) * 100}%`);
}

function tv(cmd, extra) {
  if (!nowPlaying) return;
  beamline.tvCommand(nowPlaying.ip, cmd, extra).catch((err) => toast(err.message));
}

$('npToggle').addEventListener('click', () => tv('toggle'));
$('npBack10').addEventListener('click', () => tv('skip', { by: -10 }));
$('npFwd10').addEventListener('click', () => tv('skip', { by: 10 }));
$('npStop').addEventListener('click', () => { tv('stop'); $('nowPlaying').hidden = true; nowPlaying = null; });
$('npSeek').addEventListener('input', () => { seeking = true; $('npTime').textContent = fmtTime($('npSeek').value); paintSeek(); });
$('npSeek').addEventListener('change', () => { tv('seek', { pos: $('npSeek').value }); setTimeout(() => { seeking = false; }, 1500); });
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('typeText').value;
  if (!text || !nowPlaying) return;
  beamline.typeOnTv(nowPlaying.ip, text).catch((err) => toast(err.message));
  $('typeText').value = '';
});

// ---------- updates ----------
let update = null;
beamline.onUpdateAvailable((u) => {
  update = u;
  $('updateBtn').disabled = false;
  $('updateText').textContent = u.selfUpdate ? `Update to ${u.version}` : `Get ${u.version}`;
  $('updateBtn').title = u.selfUpdate ? `Downloads Beamline ${u.version} and restarts. Your tabs come back.` : 'Opens the download page for the new version.';
  $('updateBtn').hidden = false;
});
beamline.onUpdateProgress((p) => {
  $('updateBtn').hidden = false; $('updateBtn').disabled = p < 1;
  $('updateText').textContent = p < 1 ? `Downloading update ${Math.round(p * 100)}%` : 'Restarting';
});
beamline.appVersion().then((v) => { $('versionLine').textContent = `Beamline ${v}`; document.querySelector('.logo').title = `Beamline ${v}`; });
$('updateBtn').addEventListener('click', async () => {
  if (!update) return;
  $('updateBtn').disabled = true;
  if (update.selfUpdate) $('updateText').textContent = 'Updating';
  try {
    await beamline.installUpdate();
    if (!update.selfUpdate) $('updateBtn').disabled = false;
  } catch (err) {
    $('updateBtn').disabled = false;
    $('updateText').textContent = `Update to ${update.version}`;
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000);
  }
});

// ---------- a video didn't load ----------
let videoErr = null;
beamline.onVideoError((v) => {
  if (!active || v.tabId !== active.wcId) return;
  videoErr = v;
  $('videoNoShield').hidden = !v.shieldOn;
  $('videoVpn').hidden = v.vpnOn;
  $('videoText').textContent = v.shieldOn || !v.vpnOn
    ? "The video on this page didn't load. Some sites need Shield off, or the VPN on."
    : "The video on this page didn't load.";
  $('videoBar').hidden = false;
});
$('videoDismiss').addEventListener('click', () => { $('videoBar').hidden = true; });
$('videoNoShield').addEventListener('click', async () => {
  $('videoBar').hidden = true;
  await beamline.shieldToggle(videoErr.tabId, true);
  toast(`Shield is off for ${videoErr.site}. Turn it back on with the shield button.`, 7000);
});
$('videoVpn').addEventListener('click', async () => {
  $('videoBar').hidden = true;
  renderVpn(await beamline.vpnConnect());
  if (vpnNow.status === 'on') active.wv.reload(); else $('vpnPanel').hidden = false;
});

// ---------- the TV can't reach this PC ----------
beamline.onTvLinked(({ address, version }) => {
  const t = tvs.find((x) => x.address === address);
  if (t) { t.link = { version, recent: true }; renderTvs(); }
});
beamline.onTvBlocked((d) => {
  $('firewallText').textContent = d && d.atStart
    ? (d.blocked ? 'Windows Firewall is blocking your TVs from reaching Beamline.' : "Windows Firewall hasn't allowed TVs to reach Beamline yet.")
    : "Your TV can't reach this PC. Windows Firewall is blocking it.";
  $('firewallBar').hidden = false;
});
$('firewallDismiss').addEventListener('click', () => { $('firewallBar').hidden = true; });
$('firewallFix').addEventListener('click', async () => {
  const btn = $('firewallFix'); btn.disabled = true; btn.textContent = 'Waiting for Windows';
  try {
    await beamline.fixFirewall();
    $('firewallBar').hidden = true;
    toast('Done. Your TVs can now reach Beamline.', 7000);
  } catch (err) {
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000);
  } finally { btn.disabled = false; btn.textContent = 'Allow TV connections'; }
});

// ---------- VPN ----------
let vpnNow = { status: 'off', mode: 'traffic' };
const COUNTRY = (code) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code); } catch (_) { return code; } };
function renderVpn(st) {
  vpnNow = st;
  const on = st.status === 'on'; const busy = st.status === 'connecting'; const blocked = st.status === 'blocked';
  $('vpnPanel').classList.toggle('on', on);
  $('vpnPanel').classList.toggle('busy', busy);
  $('vpnBtn').className = `vpn-chip${on ? ' on' : ''}${busy ? ' busy' : ''}${blocked ? ' blocked' : ''}`;
  $('vpnLabel').textContent = on ? (st.mode === 'dns' ? '1.1.1.1' : 'WARP') : 'VPN';
  $('vpnTitle').textContent = on ? 'Connected' : busy ? 'Connecting' : blocked ? 'Paused' : 'Disconnected';
  $('vpnSub').textContent = on ? (st.mode === 'dns' ? 'Your lookups are private.' : 'Your Internet is private.') : blocked ? 'WARP dropped, so pages are paused.' : 'Your Internet is not private.';
  $('vpnToggle').textContent = on || blocked ? 'Disconnect' : busy ? 'Connecting' : 'Connect';
  $('vpnToggle').disabled = busy;
  const where = st.country ? `Showing up in ${COUNTRY(st.country)}${st.colo ? ` (Cloudflare ${st.colo})` : ''}.` : '';
  $('vpnDetail').textContent = st.status === 'error' ? st.detail : [st.detail, where].filter(Boolean).join(' ');
  $('vpnModeSel').value = st.mode || 'traffic';
}
beamline.onVpnState(renderVpn);
beamline.vpnState().then(renderVpn).catch(() => {});
$('vpnBtn').addEventListener('click', () => {
  const open = $('vpnPanel').hidden;
  closePanel();
  $('vpnPanel').hidden = !open;
});
$('vpnToggle').addEventListener('click', async () => {
  try {
    renderVpn(vpnNow.status === 'on' || vpnNow.status === 'blocked' ? await beamline.vpnDisconnect() : await beamline.vpnConnect());
  } catch (err) { toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000); }
});
$('vpnModeSel').addEventListener('change', async () => { renderVpn(await beamline.vpnMode($('vpnModeSel').value)); });

// ---------- the TV app is out of date ----------
let tvUpdate = null;
beamline.onTvAppOutdated((u) => {
  tvUpdate = u;
  $('tvUpdateText').textContent = u.error
    ? `Couldn't update the Beamline app on ${u.name}: ${u.error}`
    : `The Beamline app on ${u.name} is out of date (${u.version}, newest is ${u.latest}). Enter the Roku's developer password once and Beamline keeps it updated from now on.`;
  $('tvUpdate').hidden = false;
  if ($('tvPanel').hidden) toast(`The Beamline app on ${u.name} needs an update. Open the TV list to update it.`, 8000);
});
$('tvUpdateForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!tvUpdate) return;
  const btn = $('tvUpdateForm').querySelector('button');
  btn.disabled = true; btn.textContent = 'Updating';
  try {
    const r = await beamline.updateTvApp(tvUpdate.ip, $('tvDevPass').value);
    $('tvUpdate').hidden = true; $('tvDevPass').value = '';
    toast(`Updated the Beamline app on ${tvUpdate.name} to ${r.version}. It restarts on the TV.`);
  } catch (err) {
    toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000);
  } finally { btn.disabled = false; btn.textContent = 'Update TV app'; }
});

// ---------- start: pick up where you left off ----------
beamline.getSession().then(({ session }) => {
  const urls = session && Array.isArray(session.tabs) && session.tabs.length ? session.tabs : [''];
  urls.forEach((u, i) => newTab(u || HOME, i === 0));
  const idx = session && session.active >= 0 && session.active < tabs.length ? session.active : 0;
  activate(tabs[idx]);
}).catch(() => newTab(HOME));
beamline.findTvs().then((r) => {
  tvs = r.tvs;
  if (r.lastTv && tvs.some((t) => t.ip === r.lastTv)) chooseTv(r.lastTv);
  else if (tvs.length === 1) chooseTv(tvs[0].ip);
}).catch(() => {});

// ---------- Watch Together ----------
// The panel is its own page (watch/watch.html, shared with the phone app). It
// asks this window about the video in the current tab (or on the TV, if the
// tab's video is playing there) and tells it how much room it needs.
const watchFrame = $('watchFrame');
let watchMode = 'hidden';
let shareTab = null;

function setWatchLayout(mode) {
  watchMode = mode;
  watchFrame.hidden = mode === 'hidden';
  document.body.classList.toggle('watch-full', mode === 'full');
  $('watchBtn').classList.toggle('on', mode !== 'hidden');
  sizeViews();
}

$('watchBtn').addEventListener('click', () => {
  if (!watchFrame.src) watchFrame.src = beamline.watchPage;
  if (watchMode === 'hidden') {
    setWatchLayout('panel');
    watchFrame.contentWindow && watchFrame.contentWindow.postMessage({ event: 'open' }, '*');
  } else {
    setWatchLayout('hidden');
    watchFrame.contentWindow && watchFrame.contentWindow.postMessage({ event: 'hidden' }, '*');
  }
});

const onTv = () => nowPlaying && !['stopped', 'finished', 'error'].includes(nowPlaying.state);

async function watchState() {
  if (onTv()) {
    const moving = nowPlaying.state === 'playing' && nowPlaying.positionAt;
    const t = (nowPlaying.position || 0) + (moving ? (Date.now() - nowPlaying.positionAt) / 1000 : 0);
    return { ready: true, paused: nowPlaying.state !== 'playing', t, duration: nowPlaying.duration || 0, title: $('npTitle').textContent, tv: true };
  }
  if (!active || !active.wcId) return { ready: false };
  return beamline.watchState(active.wcId);
}

async function watchCommand(op, t) {
  if (onTv()) {
    if (op === 'seek') return beamline.tvCommand(nowPlaying.ip, 'seek', { pos: Math.max(0, Math.round(t)) });
    return beamline.tvCommand(nowPlaying.ip, op);
  }
  if (!active || !active.wcId) return false;
  return beamline.watchControl(active.wcId, op, t);
}

window.addEventListener('message', async (e) => {
  if (e.source !== watchFrame.contentWindow) return;
  const m = e.data;
  if (!m || !m.beamlineWatch) return;
  let value = null;
  try {
    if (m.type === 'state') value = await watchState();
    else if (m.type === 'cmd') value = await watchCommand(m.data.op, m.data.t);
    else if (m.type === 'share') { shareTab = active && active.wcId; value = shareTab ? await beamline.watchShare(shareTab) : null; }
    else if (m.type === 'rect') value = shareTab ? await beamline.watchRect(shareTab) : null;
    else if (m.type === 'layout') { setWatchLayout(m.data); value = true; }
    else if (m.type === 'notify') { if (watchMode === 'hidden') toast(m.data); value = true; }
    else if (m.type === 'room') { beamline.watchRoom(m.data); value = true; }
    else if (m.type === 'tvmsg') { beamline.watchTvMsg(m.data); value = true; }
    else if (m.type === 'tvs') value = { tvs: tvs.map((t) => ({ id: t.ip, name: t.name || t.ip })), current: currentTv };
    else if (m.type === 'live-start') value = await beamline.watchLiveStart(m.data);
    else if (m.type === 'live-chunk') { beamline.watchLiveChunk(m.data); value = true; }
    else if (m.type === 'live-state') value = await beamline.watchLiveState();
    else if (m.type === 'live-stop') value = await beamline.watchLiveStop();
  } catch (_) { value = null; }
  watchFrame.contentWindow.postMessage({ reply: m.id, value }, '*');
});

// The TV can run Watch Together too: it asks this window, which passes it on
// to the room (loading it in the background if it isn't open yet).
function watchReady() {
  if (watchFrame.src) return Promise.resolve();
  watchFrame.src = beamline.watchPage;
  return new Promise((resolve) => watchFrame.addEventListener('load', () => setTimeout(resolve, 300), { once: true }));
}
beamline.onWatchRemote(async (body) => {
  await watchReady();
  watchFrame.contentWindow.postMessage({ event: 'remote', data: body }, '*');
});

// Continue watching, picked on the TV: open it, and send it to that TV as
// soon as the video is found.
beamline.onTvResume(({ item, tvId }) => {
  const tab = newTab(item.url, true);
  tab.resume = { url: item.url, position: item.position };
  tab.pendingResume = item.position;
  tab.autoSend = { tvId, until: Date.now() + 60000 };
});
beamline.onVideoFound(async (v) => {
  const tab = tabByWc(v.tabId);
  if (!tab || !tab.autoSend || Date.now() > tab.autoSend.until) return;
  const { tvId } = tab.autoSend;
  tab.autoSend = null;
  try {
    const position = tab.resume && tab.resume.position > 5 ? tab.resume.position : 0;
    const r = await beamline.sendToTv({ tabId: tab.wcId, ip: tvId, title: tab.title, position });
    tab.resume = null;
    showNowPlaying({ ip: tvId, title: tab.title, mode: r.mode, label: r.label });
  } catch (err) { toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 8000); }
});
