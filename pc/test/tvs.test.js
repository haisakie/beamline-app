'use strict';
// DLNA smart TVs (with a pretend TV) and the lossless repackaging for them.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const dlna = require('../src/core/dlna');
const { RelayServer } = require('../src/core/relay');
const FIX = process.env.FIXTURES || '/tmp/hlstest2';
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { maxBuffer: 1e8 }, (e, so) => (e ? rej(e) : res(so))));

const DESCRIPTION = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>[TV] Samsung Q60 Series (55)</friendlyName><manufacturer>Samsung Electronics</manufacturer>
<modelName>QN55Q60</modelName><UDN>uuid:1234-abcd</UDN>
<serviceList>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/RenderingControl1</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/AVTransport1</controlURL></service>
</serviceList></device></root>`;

test('DLNA: reads a Samsung-style description and finds AVTransport', () => {
  const d = dlna.parseDescription(DESCRIPTION, 'http://192.168.1.44:9197/dmr');
  assert.strictEqual(d.name, '[TV] Samsung Q60 Series (55)');
  assert.strictEqual(d.control, 'http://192.168.1.44:9197/upnp/control/AVTransport1');
  assert.strictEqual(dlna.hms(3725), '01:02:05');
  assert.strictEqual(dlna.seconds('01:02:05'), 3725);
});

test('DLNA: play, pause, seek and status against a pretend TV', async () => {
  const calls = [];
  const tv = http.createServer((req, res) => {
    if (req.url === '/dmr') { res.writeHead(200, { 'content-type': 'text/xml' }); return res.end(DESCRIPTION); }
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const action = /#(\w+)"/.exec(req.headers.soapaction)[1];
      calls.push({ action, body });
      let out = '';
      if (action === 'GetTransportInfo') out = '<CurrentTransportState>PLAYING</CurrentTransportState>';
      if (action === 'GetPositionInfo') out = '<TrackDuration>01:30:00</TrackDuration><RelTime>00:10:05</RelTime>';
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.end(`<s:Envelope><s:Body><u:${action}Response>${out}</u:${action}Response></s:Body></s:Envelope>`);
    });
  });
  await new Promise((r) => tv.listen(0, '127.0.0.1', r));
  const dev = await dlna.describe(`http://127.0.0.1:${tv.address().port}/dmr`);
  assert.strictEqual(dev.type, 'dlna');
  await dlna.play(dev, { url: 'http://192.168.1.5:5000/r/abc/https/cdn.example/movie.mp4?a=1&b=2', title: 'Tom & Jerry', fmt: 'mp4' });
  const set = calls.find((c) => c.action === 'SetAVTransportURI');
  assert.match(set.body, /<CurrentURI>http:\/\/192\.168\.1\.5:5000\/r\/abc\/https\/cdn\.example\/movie\.mp4\?a=1&amp;b=2<\/CurrentURI>/);
  assert.match(set.body, /Tom &amp;amp; Jerry/, 'title is escaped inside the escaped metadata');
  assert.deepStrictEqual(calls.map((c) => c.action).slice(-2), ['SetAVTransportURI', 'Play']);
  await dlna.command(dev, 'seek', { pos: 3600 });
  assert.match(calls.at(-1).body, /<Target>01:00:00<\/Target>/);
  const st = await dlna.status(dev);
  assert.deepStrictEqual(st, { state: 'playing', position: 605, duration: 5400 });
  tv.close();
});

test('Repackaging for DLNA TVs keeps the video bit-for-bit (no re-encoding)', async () => {
  const origin = http.createServer((req, res) => {
    const f = path.join(FIX, path.basename(new URL(req.url, 'http://x').pathname));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': f.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
    res.end(fs.readFileSync(f));
  });
  await new Promise((r) => origin.listen(0, '127.0.0.1', r));
  const relay = new RelayServer({ host: '127.0.0.1' });
  await relay.listen();
  const s = relay.addSession({ url: `http://127.0.0.1:${origin.address().port}/hi.m3u8`, headers: {} });
  const out = path.join(require('os').tmpdir(), `remux-${process.pid}.ts`);
  const r = await fetch(relay.remuxUrl(s.sid, '127.0.0.1'));
  assert.strictEqual(r.headers.get('content-type'), 'video/mp2t');
  fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  const hash = (input) => run('ffmpeg', ['-v', 'error', '-i', input, '-map', '0:v:0', '-c', 'copy', '-f', 'streamhash', '-hash', 'md5', '-']);
  const [a, b] = await Promise.all([hash(path.join(FIX, 'hi.m3u8')), hash(out)]);
  assert.strictEqual(b, a, 'video packets identical to the source');
  fs.unlinkSync(out); origin.close(); await relay.close();
});
