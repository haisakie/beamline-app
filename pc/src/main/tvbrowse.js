'use strict';
// Browse from the TV: the Roku shows the PC's current tab as a live picture,
// and the Roku remote drives it. Served by the relay under /b/<token>/...
//
//   GET  /b/<token>/frame.jpg   the page, 1280x720 JPEG
//   GET  /b/<token>/state       { title, url, canGoBack, video, loading, version }
//   POST /b/<token>/key         { key }  -> { needText, label, value }
//   POST /b/<token>/text        { text, target: 'field' | 'address' }

const crypto = require('crypto');
const { ipcMain } = require('electron');

function setup({ relay, store, saveStore, getActiveWc, getActiveVideo, sendVideo, notify, onTvApp, resume, together, togetherAct }) {
  if (!store.browseToken) { store.browseToken = crypto.randomBytes(12).toString('hex'); saveStore(); }
  const token = () => store.browseToken;
  let version = 0; // bumps when the page changes, so the TV knows to refresh
  const pending = new Map();
  let lastTv = null;
  const seen = new Map(); // TV address -> last time it reached this PC
  // Commands waiting for each TV (by its address), picked up by the TV app.
  const queues = new Map(); // address -> { seq, items: [], waiters: [] }
  let seq = 0;
  function queueFor(addr) {
    if (!queues.has(addr)) queues.set(addr, { items: [], waiters: [] });
    return queues.get(addr);
  }
  function push(addr, command) {
    const q = queueFor(addr);
    const item = { ...command, qseq: ++seq, at: Date.now() };
    // Only the newest video matters; keep remote commands in order.
    q.items = command.cmd === 'load' ? [item] : [...q.items.filter((i) => Date.now() - i.at < 60000), item].slice(-20);
    for (const w of q.waiters.splice(0)) w();
    return item.qseq;
  }

  ipcMain.on('tv-nav-result', (_e, { id, result }) => {
    const p = pending.get(id);
    if (p) { pending.delete(id); p(result); }
  });

  function ask(wc, channel, payload) {
    return new Promise((resolve) => {
      const id = crypto.randomBytes(6).toString('hex');
      pending.set(id, resolve);
      wc.send(channel, { id, ...payload });
      setTimeout(() => { if (pending.has(id)) { pending.delete(id); resolve({}); } }, 1500);
    });
  }

  const json = (res, code, obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'content-type': 'application/json', 'content-length': body.length, 'cache-control': 'no-store' });
    res.end(body);
  };

  function toUrl(t) {
    t = String(t || '').trim();
    if (/^https?:\/\//i.test(t)) return t;
    if (!/\s/.test(t) && /^[^\s]+\.[a-z]{2,}(\/.*)?$/i.test(t)) return `https://${t}`;
    return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
  }

  // The TV app's backup way to find this PC when SSDP doesn't get through
  // (mesh Wi-Fi often drops it): it asks every address on the network here.
  relay.route('hello', (req, res) => {
    const host = (req.socket.localAddress || '').replace(/^::ffff:/, '');
    return json(res, 200, { app: 'beamline', pc: `http://${host}:${relay.port}/b/${token()}` });
  });

  relay.route('b', async (req, res, parts) => {
    if (parts[0] !== token()) return json(res, 403, { error: 'Open Beamline on your computer and choose this TV again.' });
    const what = parts[1];

    // The TV's home screen: Continue watching, with pictures.
    if (what === 'recent') {
      const items = (store.recent || []).slice(0, 10).map((r) => ({ id: r.id, title: r.title, site: r.site, position: r.position || 0, duration: r.duration || 0 }));
      return json(res, 200, { items });
    }
    if (what === 'thumb') {
      const item = (store.recent || []).find((r) => r.id === parts[2]);
      const m = item && /^data:image\/(jpeg|png);base64,(.+)$/.exec(item.thumb || '');
      if (!m) { res.writeHead(404); return res.end(); }
      const img = Buffer.from(m[2], 'base64');
      res.writeHead(200, { 'content-type': `image/${m[1]}`, 'content-length': img.length, 'cache-control': 'max-age=300' });
      return res.end(img);
    }
    // Watch Together, from the TV: the room runs in Beamline on this PC.
    if (what === 'together' && req.method === 'GET') return json(res, 200, together ? together() : { inRoom: false });

    const wc = getActiveWc();
    if (!wc && !['resume', 'together'].includes(what)) return json(res, 409, { error: 'Open Beamline on your computer.' });

    if (what === 'next') {
      // Long poll: wait up to 25 s for a command newer than ?after=.
      const addr = req.socket.remoteAddress.replace(/^::ffff:/, '');
      seen.set(addr, Date.now());
      const qs = new URL(req.url, 'http://x').searchParams;
      const after = Number(qs.get('after')) || 0;
      if (qs.get('v') && onTvApp) onTvApp(addr, { version: qs.get('v'), dev: qs.get('dev') === '1' });
      const q = queueFor(addr);
      const fresh = () => q.items.filter((i) => i.qseq > after && Date.now() - i.at < 60000);
      if (!fresh().length) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, 25000);
          q.waiters.push(() => { clearTimeout(t); resolve(); });
          req.on('close', () => { clearTimeout(t); resolve(); });
        });
      }
      return json(res, 200, { commands: fresh() });
    }

    if (what === 'frame.jpg') {
      try {
        const img = await wc.capturePage();
        const jpg = img.resize({ width: 1280, height: 720, quality: 'good' }).toJPEG(78);
        res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': jpg.length, 'cache-control': 'no-store' });
        return res.end(jpg);
      } catch (_) { return json(res, 503, { error: 'busy' }); }
    }

    if (what === 'state') {
      const v = getActiveVideo ? getActiveVideo() : null;
      return json(res, 200, {
        title: wc.getTitle(),
        url: /^file:/.test(wc.getURL()) ? '' : wc.getURL(),
        canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
        loading: wc.isLoading(),
        video: v ? { label: v.label || 'Video found' } : null,
        version,
      });
    }

    if (req.method !== 'POST') return json(res, 405, {});
    let body = {};
    try { body = JSON.parse((await relay.constructor.readBody(req)).toString('utf8') || '{}'); } catch (_) { /* empty */ }
    const remoteTv = req.socket.remoteAddress.replace(/^::ffff:/, '');
    lastTv = remoteTv;

    if (what === 'key') {
      const key = String(body.key || '').toLowerCase();
      version++;
      if (['up', 'down', 'left', 'right'].includes(key)) return json(res, 200, await ask(wc, 'tv-nav', { dir: key }));
      if (key === 'ok' || key === 'select') {
        const r = await ask(wc, 'tv-click', {});
        return json(res, 200, r || {});
      }
      if (key === 'back') {
        const h = wc.navigationHistory || wc;
        if (h.canGoBack()) { h.goBack(); return json(res, 200, {}); }
        return json(res, 200, { exit: true });
      }
      if (key === 'rewind' || key === 'fastforward') { await ask(wc, 'tv-scroll', { by: key === 'rewind' ? -0.85 : 0.85 }); return json(res, 200, {}); }
      if (key === 'play') {
        try { await sendVideo(remoteTv); return json(res, 200, { playing: true }); } catch (e) { return json(res, 200, { message: e.message }); }
      }
      if (key === 'search') return json(res, 200, { needText: true, target: 'address', label: 'Search or type a website', value: '' });
      return json(res, 200, {});
    }

    if (what === 'resume') {
      try { await resume(String(body.id || ''), remoteTv); return json(res, 200, {}); } catch (e) { return json(res, 400, { error: e.message }); }
    }

    if (what === 'together') {
      try { await togetherAct(body, remoteTv); return json(res, 200, {}); } catch (e) { return json(res, 400, { error: e.message }); }
    }

    if (what === 'text') {
      version++;
      if (body.target === 'address') { wc.loadURL(toUrl(body.text)); return json(res, 200, {}); }
      await ask(wc, 'tv-type', { text: String(body.text || ''), submit: true });
      return json(res, 200, {});
    }
    return json(res, 404, {});
  });

  return {
    // Send to every TV that checked in during the last two minutes.
    pushAll: (command) => { for (const [addr, at] of seen) if (Date.now() - at < 120000) push(addr, command); },
    lastSeen: (addr) => seen.get(addr) || 0,
    markSeen: (addr) => seen.set(addr, Date.now()),
    push,
    token,
    baseUrl: (host) => `http://${host}:${relay.port}/b/${token()}`,
    pageChanged: () => { version++; },
    lastTv: () => lastTv,
    notify,
  };
}

module.exports = { setup };
