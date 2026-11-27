'use strict';
// Updates from this project's own GitHub releases, like Pulse:
// - checks the latest release
// - Windows (single Beamline.exe): downloads the new exe next to the
//   running one, checks its SHA-256 against the release's SHA256SUMS.txt,
//   swaps the files and restarts
// - Mac / running from source: opens the release page to download

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO = 'haisakie/beamline-app';

function parseVersion(v) {
  return String(v || '').replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
}

function isNewer(latest, current) {
  const a = parseVersion(latest); const b = parseVersion(current);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; }
  return false;
}

function parseSums(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m) out[m[2].trim()] = m[1].toLowerCase();
  }
  return out;
}

class Updater {
  // opts: { currentVersion, platform, exePath (the portable Beamline.exe, if any), api, fetch }
  constructor(opts) {
    this.current = opts.currentVersion;
    this.platform = opts.platform;
    this.exePath = opts.exePath || null;
    this.api = opts.api || `https://api.github.com/repos/${REPO}/releases/latest`;
    this.fetch = opts.fetch || globalThis.fetch;
    this.latest = null;
  }

  // Can this copy replace itself? Only the single-file Windows exe.
  get canSelfUpdate() { return this.platform === 'win32' && !!this.exePath; }

  async check() {
    const r = await this.fetch(this.api, { headers: { 'user-agent': 'Beamline-updater', accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(`Update check failed (${r.status})`);
    const rel = await r.json();
    const version = String(rel.tag_name || '').replace(/^v/i, '');
    if (!version || !isNewer(version, this.current)) { this.latest = null; return null; }
    const asset = (name) => (rel.assets || []).find((a) => a.name === name);
    this.latest = {
      version,
      page: rel.html_url,
      exe: asset('Beamline.exe') && asset('Beamline.exe').browser_download_url,
      sums: asset('SHA256SUMS.txt') && asset('SHA256SUMS.txt').browser_download_url,
      selfUpdate: this.canSelfUpdate && !!asset('Beamline.exe') && !!asset('SHA256SUMS.txt'),
    };
    return this.latest;
  }

  // Downloads, verifies and swaps in the new exe. Returns the path to launch.
  async install(onProgress) {
    const u = this.latest;
    if (!u || !u.selfUpdate) throw new Error('No update to install here.');
    const sums = parseSums(await (await this.fetch(u.sums, { headers: { 'user-agent': 'Beamline-updater' } })).text());
    const expected = sums['Beamline.exe'];
    if (!expected) throw new Error('The release has no checksum for Beamline.exe, so it was not installed.');

    const dir = path.dirname(this.exePath);
    const newPath = path.join(dir, 'Beamline.update.exe');
    const r = await this.fetch(u.exe, { headers: { 'user-agent': 'Beamline-updater' } });
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
    const total = Number(r.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    const file = fs.createWriteStream(newPath);
    let got = 0;
    for await (const chunk of r.body) {
      hash.update(chunk); got += chunk.length;
      if (!file.write(chunk)) await new Promise((res) => file.once('drain', res));
      if (onProgress && total) onProgress(got / total);
    }
    await new Promise((res, rej) => file.end((e) => (e ? rej(e) : res())));
    if (hash.digest('hex') !== expected) {
      fs.rmSync(newPath, { force: true });
      throw new Error("The download didn't match the release's checksum, so it was not installed.");
    }
    // Windows lets a running exe be renamed (not overwritten): move it aside,
    // put the new one in its place. The old copy is removed on next start.
    const oldPath = path.join(dir, 'Beamline.old.exe');
    fs.rmSync(oldPath, { force: true });
    fs.renameSync(this.exePath, oldPath);
    try { fs.renameSync(newPath, this.exePath); } catch (e) { fs.renameSync(oldPath, this.exePath); throw e; }
    return this.exePath;
  }

  // Remove the copy left behind by the last update.
  cleanup() {
    if (!this.exePath) return;
    try { fs.rmSync(path.join(path.dirname(this.exePath), 'Beamline.old.exe'), { force: true }); } catch (_) { /* still locked */ }
    try { fs.rmSync(path.join(path.dirname(this.exePath), 'Beamline.update.exe'), { force: true }); } catch (_) { /* */ }
  }
}

module.exports = { Updater, isNewer, parseSums, parseVersion };
