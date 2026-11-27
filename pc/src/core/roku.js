'use strict';
// Finding Rokus on the home network (SSDP) and controlling them through
// Roku's External Control Protocol (ECP, port 8060).

const os = require('os');


const ssdp = require('./ssdp');
const parseSsdpResponse = ssdp.parseResponse;

async function discover(opts) {
  const answers = await ssdp.search('roku:ecp', opts);
  const found = new Map();
  for (const h of answers) {
    if (!/roku:ecp/i.test(h.st || '')) continue;
    try { const loc = new URL(h.location); found.set(loc.hostname, { ip: loc.hostname, port: Number(loc.port) || 8060 }); } catch (_) { /* */ }
  }
  return [...found.values()];
}

function xmlTag(xml, tag) {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i').exec(xml);
  return m ? m[1].trim() : '';
}

function ecpUrl(ip, path) { return `http://${ip}:8060${path}`; }

async function ecp(ip, path, { method = 'POST', timeoutMs = 4000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(ecpUrl(ip, path), { method, signal: ctl.signal, body: method === 'POST' ? '' : undefined });
    const text = await r.text();
    if (!r.ok) throw new Error(`Roku said ${r.status} for ${path}${r.status === 403 ? ' (turn on "Control by mobile apps" in the Roku settings)' : ''}`);
    return text;
  } finally { clearTimeout(t); }
}

async function deviceInfo(ip) {
  const xml = await ecp(ip, '/query/device-info', { method: 'GET' });
  const name = xmlTag(xml, 'user-device-name') || xmlTag(xml, 'friendly-device-name') || xmlTag(xml, 'model-name') || ip;
  const model = xmlTag(xml, 'model-name');
  const uiRes = xmlTag(xml, 'ui-resolution');
  const is4k = /4k|2160|uhd/i.test(`${model} ${uiRes} ${xmlTag(xml, 'video-mode')}`);
  return {
    ip,
    name,
    model,
    isTv: xmlTag(xml, 'is-tv') === 'true',
    powerMode: xmlTag(xml, 'power-mode'),
    devMode: xmlTag(xml, 'developer-enabled') === 'true',
    // A first guess; the channel reports exact decoder support once it runs.
    caps: { maxHeight: is4k ? 2160 : 1080, hevc: is4k, vp9: is4k, av1: false, hdr: is4k },
  };
}

async function activeAppId(ip) {
  const xml = await ecp(ip, '/query/active-app', { method: 'GET' });
  const m = /<app[^>]*id="([^"]+)"/i.exec(xml);
  return m ? m[1] : '';
}

function query(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}

// Beamline in the Roku Streaming Store; "dev" is the developer-mode install.
const STORE_CHANNEL_ID = '897326';
const INSTALL_LINK = 'https://my.roku.com/account/add/C2GH9QV';

async function installedApps(ip) {
  const xml = await ecp(ip, '/query/apps', { method: 'GET' });
  return [...xml.matchAll(/<app[^>]*id="([^"]+)"/gi)].map((m) => m[1]);
}

async function beamlineChannel(ip) {
  let apps = [];
  try { apps = await installedApps(ip); } catch (_) { return STORE_CHANNEL_ID; }
  if (apps.includes(STORE_CHANNEL_ID)) return STORE_CHANNEL_ID;
  if (apps.includes('dev')) return 'dev';
  throw new Error(`Beamline isn't installed on this Roku yet. Add it from ${INSTALL_LINK}, then try again.`);
}

// Play something: if our channel is already open, hand it over without a
// relaunch (faster); otherwise launch the channel with the video.
async function play(ip, params, { channelId } = {}) {
  channelId = channelId || await beamlineChannel(ip);
  let active = '';
  try { active = await activeAppId(ip); } catch (_) { /* ignore */ }
  if (active === channelId) {
    await ecp(ip, `/input?${query({ cmd: 'load', ...params })}`);
    return 'input';
  }
  await ecp(ip, `/launch/${channelId}?${query(params)}`);
  return 'launch';
}

// Open Beamline's "browse from the TV" screen, pointed at this PC.
async function openBrowse(ip, pcUrl) {
  const channelId = await beamlineChannel(ip);
  let active = '';
  try { active = await activeAppId(ip); } catch (_) { /* ignore */ }
  if (active === channelId) return ecp(ip, `/input?${query({ cmd: 'browse', pc: pcUrl })}`);
  return ecp(ip, `/launch/${channelId}?${query({ mode: 'browse', pc: pcUrl })}`);
}

async function command(ip, cmd, extra = {}) {
  return ecp(ip, `/input?${query({ cmd, ...extra })}`);
}

async function keypress(ip, key) { return ecp(ip, `/keypress/${encodeURIComponent(key)}`); }

// Type text into the Roku's on-screen keyboard, one character at a time.
async function typeText(ip, text) {
  for (const ch of text) await keypress(ip, `Lit_${ch}`);
}

// Pick this computer's address on the same network as the Roku.
function localAddressFor(targetIp) {
  const nets = os.networkInterfaces();
  const target = targetIp.split('.').map(Number);
  let fallback = null;
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      fallback = fallback || n.address;
      const a = n.address.split('.').map(Number);
      const m = (n.netmask || '255.255.255.0').split('.').map(Number);
      if (a.every((x, i) => (x & m[i]) === (target[i] & m[i]))) return n.address;
    }
  }
  return fallback || '127.0.0.1';
}

module.exports = { openBrowse, STORE_CHANNEL_ID, INSTALL_LINK, installedApps, beamlineChannel, discover, deviceInfo, activeAppId, play, command, keypress, typeText, localAddressFor, parseSsdpResponse, query };
