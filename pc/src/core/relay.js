'use strict';
// The relay: a small HTTP server on the home network that passes a website's
// video stream to the TV without changing a single video byte.
//
// URL scheme:  /r/<sid>/<http|https>/<host[:port]>/<path>?<query>
// Mirroring the upstream path means relative URLs inside playlists (HLS and
// DASH) resolve to relay URLs on the TV with no rewriting at all.

const http = require('http');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { Readable } = require('stream');
const { EventEmitter } = require('events');
const hls = require('./hls');

const PASS_RESPONSE_HEADERS = [
  'content-type', 'content-length', 'content-range', 'accept-ranges',
  'last-modified', 'etag',
];

function isPrivateAddress(addr = '') {
  const a = addr.replace(/^::ffff:/, '');
  return (
    a === '127.0.0.1' || a === '::1' ||
    /^10\./.test(a) || /^192\.168\./.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    /^169\.254\./.test(a) || /^f[cd][0-9a-f]{2}:/i.test(a) || /^fe80:/i.test(a)
  );
}

function looksLikePlaylist(url, contentType) {
  const ct = (contentType || '').toLowerCase();
  if (/mpegurl/.test(ct) || /dash\+xml/.test(ct)) return true;
  return /\.(m3u8|mpd)(\?|$)/i.test(url);
}

class LruCache {
  constructor(maxBytes) { this.max = maxBytes; this.size = 0; this.map = new Map(); }
  get(k) {
    const v = this.map.get(k);
    if (v) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }
  set(k, v) {
    if (v.body.length > this.max / 4) return;
    if (this.map.has(k)) this.size -= this.map.get(k).body.length;
    this.map.set(k, v);
    this.size += v.body.length;
    while (this.size > this.max) {
      const [oldK, oldV] = this.map.entries().next().value;
      this.map.delete(oldK);
      this.size -= oldV.body.length;
    }
  }
}

class RelayServer extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.port = opts.port || 0;
    this.host = opts.host || '0.0.0.0';
    this.sessions = new Map();
    this.routes = new Map(); // extra handlers, e.g. /b/... for browsing from the TV
    this.cache = new LruCache(opts.cacheBytes || 256 * 1024 * 1024);
    this.inflight = new Map();
    this.prefetchCount = opts.prefetchCount ?? 3;
    this.fetchImpl = opts.fetch || globalThis.fetch;
    this.ffmpegPath = opts.ffmpegPath || 'ffmpeg';
    this.server = http.createServer((req, res) => this._handle(req, res).catch((err) => {
      this.emit('log', `relay error: ${err.message}`);
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('relay error');
    }));
    this.server.keepAliveTimeout = 65000;
  }

  // A fixed port means the TV app's saved address still works after
  // Beamline restarts. If something else has it, any free port will do (the
  // TV app then finds the PC again by itself).
  listen() {
    return new Promise((resolve, reject) => {
      const done = () => { this.port = this.server.address().port; resolve(this.port); };
      const onError = (err) => {
        if (err.code === 'EADDRINUSE' && this.port !== 0) {
          this.port = 0;
          this.server.listen(0, this.host, done);
        } else reject(err);
      };
      this.server.once('error', onError);
      this.server.listen(this.port, this.host, () => { this.server.off('error', onError); done(); });
    });
  }

  close() { return new Promise((r) => this.server.close(() => r())); }

  // headers: object, or function(url) -> object (lets Electron supply the
  // right cookies for each CDN host). caps: what the TV can decode.
  addSession({ url, headers = {}, lockBest = true, caps = {}, meta = {} }) {
    const sid = crypto.randomBytes(12).toString('hex');
    const session = { sid, url, headers, lockBest, caps, meta, created: Date.now(), variant: null };
    this.sessions.set(sid, session);
    return session;
  }

  removeSession(sid) { this.sessions.delete(sid); }

  // handler(req, res, parts, url): parts are the path pieces after the prefix.
  route(prefix, handler) { this.routes.set(prefix, handler); }

  relayUrl(sid, upstreamUrl, hostAddress) {
    const u = new URL(upstreamUrl);
    const base = hostAddress ? `http://${hostAddress}:${this.port}` : '';
    return `${base}/r/${sid}/${u.protocol.replace(':', '')}/${u.host}${u.pathname}${u.search}`;
  }

  statusUrl(sid, hostAddress) { return `http://${hostAddress}:${this.port}/status/${sid}`; }

  // For TVs that can't play streaming playlists (many DLNA TVs): one
  // continuous MPEG-TS stream, repackaged with the video and audio untouched.
  remuxUrl(sid, hostAddress) { return `http://${hostAddress}:${this.port}/x/${sid}/stream.ts`; }

  _remux(session, req, res) {
    const input = `http://127.0.0.1:${this.port}${this.relayUrl(session.sid, session.url)}`;
    const ff = spawn(this.ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-i', input,
      '-map', '0:v:0?', '-map', '0:a?', '-c', 'copy', // copy: never re-encode
      '-f', 'mpegts', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err += d; });
    ff.on('error', (e) => {
      this.emit('log', `ffmpeg could not start: ${e.message}`);
      if (!res.headersSent) { res.writeHead(500); res.end(); }
    });
    ff.on('close', (code) => { if (code && err) this.emit('log', `ffmpeg: ${err.slice(0, 300)}`); });
    res.writeHead(200, { 'content-type': 'video/mp2t', 'access-control-allow-origin': '*', 'transferMode.dlna.org': 'Streaming', 'contentFeatures.dlna.org': 'DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000' });
    if (req.method === 'HEAD') { ff.kill(); return res.end(); }
    ff.stdout.pipe(res);
    req.on('close', () => ff.kill('SIGKILL'));
  }

  _upstreamFromPath(rest, search) {
    const m = rest.match(/^(https?)\/([^/]+)(\/.*)?$/);
    if (!m) return null;
    return `${m[1]}://${m[2]}${m[3] || '/'}${search || ''}`;
  }

  async _headersFor(session, url) {
    const h = typeof session.headers === 'function' ? await session.headers(url) : session.headers;
    const out = {};
    for (const [k, v] of Object.entries(h || {})) {
      const lk = k.toLowerCase();
      if (['host', 'range', 'accept-encoding', 'connection', 'content-length'].includes(lk)) continue;
      if (lk.startsWith('sec-fetch') || lk.startsWith(':')) continue;
      out[lk] = v;
    }
    out['accept-encoding'] = 'identity'; // never let compression touch bytes or lengths
    return out;
  }

  async _handle(req, res) {
    if (!isPrivateAddress(req.socket.remoteAddress)) {
      res.writeHead(403); return res.end();
    }
    const u = new URL(req.url, 'http://relay.local');
    const parts = u.pathname.split('/');

    if (u.pathname === '/ping') { res.writeHead(200); return res.end('ok'); }

    if (u.pathname === '/speedtest') {
      const mb = Math.min(Number(u.searchParams.get('mb')) || 20, 200);
      const chunk = crypto.randomBytes(1024 * 1024); // random: nothing can compress it
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': mb * chunk.length, 'cache-control': 'no-store' });
      let sent = 0;
      const pump = () => {
        while (sent < mb) { sent++; if (!res.write(chunk)) return res.once('drain', pump); }
        res.end();
      };
      return pump();
    }

    if (parts[1] === 'status' && req.method === 'POST') {
      const sid = parts[2];
      const body = await readBody(req, 64 * 1024);
      let data = {};
      try { data = JSON.parse(body.toString('utf8')); } catch (_) { /* ignore */ }
      if (this.sessions.has(sid)) this.emit('status', sid, data);
      res.writeHead(204); return res.end();
    }

    // Chromecast's player needs CORS on every playlist and segment.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', 'range, content-type');
    res.setHeader('access-control-expose-headers', 'content-length, content-range, accept-ranges');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    if (this.routes.has(parts[1])) return this.routes.get(parts[1])(req, res, parts.slice(2), u);

    if (parts[1] === 'x') {
      const s = this.sessions.get(parts[2]);
      if (!s) { res.writeHead(404); return res.end('unknown session'); }
      return this._remux(s, req, res);
    }

    if (parts[1] !== 'r') { res.writeHead(404); return res.end(); }
    const session = this.sessions.get(parts[2]);
    if (!session) { res.writeHead(404); return res.end('unknown session'); }
    const upstream = this._upstreamFromPath(parts.slice(3).join('/'), u.search);
    if (!upstream) { res.writeHead(400); return res.end(); }

    const headers = await this._headersFor(session, upstream);
    const range = req.headers.range;

    // Serve prefetched segments straight from memory.
    if (!range && req.method === 'GET') {
      const hit = this.cache.get(upstream) || (this.inflight.has(upstream) && await this.inflight.get(upstream));
      if (hit) {
        res.writeHead(200, { ...hit.headers, 'content-length': hit.body.length });
        return res.end(hit.body);
      }
    }

    if (range) headers.range = range;
    const up = await this.fetchImpl(upstream, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, redirect: 'follow' });
    const ct = up.headers.get('content-type') || '';

    // Playlists are recognised by name, type or (for disguised ones, e.g.
    // served as .txt or .png) by their first bytes.
    const len = Number(up.headers.get('content-length') || 0);
    const maybeDisguised = !range && up.ok && !(session.segments || []).includes(upstream) &&
      /text|octet|json|image|javascript/i.test(ct) && (!len || len < 2e6);
    let sniffedText = null;
    if (maybeDisguised && !looksLikePlaylist(upstream, ct)) {
      const buf = Buffer.from(await up.arrayBuffer());
      const head = buf.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
      if (head.startsWith('#EXTM3U') || /^(<\?xml[^>]*>\s*)?<MPD[\s>]/i.test(head)) sniffedText = buf.toString('utf8');
      else {
        res.writeHead(up.status, { 'content-type': ct || 'application/octet-stream', 'content-length': buf.length, 'accept-ranges': 'bytes' });
        return res.end(req.method === 'HEAD' ? undefined : buf);
      }
    }

    if (up.ok && !range && (sniffedText !== null || looksLikePlaylist(upstream, ct))) {
      const text = sniffedText !== null ? sniffedText : await up.text();
      const out = this._rewritePlaylist(session, text, up.url || upstream, upstream, req.headers.host);
      const buf = Buffer.from(out, 'utf8');
      const isDash = /<MPD[\s>]/i.test(text.slice(0, 4096));
      res.writeHead(up.status, {
        'content-type': isDash ? 'application/dash+xml' : 'application/vnd.apple.mpegurl',
        'content-length': buf.length,
        'cache-control': 'no-cache',
      });
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }

    const outHeaders = {};
    for (const h of PASS_RESPONSE_HEADERS) {
      const v = up.headers.get(h);
      if (v) outHeaders[h] = v;
    }
    if (!outHeaders['accept-ranges']) outHeaders['accept-ranges'] = 'bytes';
    // Stream pieces disguised as images or text: tell the TV what they are.
    if ((session.segments || []).includes(upstream) && !/video|audio|mp2t|mp4/i.test(ct)) {
      outHeaders['content-type'] = /\.(m4s|mp4|cmfv)(\?|$)/i.test(upstream) ? 'video/mp4' : 'video/mp2t';
    }
    res.writeHead(up.status, outHeaders);
    if (req.method === 'HEAD' || !up.body) return res.end();
    const stream = Readable.fromWeb(up.body);
    req.on('close', () => stream.destroy());
    stream.pipe(res);
    this._prefetchAfter(session, upstream);
  }

  _rewritePlaylist(session, text, finalUrl, requestedUrl, hostHeader) {
    // Absolute relay URLs, using the address the TV reached us on.
    const base = hostHeader ? `http://${hostHeader}` : '';
    const toRelay = (abs) => base + this.relayUrl(session.sid, abs);
    if (/<MPD[\s>]/i.test(text)) {
      // DASH: point absolute URLs at the relay; if we were redirected, add a
      // BaseURL so relative segment paths still resolve on the right host.
      let out = text.replace(/https?:\/\/[^"<\s]+/gi, (m) => toRelay(m.replace(/&amp;/g, '&')).replace(/&/g, '&amp;'));
      if (finalUrl !== requestedUrl && !/<BaseURL>/i.test(out)) {
        const dir = new URL('.', finalUrl).href;
        out = out.replace(/(<MPD[^>]*>)/i, `$1<BaseURL>${toRelay(dir).replace(/&/g, '&amp;')}</BaseURL>`);
      }
      return out;
    }
    if (!hls.isPlaylistText(text)) return text;

    // Make every URI absolute against where the playlist really came from,
    // then route it through the relay.
    let t = text.split(/\r?\n/).map((line) => {
      const s = line.trim();
      if (s && !s.startsWith('#')) return new URL(s, finalUrl).href;
      return line.replace(/URI="([^"]+)"/gi, (_, uri) => `URI="${new URL(uri, finalUrl).href}"`);
    }).join('\n');

    if (hls.isMaster(t)) {
      const variants = hls.listVariants(t);
      if (variants.length) {
        const best = hls.pickBest(variants, session.caps);
        session.variant = best;
        session.variants = variants;
        this.emit('variant', session.sid, best, variants);
        if (session.lockBest) t = hls.lockToVariant(t, best);
      }
    } else {
      session.segments = hls.segmentUrls(t, finalUrl);
    }
    return hls.rewriteAbsolute(t, toRelay);
  }

  // Fetch the next few segments before the TV asks, so it never waits.
  _prefetchAfter(session, upstream) {
    const segs = session.segments;
    if (!segs || !this.prefetchCount) return;
    const i = segs.indexOf(upstream);
    if (i < 0) return;
    for (const next of segs.slice(i + 1, i + 1 + this.prefetchCount)) {
      if (this.cache.get(next) || this.inflight.has(next)) continue;
      const p = (async () => {
        try {
          const headers = await this._headersFor(session, next);
          const r = await this.fetchImpl(next, { headers });
          if (!r.ok) return null;
          const body = Buffer.from(await r.arrayBuffer());
          const h = {};
          for (const k of PASS_RESPONSE_HEADERS) { const v = r.headers.get(k); if (v) h[k] = v; }
          delete h['content-length'];
          const entry = { headers: h, body };
          this.cache.set(next, entry);
          return entry;
        } catch (_) { return null; } finally { this.inflight.delete(next); }
      })();
      this.inflight.set(next, p);
    }
  }
}

RelayServer.readBody = (req, limit = 64 * 1024) => readBody(req, limit);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { req.destroy(); reject(new Error('too large')); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = { RelayServer, isPrivateAddress, looksLikePlaylist };
