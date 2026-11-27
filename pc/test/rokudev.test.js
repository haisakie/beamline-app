'use strict';
// Installing the TV app on a pretend Roku that checks Digest auth like a real one.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');
const rokudev = require('../src/core/rokudev');
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

function fakeRoku(password) {
  const nonce = crypto.randomBytes(8).toString('hex');
  const got = { zip: null };
  const srv = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Digest ')) {
      res.writeHead(401, { 'www-authenticate': `Digest qop="auth", realm="rokudev", nonce="${nonce}"` });
      return res.end();
    }
    const p = rokudev.parseChallenge(auth.slice(7));
    const ha1 = md5(`rokudev:rokudev:${password}`);
    const ha2 = md5(`${req.method}:${p.uri}`);
    const want = md5(`${ha1}:${nonce}:${p.nc}:${p.cnonce}:${p.qop}:${ha2}`);
    if (p.response !== want) { res.writeHead(401, { 'www-authenticate': `Digest qop="auth", realm="rokudev", nonce="${nonce}"` }); return res.end(); }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const hasSubmit = body.includes('name="mysubmit"') && body.includes('Install');
      const i = body.indexOf('PK\x03\x04');
      got.zip = i >= 0 ? body.subarray(i, i + 8) : null;
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(hasSubmit && got.zip ? '<font color="red">Install Success.</font>' : '<font color="red">Install Failure: Missing file</font>');
    });
  });
  return { srv, got };
}

test('installs the TV app with the right developer password', async () => {
  const { srv, got } = fakeRoku('secret123');
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const zip = Buffer.concat([Buffer.from('PK\x03\x04'), crypto.randomBytes(200)]);
  const r = await rokudev.install('127.0.0.1', 'secret123', zip, { port: srv.address().port });
  assert.strictEqual(r, 'installed');
  assert.ok(got.zip, 'the zip reached the Roku');
  srv.close();
});

test('a wrong password is reported clearly', async () => {
  const { srv } = fakeRoku('secret123');
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  await assert.rejects(rokudev.install('127.0.0.1', 'nope', Buffer.from('PK\x03\x04x'), { port: srv.address().port }), /Wrong Roku developer password/);
  srv.close();
});
