'use strict';
// End-to-end protocol check with a pretend Roku on 127.0.0.1:8060: the app
// launches the channel over ECP, the "TV" plays the stream through the relay
// (ffprobe stands in for Roku's player) and posts status back.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { RelayServer } = require('../src/core/relay');
const roku = require('../src/core/roku');
const FIX = process.env.FIXTURES || '/tmp/hlstest2';

test('send to a pretend Roku, play through the relay, get status back', async () => {
  const origin = http.createServer((req, res) => {
    if (!/auth=1/.test(req.headers.cookie || '')) { res.writeHead(403); return res.end(); }
    const f = path.join(FIX, path.basename(new URL(req.url, 'http://x').pathname));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));

  const relay = new RelayServer({ host: '127.0.0.1' });
  await relay.listen();

  let launched = null;
  const fakeRoku = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/query/active-app') { res.writeHead(200); return res.end('<active-app><app>Roku</app></active-app>'); }
    if (u.pathname === '/query/apps') { res.writeHead(200); return res.end('<apps><app id="12" type="appl">Netflix</app><app id="897326" type="appl">Beamline</app></apps>'); }
    if (u.pathname === '/launch/897326') {
      launched = Object.fromEntries(u.searchParams);
      res.writeHead(200); res.end();
      // The "TV": play the stream, then report.
      execFile('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'csv=p=0', launched.url], async (err, out) => {
        await fetch(launched.cb, { method: 'POST', body: JSON.stringify({ sid: launched.sid, state: err ? 'error' : 'playing', position: 0, probe: out, caps: { maxHeight: 2160, hevc: true } }) });
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => fakeRoku.listen(8060, '127.0.0.1', r));

  const s = relay.addSession({ url: '', headers: async () => ({ cookie: 'auth=1' }), caps: {} });
  const status = new Promise((r) => relay.once('status', (sid, data) => r(data)));
  const how = await roku.play('127.0.0.1', {
    url: relay.relayUrl(s.sid, `http://127.0.0.1:${origin.address().port}/hi.m3u8`, '127.0.0.1'),
    fmt: 'hls', title: 'Test video', sid: s.sid, cb: relay.statusUrl(s.sid, '127.0.0.1'),
  });
  assert.strictEqual(how, 'launch');
  assert.strictEqual(launched.title, 'Test video');
  const data = await status;
  assert.strictEqual(data.state, 'playing');
  assert.match(data.probe, /h264,1280,720/);
  assert.strictEqual(data.caps.maxHeight, 2160);

  fakeRoku.close(); origin.close(); await relay.close();
});
