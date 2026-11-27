'use strict';
// Packs the Roku TV app into pc/resources/ so the PC app can install and
// update it on the TV. Run before building the PC app (CI does this).
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const roku = path.join(__dirname, '..', '..', 'roku');
const out = path.join(__dirname, '..', 'resources');
fs.mkdirSync(out, { recursive: true });
const zip = path.join(out, 'beamline-roku.zip');
fs.rmSync(zip, { force: true });
const parts = ['manifest', 'source', 'components', 'images', 'fonts'];
try {
  execFileSync('zip', ['-qr', zip, ...parts], { cwd: roku });
} catch (_) {
  execFileSync('7z', ['a', '-tzip', zip, ...parts], { cwd: roku }); // Windows runners
}
const m = fs.readFileSync(path.join(roku, 'manifest'), 'utf8');
const v = ['major_version', 'minor_version', 'build_version'].map((k) => (new RegExp(`^${k}=(\\d+)`, 'm').exec(m) || [0, 0])[1]).join('.');
fs.writeFileSync(path.join(out, 'roku-version.txt'), v);
console.log(`Packed TV app ${v} into ${zip}`);
