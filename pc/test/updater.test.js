'use strict';
// Self-update against a pretend GitHub release.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Updater, isNewer, parseSums } = require('../src/core/updater');

test('version comparison', () => {
  assert.ok(isNewer('0.3.0', '0.2.1'));
  assert.ok(isNewer('v1.0.0', '0.9.9'));
  assert.ok(!isNewer('0.2.1', '0.2.1'));
  assert.ok(!isNewer('0.2.0', '0.2.1'));
  assert.strictEqual(parseSums('abc\n' + 'a'.repeat(64) + '  Beamline.exe\n')['Beamline.exe'], 'a'.repeat(64));
});

async function fakeGithub(exeBytes, sumsFor) {
  const srv = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${srv.address().port}`;
    if (req.url === '/latest') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ tag_name: 'v0.3.0', html_url: `${base}/page`, assets: [
        { name: 'Beamline.exe', browser_download_url: `${base}/Beamline.exe` },
        { name: 'SHA256SUMS.txt', browser_download_url: `${base}/sums` },
      ] }));
    }
    if (req.url === '/Beamline.exe') { res.writeHead(200, { 'content-length': exeBytes.length }); return res.end(exeBytes); }
    if (req.url === '/sums') { res.writeHead(200); return res.end(`${sumsFor}  Beamline.exe\n`); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return srv;
}

test('downloads, verifies and swaps in the new Beamline.exe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-'));
  const exe = path.join(dir, 'Beamline.exe');
  fs.writeFileSync(exe, 'old version');
  const newBytes = crypto.randomBytes(300000);
  const srv = await fakeGithub(newBytes, crypto.createHash('sha256').update(newBytes).digest('hex'));
  const u = new Updater({ currentVersion: '0.2.1', platform: 'win32', exePath: exe, api: `http://127.0.0.1:${srv.address().port}/latest` });
  const latest = await u.check();
  assert.strictEqual(latest.version, '0.3.0');
  assert.ok(latest.selfUpdate);
  let last = 0;
  await u.install((p) => { last = p; });
  assert.strictEqual(last, 1);
  assert.ok(fs.readFileSync(exe).equals(newBytes), 'new exe in place');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'Beamline.old.exe'), 'utf8'), 'old version');
  u.cleanup();
  assert.ok(!fs.existsSync(path.join(dir, 'Beamline.old.exe')), 'old copy removed on next start');
  srv.close();
});

test('refuses a download that does not match the checksum', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-'));
  const exe = path.join(dir, 'Beamline.exe');
  fs.writeFileSync(exe, 'old version');
  const srv = await fakeGithub(Buffer.from('tampered'), 'f'.repeat(64));
  const u = new Updater({ currentVersion: '0.2.1', platform: 'win32', exePath: exe, api: `http://127.0.0.1:${srv.address().port}/latest` });
  await u.check();
  await assert.rejects(u.install(), /checksum/);
  assert.strictEqual(fs.readFileSync(exe, 'utf8'), 'old version', 'old exe untouched');
  assert.ok(!fs.existsSync(path.join(dir, 'Beamline.update.exe')));
  srv.close();
});

test('Mac and source copies are pointed at the download page instead', async () => {
  const srv = await fakeGithub(Buffer.from('x'), 'a'.repeat(64));
  const u = new Updater({ currentVersion: '0.2.1', platform: 'darwin', api: `http://127.0.0.1:${srv.address().port}/latest` });
  const latest = await u.check();
  assert.strictEqual(latest.selfUpdate, false);
  assert.match(latest.page, /\/page$/);
  const same = new Updater({ currentVersion: '0.3.0', platform: 'win32', exePath: '/x', api: `http://127.0.0.1:${srv.address().port}/latest` });
  assert.strictEqual(await same.check(), null, 'no update when already current');
  srv.close();
});
