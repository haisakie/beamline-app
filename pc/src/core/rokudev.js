'use strict';
// Installs the Beamline TV app on a Roku in developer mode, the same way
// the Roku's own "Development Application Installer" page does (HTTP POST
// to /plugin_install, protected by HTTP Digest auth as user "rokudev").

const crypto = require('crypto');

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

function parseChallenge(header) {
  const out = {};
  const re = /(\w+)=(?:"([^"]*)"|([^,\s]*))/g;
  let m;
  while ((m = re.exec(header || ''))) out[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  return out;
}

function digestHeader({ user, password, method, uri, challenge, nc = 1 }) {
  const cnonce = crypto.randomBytes(8).toString('hex');
  const ncs = String(nc).padStart(8, '0');
  const ha1 = md5(`${user}:${challenge.realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const qop = (challenge.qop || '').split(',').map((s) => s.trim()).includes('auth') ? 'auth' : '';
  const response = qop ? md5(`${ha1}:${challenge.nonce}:${ncs}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${challenge.nonce}:${ha2}`);
  let h = `Digest username="${user}", realm="${challenge.realm}", nonce="${challenge.nonce}", uri="${uri}", response="${response}"`;
  if (challenge.opaque) h += `, opaque="${challenge.opaque}"`;
  if (qop) h += `, qop=${qop}, nc=${ncs}, cnonce="${cnonce}"`;
  return h;
}

// zip: Buffer of the TV app. Resolves when the Roku has installed it.
async function install(ip, password, zip, { port = 80, fetchImpl = globalThis.fetch } = {}) {
  const uri = '/plugin_install';
  const url = `http://${ip}:${port}${uri}`;
  const first = await fetchImpl(url, { method: 'GET' });
  if (first.status !== 401) {
    if (first.ok) throw new Error('The Roku did not ask for its developer password. Is developer mode on?');
    throw new Error(`The Roku's installer page answered ${first.status}. Is developer mode on?`);
  }
  const challenge = parseChallenge(first.headers.get('www-authenticate'));
  const form = new FormData();
  form.append('mysubmit', 'Install');
  form.append('archive', new Blob([zip], { type: 'application/zip' }), 'beamline-roku.zip');
  const r = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: digestHeader({ user: 'rokudev', password, method: 'POST', uri, challenge }) },
    body: form,
  });
  const text = await r.text();
  if (r.status === 401) throw new Error('Wrong Roku developer password.');
  if (!r.ok) throw new Error(`The Roku couldn't install the update (${r.status}).`);
  if (/Install Failure|Failed/i.test(text) && !/Install Success|Identical to previous version/i.test(text)) {
    const m = /Install Failure:([^<"]+)/i.exec(text);
    throw new Error(`The Roku couldn't install the update${m ? `: ${m[1].trim()}` : '.'}`);
  }
  return /Identical to previous version/i.test(text) ? 'same' : 'installed';
}

module.exports = { install, parseChallenge, digestHeader };
