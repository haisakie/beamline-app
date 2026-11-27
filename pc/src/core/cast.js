'use strict';
// Chromecast, Google TV, Android TV and TVs with Chromecast built in.
// Found with mDNS (_googlecast._tcp), played with Google's Default Media
// Receiver, which plays HLS, DASH and MP4 itself (no re-encoding).

let Bonjour; let CastClient; let DefaultMediaReceiver;
function load() {
  if (CastClient) return true;
  try {
    ({ Bonjour } = require('bonjour-service'));
    const castv2 = require('castv2-client');
    CastClient = castv2.Client;
    DefaultMediaReceiver = castv2.DefaultMediaReceiver;
    return true;
  } catch (_) { return false; }
}

function discover({ timeoutMs = 2500 } = {}) {
  if (!load()) return Promise.resolve([]);
  return new Promise((resolve) => {
    const found = new Map();
    const bonjour = new Bonjour();
    const browser = bonjour.find({ type: 'googlecast' }, (svc) => {
      const address = (svc.addresses || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) || svc.referer?.address;
      if (!address) return;
      const txt = svc.txt || {};
      if (txt.md && /Google Home|Nest (Audio|Mini)|Chromecast Audio/i.test(txt.md)) return; // speakers, no screen
      const id = `cast:${txt.id || address}`;
      found.set(id, {
        type: 'cast',
        id,
        address,
        port: svc.port || 8009,
        name: txt.fn || svc.name || 'Chromecast',
        model: txt.md || 'Chromecast',
        caps: { maxHeight: /ultra|google tv|4k/i.test(txt.md || '') ? 2160 : 1080, hevc: /google tv|ultra/i.test(txt.md || ''), vp9: true, av1: false, hdr: false },
      });
    });
    setTimeout(() => { try { browser.stop(); bonjour.destroy(); } catch (_) { /* */ } resolve([...found.values()]); }, timeoutMs);
  });
}

const CONTENT_TYPE = { hls: 'application/x-mpegurl', dash: 'application/dash+xml', mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska' };
const sessions = new Map(); // device id -> { client, player, last }

function connect(dev) {
  return new Promise((resolve, reject) => {
    const client = new CastClient();
    client.on('error', (err) => { sessions.delete(dev.id); try { client.close(); } catch (_) { /* */ } reject(err); });
    client.connect({ host: dev.address, port: dev.port || 8009 }, () => resolve(client));
  });
}

// onStatus(state) is called with { state, position, duration, error }.
async function play(dev, { url, title, fmt, position = 0 }, onStatus) {
  if (!load()) throw new Error('Chromecast support is missing. Reinstall Beamline.');
  const old = sessions.get(dev.id);
  if (old) { try { old.client.close(); } catch (_) { /* */ } sessions.delete(dev.id); }
  const client = await connect(dev);
  const player = await new Promise((resolve, reject) => client.launch(DefaultMediaReceiver, (err, p) => (err ? reject(err) : resolve(p))));
  const entry = { client, player, last: {} };
  sessions.set(dev.id, entry);
  const report = (s) => {
    if (!s) return;
    const map = { PLAYING: 'playing', PAUSED: 'paused', BUFFERING: 'buffering', IDLE: s.idleReason === 'FINISHED' ? 'finished' : (s.idleReason === 'ERROR' ? 'error' : 'stopped') };
    entry.last = { state: map[s.playerState] || 'loading', position: s.currentTime || 0, duration: (s.media && s.media.duration) || entry.last.duration || 0 };
    if (entry.last.state === 'error') entry.last.error = 'The TV could not play this stream';
    onStatus && onStatus(entry.last);
  };
  player.on('status', report);
  const media = {
    contentId: url,
    contentType: CONTENT_TYPE[fmt] || 'video/mp4',
    streamType: 'BUFFERED',
    metadata: { type: 0, metadataType: 0, title: title || 'Beamline' },
  };
  await new Promise((resolve, reject) => player.load(media, { autoplay: true, currentTime: position }, (err, s) => (err ? reject(err) : (report(s), resolve()))));
  // Keep the position moving in the app between the TV's own updates.
  entry.timer = setInterval(() => player.getStatus((err, s) => { if (!err) report(s); }), 1000);
  client.on('close', () => clearInterval(entry.timer));
}

function command(dev, cmd, extra = {}) {
  const e = sessions.get(dev.id);
  if (!e) return Promise.reject(new Error('Nothing is playing on this TV from Beamline.'));
  const p = e.player;
  const done = (fn) => new Promise((resolve, reject) => fn((err) => (err ? reject(err) : resolve())));
  if (cmd === 'pause') return done((cb) => p.pause(cb));
  if (cmd === 'play') return done((cb) => p.play(cb));
  if (cmd === 'toggle') return done((cb) => (e.last.state === 'playing' ? p.pause(cb) : p.play(cb)));
  if (cmd === 'seek') return done((cb) => p.seek(Number(extra.pos), cb));
  if (cmd === 'skip') return done((cb) => p.seek(Math.max(0, (e.last.position || 0) + Number(extra.by || 0)), cb));
  if (cmd === 'stop') {
    clearInterval(e.timer);
    return done((cb) => p.stop(cb)).finally(() => { try { e.client.close(); } catch (_) { /* */ } sessions.delete(dev.id); });
  }
  return Promise.reject(new Error('This TV does not support that.'));
}

module.exports = { discover, play, command, available: load };
