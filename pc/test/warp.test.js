'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const warp = require('../src/core/warp');
const b64url = (b64) => Buffer.from(b64, 'base64').toString('base64url');

test('WireGuard keys are a real matching X25519 pair', () => {
  const k = warp.keyPair();
  assert.strictEqual(Buffer.from(k.publicKey, 'base64').length, 32);
  assert.strictEqual(Buffer.from(k.privateKey, 'base64').length, 32);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', d: b64url(k.privateKey), x: b64url(k.publicKey) }, format: 'jwk' });
  assert.strictEqual(crypto.createPublicKey(priv).export({ format: 'jwk' }).x, b64url(k.publicKey));
});

test('signs up with (pretend) Cloudflare and builds the WireGuard config', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body, auth: req.headers.authorization });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'dev-1', token: 'tok', config: { peers: [{ public_key: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', endpoint: { host: 'engage.cloudflareclient.com:2408' } }], interface: { addresses: { v4: '172.16.0.2', v6: '2606:4700:110::1' } } } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const acc = await warp.register({ api: `http://127.0.0.1:${srv.address().port}/v0a2158` });
  assert.strictEqual(seen[0].method, 'POST');
  assert.ok(JSON.parse(seen[0].body).key, 'sends our public key');
  assert.strictEqual(seen[1].method, 'PATCH'); assert.strictEqual(seen[1].auth, 'Bearer tok');
  const conf = warp.wireproxyConfig(acc, 40123);
  assert.match(conf, /\[Interface\]\nPrivateKey = .+\nAddress = 172\.16\.0\.2\/32, 2606:4700:110::1\/128/);
  assert.match(conf, /Endpoint = engage\.cloudflareclient\.com:2408/);
  assert.match(conf, /\[Socks5\]\nBindAddress = 127\.0\.0\.1:40123/);
  srv.close();
});

test("reads Cloudflare's trace page", () => {
  assert.deepStrictEqual(warp.parseTrace('fl=1\nip=104.28.1.2\nloc=US\ncolo=EWR\nwarp=on\n'), { warp: true, ip: '104.28.1.2', country: 'US', colo: 'EWR' });
  assert.strictEqual(warp.parseTrace('warp=off\n').warp, false);
});
