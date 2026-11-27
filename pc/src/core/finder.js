'use strict';
// The video finder: watches the requests a tab makes and picks out the real
// video stream (not ads, not individual segments).

const AD_PATTERN = /(doubleclick|googlesyndication|imasdk|googleads|adservice|adsystem|adnxs|moatads|springserve|spotx|freewheel|fwmrm|innovid|teads|tremorhub|vidazoo|aniview|adtelligent|primis|connatix|\/\/ads\.|\/ads?\/|[?&]ad_?(unit|tag)=|[/._-](vast|vmap)[/._?-]|preroll|pre-roll|midroll)/i;

const SEGMENT_PATTERN = /\.(ts|m4s|aac|m4a|mp3|vtt|webvtt|key|cmfv|cmfa)(\?|$)/i;

function classify(url, contentType = '') {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (/mpegurl/.test(ct) || /\.m3u8(\?|$)/i.test(url)) return 'hls';
  if (/dash\+xml/.test(ct) || /\.mpd(\?|$)/i.test(url)) return 'dash';
  if (SEGMENT_PATTERN.test(url) || ct === 'video/mp2t' || ct === 'video/iso.segment') return null;
  if (ct === 'video/mp4' || /\.mp4(\?|$)/i.test(url)) return 'mp4';
  if (ct === 'video/webm' || /\.webm(\?|$)/i.test(url)) return 'webm';
  if (ct === 'video/x-matroska' || /\.mkv(\?|$)/i.test(url)) return 'mkv';
  if (ct === 'video/quicktime' || /\.mov(\?|$)/i.test(url)) return 'mp4';
  return null;
}

function isAd(url) { return AD_PATTERN.test(url); }

function contentLength(headers) {
  const cr = headers['content-range'];
  if (cr) { const m = /\/(\d+)$/.exec(cr); if (m) return Number(m[1]); }
  return Number(headers['content-length'] || 0);
}

function lower(obj) {
  const o = {};
  for (const [k, v] of Object.entries(obj || {})) o[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  return o;
}

class VideoFinder {
  constructor() {
    this.tabs = new Map(); // tabId -> { pending: Map(url -> requestHeaders), candidates: Map(url -> cand), playing }
  }

  _tab(id) {
    if (!this.tabs.has(id)) this.tabs.set(id, { pending: new Map(), candidates: new Map(), playing: null, pageUrl: '' });
    return this.tabs.get(id);
  }

  resetTab(id, pageUrl = '') {
    this.tabs.set(id, { pending: new Map(), candidates: new Map(), playing: null, pageUrl });
  }

  removeTab(id) { this.tabs.delete(id); }

  // Call with the headers the browser actually sent (cookies, referer, ...).
  onRequest(tabId, url, requestHeaders) {
    if (!/^https?:/i.test(url)) return;
    const t = this._tab(tabId);
    t.pending.set(url, lower(requestHeaders));
    if (t.pending.size > 500) t.pending.delete(t.pending.keys().next().value);
  }

  // Returns the new/updated candidate, or null.
  onResponse(tabId, url, statusCode, responseHeaders) {
    if (statusCode >= 400 || !/^https?:/i.test(url)) return null;
    const rh = lower(responseHeaders);
    const kind = classify(url, rh['content-type'] || '');
    if (!kind || isAd(url)) return null;
    const t = this._tab(tabId);
    const reqHeaders = t.pending.get(url) || {};
    const existing = t.candidates.get(url);
    const cand = existing || { url, kind, firstSeen: Date.now(), hits: 0 };
    cand.hits++;
    cand.requestHeaders = reqHeaders;
    cand.size = Math.max(cand.size || 0, contentLength(rh));
    t.candidates.set(url, cand);
    return cand;
  }

  // From the page script: which <video> is playing, how big, how long.
  onPlaying(tabId, info) {
    const t = this._tab(tabId);
    t.playing = { ...info, at: Date.now() };
    if (info.src && /^https?:/i.test(info.src)) {
      const kind = classify(info.src, '') || 'mp4';
      if (!isAd(info.src) && !t.candidates.has(info.src)) {
        t.candidates.set(info.src, { url: info.src, kind, firstSeen: Date.now(), hits: 1, requestHeaders: {}, size: 0, fromElement: true });
      }
    }
  }

  // A playlist recognised by its contents (#EXTM3U / <MPD), whatever its
  // name or file type: sites often disguise streams as .txt, .png or .js.
  onSniffed(tabId, url, kind, isMaster) {
    if (!/^https?:/i.test(url) || isAd(url)) return null;
    const t = this._tab(tabId);
    const cand = t.candidates.get(url) || { url, kind, firstSeen: Date.now(), hits: 0, size: 0 };
    cand.kind = kind; cand.hits++; cand.sniffed = true;
    if (kind === 'hls') cand.master = !!isMaster;
    cand.requestHeaders = cand.requestHeaders && Object.keys(cand.requestHeaders).length ? cand.requestHeaders : (t.pending.get(url) || {});
    t.candidates.set(url, cand);
    return cand;
  }

  // Master playlists are worth knowing about: they list every quality.
  markMaster(tabId, url, isMaster) {
    const c = this._tab(tabId).candidates.get(url);
    if (c) c.master = isMaster;
  }

  score(c, playing) {
    let s = 0;
    if (c.kind === 'hls') s += c.master ? 100 : 60;
    if (c.kind === 'dash') s += 90;
    if (['mp4', 'webm', 'mkv'].includes(c.kind)) {
      s += 40;
      if (c.size > 50e6) s += 30; else if (c.size > 5e6) s += 15; else if (c.size && c.size < 2e6) s -= 50; // tiny = ad or preview
    }
    if (playing && playing.src === c.url) s += 50;
    if (playing && playing.duration && playing.duration < 45) s -= 30; // short clip playing: probably an ad
    s += Math.min(c.hits, 10);
    s += c.firstSeen / 1e13; // tie-break: newer wins
    return s;
  }

  best(tabId) {
    const t = this.tabs.get(tabId);
    if (!t || !t.candidates.size) return null;
    // Ignore media playlists that a known master playlist already covers.
    const list = [...t.candidates.values()];
    const hasMaster = list.some((c) => c.kind === 'hls' && c.master);
    const pool = list.filter((c) => !(hasMaster && c.kind === 'hls' && c.master === false));
    return pool.sort((a, b) => this.score(b, t.playing) - this.score(a, t.playing))[0] || null;
  }

  candidates(tabId) {
    const t = this.tabs.get(tabId);
    return t ? [...t.candidates.values()] : [];
  }
}

module.exports = { VideoFinder, classify, isAd };
