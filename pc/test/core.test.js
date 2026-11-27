'use strict';
// Run: FIXTURES=/path/to/hls node --test test/
// Fixtures: hi.m3u8 + hi_*.ts (720p), lo.m3u8 + lo_*.ts (360p), movie.mp4

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { RelayServer } = require('../src/core/relay');
const hls = require('../src/core/hls');
const { VideoFinder, classify } = require('../src/core/finder');
const roku = require('../src/core/roku');

const FIX = process.env.FIXTURES || '/tmp/hlstest2';
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

let upstream, upPort, relay;

function master(port) {
  return [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=20000000,RESOLUTION=3840x2160,CODECS="hvc1.2.4.L153.B0,mp4a.40.2",FRAME-RATE=60',
    'uhd.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",FRAME-RATE=30',
    'hi.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",FRAME-RATE=30',
    `http://127.0.0.1:${port}/media/lo.m3u8`,
    '',
  ].join('\n');
}

test.before(async () => {
  upstream = http.createServer((req, res) => {
    if (!/auth=1/.test(req.headers.cookie || '')) { res.writeHead(403); return res.end('no cookie'); }
    if (req.headers.referer !== 'https://site.example/watch') { res.writeHead(403); return res.end('bad referer'); }
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/redirect/master.m3u8') { res.writeHead(302, { location: '/media/master.m3u8' }); return res.end(); }
    if (u.pathname === '/media/master.m3u8') {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); return res.end(master(upPort));
    }
    const file = path.join(FIX, path.basename(u.pathname));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const data = fs.readFileSync(file);
    const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : file.endsWith('.mp4') ? 'video/mp4' : 'video/mp2t';
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]); const end = range[2] ? Number(range[2]) : data.length - 1;
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1, 'accept-ranges': 'bytes' });
      return res.end(data.subarray(start, end + 1));
    }
    res.writeHead(200, { 'content-type': type, 'content-length': data.length });
    res.end(data);
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upPort = upstream.address().port;
  relay = new RelayServer({ host: '127.0.0.1' });
  await relay.listen();
});

test.after(async () => { await relay.close(); upstream.close(); });

const headers = { Cookie: 'auth=1', Referer: 'https://site.example/watch', 'User-Agent': 'test' };

test('upstream rejects requests without the login cookie (sanity)', async () => {
  const r = await fetch(`http://127.0.0.1:${upPort}/media/hi_000.ts`);
  assert.strictEqual(r.status, 403);
});

test('relay locks the master playlist to the best variant the TV can decode', async () => {
  const s = relay.addSession({ url: '', headers, caps: { maxHeight: 1080, hevc: false } });
  const url = relay.relayUrl(s.sid, `http://127.0.0.1:${upPort}/redirect/master.m3u8`, '127.0.0.1');
  const text = await (await fetch(url)).text();
  const variants = hls.listVariants(text);
  assert.strictEqual(variants.length, 1, text);
  assert.strictEqual(variants[0].height, 720);
  assert.match(variants[0].uri, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/r/${s.sid}/http/127\\.0\\.0\\.1:${upPort}/media/hi\\.m3u8$`));

  const s4k = relay.addSession({ url: '', headers, caps: { maxHeight: 2160, hevc: true } });
  const t4k = await (await fetch(relay.relayUrl(s4k.sid, `http://127.0.0.1:${upPort}/media/master.m3u8`, '127.0.0.1'))).text();
  assert.strictEqual(hls.listVariants(t4k)[0].height, 2160, '4K HEVC TV gets the 4K variant');
});

test('segments pass through byte for byte, including prefetched ones', async () => {
  const s = relay.addSession({ url: '', headers, caps: {} });
  const media = await (await fetch(relay.relayUrl(s.sid, `http://127.0.0.1:${upPort}/media/hi.m3u8`, '127.0.0.1'))).text();
  const segs = media.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.strictEqual(segs.length, 4);
  for (const [i, seg] of segs.entries()) {
    const viaRelay = Buffer.from(await (await fetch(seg)).arrayBuffer());
    const original = fs.readFileSync(path.join(FIX, `hi_00${i}.ts`));
    assert.strictEqual(md5(viaRelay), md5(original), `segment ${i} identical`);
    await new Promise((r) => setTimeout(r, 50));
  }
});

test('range requests work through the relay (jumping ahead in an MP4)', async () => {
  const s = relay.addSession({ url: '', headers });
  const url = relay.relayUrl(s.sid, `http://127.0.0.1:${upPort}/media/movie.mp4`, '127.0.0.1');
  const r = await fetch(url, { headers: { range: 'bytes=1000-1999' } });
  assert.strictEqual(r.status, 206);
  const body = Buffer.from(await r.arrayBuffer());
  assert.strictEqual(md5(body), md5(fs.readFileSync(path.join(FIX, 'movie.mp4')).subarray(1000, 2000)));
});

test('ffprobe can read the whole stream through the relay at full resolution', async () => {
  const s = relay.addSession({ url: '', headers, caps: { maxHeight: 1080 } });
  const url = relay.relayUrl(s.sid, `http://127.0.0.1:${upPort}/media/master.m3u8`, '127.0.0.1');
  const out = await new Promise((resolve, reject) => {
    require('child_process').execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'csv=p=0', url], (e, so) => (e ? reject(e) : resolve(so)));
  });
  assert.strictEqual(out.trim().split('\n')[0], 'h264,1280,720');
});

test('status reports from the TV reach the app', async () => {
  const s = relay.addSession({ url: '', headers });
  const got = new Promise((r) => relay.once('status', (sid, data) => r({ sid, data })));
  await fetch(relay.statusUrl(s.sid, '127.0.0.1'), { method: 'POST', body: JSON.stringify({ state: 'playing', position: 12 }) });
  const { sid, data } = await got;
  assert.strictEqual(sid, s.sid);
  assert.strictEqual(data.position, 12);
});

test('video finder picks the master playlist over ads and segments', () => {
  const f = new VideoFinder();
  const tab = 1;
  const add = (url, ct, size) => { f.onRequest(tab, url, { Cookie: 'a=1' }); return f.onResponse(tab, url, 200, { 'content-type': ct, 'content-length': String(size || 0) }); };
  add('https://cdn.example/ad/preroll.mp4', 'video/mp4', 900000);
  add('https://pubads.g.doubleclick.net/x.mp4', 'video/mp4', 4e7);
  add('https://cdn.example/show/seg_001.ts', 'video/mp2t', 2e6);
  add('https://cdn.example/show/720/index.m3u8', 'application/vnd.apple.mpegurl');
  add('https://cdn.example/show/master.m3u8', 'application/x-mpegURL');
  f.markMaster(tab, 'https://cdn.example/show/master.m3u8', true);
  f.markMaster(tab, 'https://cdn.example/show/720/index.m3u8', false);
  const best = f.best(tab);
  assert.strictEqual(best.url, 'https://cdn.example/show/master.m3u8');
  assert.strictEqual(best.requestHeaders.cookie, 'a=1');
  assert.strictEqual(classify('https://x/y.mpd', ''), 'dash');
});

test('HLS helpers describe variants and parse attributes', () => {
  const v = hls.listVariants(master(1));
  assert.strictEqual(v.length, 3);
  assert.strictEqual(hls.describeVariant(v[0]), '2160p · 60 fps · HEVC');
  assert.strictEqual(hls.pickBest(v, { maxHeight: 1080 }).height, 720);
});

test('ECP query strings and SSDP parsing', () => {
  assert.strictEqual(roku.query({ cmd: 'load', url: 'http://a/b?c=1&d=2', title: '' }), 'cmd=load&url=http%3A%2F%2Fa%2Fb%3Fc%3D1%26d%3D2');
  const h = roku.parseSsdpResponse('HTTP/1.1 200 OK\r\nST: roku:ecp\r\nLOCATION: http://192.168.1.20:8060/\r\n\r\n');
  assert.strictEqual(h.location, 'http://192.168.1.20:8060/');
});

void execFileSync;

test('disguised playlists (.txt) are recognised and still locked to the best quality', async () => {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/live.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(master(upPort)); }
    if (u.pathname === '/chunk.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(fs.readFileSync(path.join(FIX, 'hi_000.ts'))); }
    if (u.pathname === '/media.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nchunk.png\n#EXT-X-ENDLIST\n'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const s = relay.addSession({ url: '', headers: {}, caps: { maxHeight: 1080 } });
  const text = await (await fetch(relay.relayUrl(s.sid, `http://127.0.0.1:${port}/live.txt`, '127.0.0.1'))).text();
  assert.strictEqual(hls.listVariants(text).length, 1, 'locked to one variant');
  const media = await fetch(relay.relayUrl(s.sid, `http://127.0.0.1:${port}/media.txt`, '127.0.0.1'));
  assert.match(media.headers.get('content-type'), /mpegurl/);
  const seg = (await media.text()).split('\n').find((l) => l.startsWith('http'));
  const piece = await fetch(seg);
  assert.strictEqual(piece.headers.get('content-type'), 'video/mp2t', 'disguised piece labelled as video for the TV');
  assert.strictEqual(md5(Buffer.from(await piece.arrayBuffer())), md5(fs.readFileSync(path.join(FIX, 'hi_000.ts'))), 'bytes unchanged');
  srv.close();
});

test('finder accepts streams recognised by their contents', () => {
  const f = new VideoFinder();
  f.onRequest(7, 'https://cdn.example/x/live.txt', { Referer: 'https://site.example/' });
  const c = f.onSniffed(7, 'https://cdn.example/x/live.txt', 'hls', true);
  assert.strictEqual(c.requestHeaders.referer, 'https://site.example/');
  assert.strictEqual(f.best(7).url, 'https://cdn.example/x/live.txt');
  assert.strictEqual(f.onSniffed(7, 'https://pubads.g.doubleclick.net/x.txt', 'hls', true), null, 'ads ignored');
});

test('relay keeps its fixed port, and falls back to any free port if it is taken', async () => {
  const { RelayServer } = require('../src/core/relay');
  const a = new RelayServer({ host: '127.0.0.1', port: 48651 });
  assert.strictEqual(await a.listen(), 48651);
  const b = new RelayServer({ host: '127.0.0.1', port: 48651 });
  const p = await b.listen();
  assert.ok(p > 0 && p !== 48651);
  await a.close(); await b.close();
});

test('a TV can find Beamline by asking an address directly (/hello)', async () => {
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'electron' ? { ipcMain: { handle() {}, on() {} } } : orig.call(this, req, ...rest); };
  const { setup } = require('../src/main/tvbrowse');
  Module._load = orig;
  const { RelayServer } = require('../src/core/relay');
  const r = new RelayServer({ host: '127.0.0.1' });
  await r.listen();
  const store = {};
  setup({ relay: r, store, saveStore() {}, getActiveWc: () => null, getActiveVideo: () => null, sendVideo() {}, notify() {}, onTvApp() {} });
  const j = await (await fetch(`http://127.0.0.1:${r.port}/hello`)).json();
  assert.strictEqual(j.app, 'beamline');
  assert.strictEqual(j.pc, `http://127.0.0.1:${r.port}/b/${store.browseToken}`);
  await r.close();
});
