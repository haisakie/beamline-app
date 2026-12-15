// Watches every request a tab makes and reports likely video streams to the
// app (through the tab's top frame, so each report lands on the right tab).
// Same rules as the PC app's finder (pc/src/core/finder.js).
const AD = /(doubleclick|googlesyndication|imasdk|googleads|adservice|adsystem|adnxs|moatads|springserve|spotx|freewheel|fwmrm|innovid|teads|tremorhub|vidazoo|aniview|adtelligent|primis|connatix|\/\/ads\.|\/ads?\/|[?&]ad_?(unit|tag)=|[/._-](vast|vmap)[/._?-]|preroll|pre-roll|midroll)/i;
const SEGMENT = /\.(ts|m4s|aac|m4a|mp3|vtt|webvtt|key|cmfv|cmfa)(\?|$)/i;
const TYPES = ['media', 'xmlhttprequest', 'other', 'object'];

function classify(url, ct) {
  ct = (ct || '').toLowerCase().split(';')[0].trim();
  if (/mpegurl/.test(ct) || /\.m3u8(\?|$)/i.test(url)) return 'hls';
  if (/dash\+xml/.test(ct) || /\.mpd(\?|$)/i.test(url)) return 'dash';
  if (SEGMENT.test(url) || ct === 'video/mp2t' || ct === 'video/iso.segment') return null;
  if (ct === 'video/mp4' || /\.mp4(\?|$)/i.test(url)) return 'mp4';
  if (ct === 'video/webm' || /\.webm(\?|$)/i.test(url)) return 'webm';
  if (ct === 'video/x-matroska' || /\.mkv(\?|$)/i.test(url)) return 'mkv';
  if (ct === 'video/quicktime' || /\.mov(\?|$)/i.test(url)) return 'mp4';
  return null;
}

const sent = new Map(); // requestId -> request headers
const KEEP = ['cookie', 'referer', 'origin', 'user-agent', 'authorization'];

browser.webRequest.onSendHeaders.addListener((d) => {
  if (d.tabId < 0) return;
  const h = {};
  for (const x of d.requestHeaders || []) {
    const n = x.name.toLowerCase();
    if (KEEP.includes(n)) h[n] = x.value;
  }
  sent.set(d.requestId, h);
  if (sent.size > 800) sent.delete(sent.keys().next().value);
}, { urls: ['<all_urls>'], types: TYPES }, ['requestHeaders']);

browser.webRequest.onHeadersReceived.addListener((d) => {
  const req = sent.get(d.requestId) || {};
  sent.delete(d.requestId);
  if (d.tabId < 0 || d.statusCode >= 400) return;
  const h = {};
  for (const x of d.responseHeaders || []) h[x.name.toLowerCase()] = x.value;
  const kind = classify(d.url, h['content-type']);
  if (!kind || AD.test(d.url)) return;
  let size = Number(h['content-length'] || 0);
  const cr = /\/(\d+)$/.exec(h['content-range'] || '');
  if (cr) size = Number(cr[1]);
  toTop(d.tabId, { type: 'stream', url: d.url, kind, size, headers: req });
}, { urls: ['<all_urls>'], types: TYPES }, ['responseHeaders']);

function toTop(tabId, msg) {
  browser.tabs.sendMessage(tabId, { toApp: msg }, { frameId: 0 }).catch(() => {});
}

// Messages from page scripts in any frame of a tab.
browser.runtime.onMessage.addListener((m, sender) => {
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) return;
  if (m.playing) toTop(tabId, Object.assign({ type: 'playing' }, m.playing));
  if (m.broadcast) browser.tabs.sendMessage(tabId, m.broadcast).catch(() => {});
});
