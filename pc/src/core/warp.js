'use strict';
// Cloudflare WARP for Beamline's browser. WARP is a free WireGuard service.
// Beamline registers like the open-source wgcf tool does (WARP has no
// official way for other apps to sign up), then runs WireGuard inside the
// app through wireproxy, which offers it as a local SOCKS proxy that only
// the browser uses.

const crypto = require('crypto');

const API = 'https://api.cloudflareclient.com/v0a2158';
const HEADERS = { 'user-agent': 'okhttp/3.12.1', 'cf-client-version': 'a-6.10-2158', 'content-type': 'application/json; charset=UTF-8' };

// A WireGuard key pair (X25519), as base64 like WireGuard writes them.
function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  return { publicKey: pub.toString('base64'), privateKey: priv.toString('base64') };
}

async function register({ fetchImpl = globalThis.fetch, api = API } = {}) {
  const keys = keyPair();
  const r = await fetchImpl(`${api}/reg`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ key: keys.publicKey, install_id: '', fcm_token: '', tos: new Date().toISOString(), model: 'PC', serial_number: '', locale: 'en_US' }),
  });
  if (!r.ok) throw new Error(`Cloudflare WARP sign-up failed (${r.status}). Try again in a minute.`);
  const reg = await r.json();
  const result = reg.result || reg; // the API has answered both ways over time
  // Turn WARP on for this device.
  try {
    await fetchImpl(`${api}/reg/${result.id}`, {
      method: 'PATCH',
      headers: { ...HEADERS, authorization: `Bearer ${result.token}` },
      body: JSON.stringify({ warp_enabled: true }),
    });
  } catch (_) { /* on by default */ }
  return fromRegistration(result, keys.privateKey);
}

function fromRegistration(result, privateKey) {
  const cfg = result.config || {};
  const peer = (cfg.peers || [])[0] || {};
  const addrs = (cfg.interface && cfg.interface.addresses) || {};
  if (!peer.public_key) throw new Error('Cloudflare WARP sent an unexpected answer.');
  return {
    id: result.id,
    token: result.token,
    privateKey,
    peerPublicKey: peer.public_key,
    endpoint: (peer.endpoint && peer.endpoint.host) || 'engage.cloudflareclient.com:2408',
    addressV4: addrs.v4 || '172.16.0.2',
    addressV6: addrs.v6 || '',
  };
}

// wireproxy's config: WireGuard to Cloudflare, offered as SOCKS on localhost.
function wireproxyConfig(account, socksPort) {
  const address = [`${account.addressV4}/32`, account.addressV6 ? `${account.addressV6}/128` : ''].filter(Boolean).join(', ');
  return [
    '[Interface]',
    `PrivateKey = ${account.privateKey}`,
    `Address = ${address}`,
    'DNS = 1.1.1.1, 1.0.0.1',
    'MTU = 1280',
    '',
    '[Peer]',
    `PublicKey = ${account.peerPublicKey}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    `Endpoint = ${account.endpoint}`,
    'PersistentKeepalive = 25',
    '',
    '[Socks5]',
    `BindAddress = 127.0.0.1:${socksPort}`,
    '',
  ].join('\n');
}

// Cloudflare's trace page says whether traffic arrived through WARP.
function parseTrace(text) {
  const out = {};
  for (const line of String(text).split('\n')) { const i = line.indexOf('='); if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim(); }
  return { warp: out.warp === 'on' || out.warp === 'plus', ip: out.ip || '', country: out.loc || '', colo: out.colo || '' };
}

module.exports = { keyPair, register, fromRegistration, wireproxyConfig, parseTrace, API };
