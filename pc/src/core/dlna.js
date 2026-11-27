'use strict';
// DLNA (UPnP AV) smart TVs: most Samsung, LG, Sony, Vizio, Panasonic and
// Hisense TVs. We find "MediaRenderer" devices, then tell their AVTransport
// service which URL to play and control playback.

const ssdp = require('./ssdp');

const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AVT = 'urn:schemas-upnp-org:service:AVTransport:1';

function tag(xml, name) {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml);
  return m ? decode(m[1].trim()) : '';
}

function decode(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function timedFetch(url, opts = {}, ms = 4000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
}

// Read a device description and find its AVTransport control address.
function parseDescription(xml, location) {
  const base = tag(xml, 'URLBase') || location;
  let control = '';
  const services = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
  for (const s of services) {
    if (/AVTransport/i.test(tag(s, 'serviceType'))) { control = tag(s, 'controlURL'); break; }
  }
  if (!control) return null;
  return {
    name: tag(xml, 'friendlyName') || 'Smart TV',
    manufacturer: tag(xml, 'manufacturer'),
    model: tag(xml, 'modelName'),
    udn: tag(xml, 'UDN'),
    control: new URL(control, base).href,
  };
}

async function describe(location) {
  const r = await timedFetch(location);
  const info = parseDescription(await r.text(), location);
  if (!info) return null;
  const host = new URL(location).hostname;
  return {
    type: 'dlna',
    id: `dlna:${info.udn || host}`,
    address: host,
    name: info.name,
    model: [info.manufacturer, info.model].filter(Boolean).join(' '),
    control: info.control,
    // DLNA TVs vary a lot: assume HD H.264, the format they all play.
    caps: { maxHeight: 1080, hevc: false, vp9: false, av1: false, hdr: false },
  };
}

async function discover(opts) {
  const answers = await ssdp.search(RENDERER, opts);
  const out = new Map();
  await Promise.all(answers.map(async (h) => {
    try {
      const d = await describe(h.location);
      if (d) out.set(d.id, d);
    } catch (_) { /* unreachable or not a TV */ }
  }));
  return [...out.values()];
}

async function soap(dev, action, args = {}) {
  const body = Object.entries({ InstanceID: 0, ...args }).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('');
  const xml = '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${AVT}">${body}</u:${action}></s:Body></s:Envelope>`;
  const r = await timedFetch(dev.control, {
    method: 'POST',
    headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${AVT}#${action}"` },
    body: xml,
  }, 8000);
  const text = await r.text();
  if (!r.ok) {
    const code = tag(text, 'errorCode'); const desc = tag(text, 'errorDescription');
    throw new Error(`The TV refused ${action}${code ? ` (error ${code}${desc ? `: ${desc}` : ''})` : ''}`);
  }
  return text;
}

const MIME = { mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', ts: 'video/mp2t' };

function didl({ url, title, mime }) {
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1">' +
    `<dc:title>${esc(title || 'Beamline')}</dc:title>` +
    '<upnp:class>object.item.videoItem</upnp:class>' +
    `<res protocolInfo="http-get:*:${mime}:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000">${esc(url)}</res>` +
    '</item></DIDL-Lite>';
}

async function play(dev, { url, title, fmt }) {
  const mime = MIME[fmt] || 'video/mp4';
  try { await soap(dev, 'Stop'); } catch (_) { /* nothing playing */ }
  await soap(dev, 'SetAVTransportURI', { CurrentURI: url, CurrentURIMetaData: didl({ url, title, mime }) });
  await soap(dev, 'Play', { Speed: 1 });
}

function hms(sec) {
  sec = Math.max(0, Math.floor(sec));
  return [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60].map((n) => String(n).padStart(2, '0')).join(':');
}
function seconds(t) {
  if (!t || /NOT_IMPLEMENTED/i.test(t)) return 0;
  return t.split(':').reduce((a, b) => a * 60 + Number(b || 0), 0);
}

async function command(dev, cmd, extra = {}, last = {}) {
  if (cmd === 'pause') return soap(dev, 'Pause');
  if (cmd === 'play') return soap(dev, 'Play', { Speed: 1 });
  if (cmd === 'toggle') return last.state === 'playing' ? soap(dev, 'Pause') : soap(dev, 'Play', { Speed: 1 });
  if (cmd === 'stop') return soap(dev, 'Stop');
  if (cmd === 'seek') return soap(dev, 'Seek', { Unit: 'REL_TIME', Target: hms(Number(extra.pos)) });
  if (cmd === 'skip') return soap(dev, 'Seek', { Unit: 'REL_TIME', Target: hms((last.position || 0) + Number(extra.by || 0)) });
  throw new Error('This TV does not support that.');
}

const STATES = { PLAYING: 'playing', PAUSED_PLAYBACK: 'paused', TRANSITIONING: 'buffering', STOPPED: 'stopped', NO_MEDIA_PRESENT: 'stopped' };

async function status(dev) {
  const t = await soap(dev, 'GetTransportInfo');
  const p = await soap(dev, 'GetPositionInfo');
  return {
    state: STATES[tag(t, 'CurrentTransportState')] || 'loading',
    position: seconds(tag(p, 'RelTime')),
    duration: seconds(tag(p, 'TrackDuration')),
  };
}

module.exports = { discover, describe, parseDescription, play, command, status, didl, hms, seconds };
