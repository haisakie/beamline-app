'use strict';
// Watch Together, main-process side:
//  - finds the main <video> in a tab (in any frame) and plays, pauses or
//    seeks it, so two people's players stay at the same moment;
//  - points screen capture at that tab when you share your stream, and says
//    where the video sits on the page so only the video is sent.
const { webContents } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PICK = `(() => {
  const vs = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 || v.currentSrc);
  if (!vs.length) return null;
  const area = (v) => v.clientWidth * v.clientHeight;
  return vs.sort((a, b) => area(b) - area(a))[0];
})()`;

const STATE = `(() => {
  const v = ${PICK};
  if (!v) return null;
  const r = v.getBoundingClientRect();
  return {
    paused: v.paused, t: v.currentTime, d: isFinite(v.duration) ? v.duration : 0,
    area: r.width * r.height, rect: { x: r.left, y: r.top, w: r.width, h: r.height },
    vw: innerWidth, vh: innerHeight, title: document.title, url: location.href,
  };
})()`;

const control = (op, t) => `(() => {
  const v = ${PICK};
  if (!v) return false;
  if (${JSON.stringify(op)} === 'seek') v.currentTime = ${Number(t) || 0};
  if (${JSON.stringify(op)} === 'play') v.play().catch(() => {});
  if (${JSON.stringify(op)} === 'pause') v.pause();
  return true;
})()`;

// The frame holding the biggest video (embedded players often live in iframes).
async function findVideo(wc) {
  let best = null;
  for (const frame of wc.mainFrame.framesInSubtree) {
    try {
      const s = await frame.executeJavaScript(STATE);
      if (s && (!best || s.area > best.state.area)) best = { frame, state: s };
    } catch (_) { /* frame gone or not scriptable */ }
  }
  return best;
}

// Where the video sits in the tab, in the tab's own CSS pixels.
async function videoRect(wc, best) {
  if (best.frame === wc.mainFrame) return { ...best.state.rect, vw: best.state.vw, vh: best.state.vh };
  try {
    const origin = new URL(best.frame.url).origin;
    const r = await wc.mainFrame.executeJavaScript(`(() => {
      const fs = [...document.querySelectorAll('iframe')].map((f) => ({ f, r: f.getBoundingClientRect() }))
        .filter((x) => x.r.width > 50 && x.r.height > 50);
      const same = fs.filter((x) => { try { return new URL(x.f.src, location.href).origin === ${JSON.stringify(origin)}; } catch (_) { return false; } });
      const pick = (same.length ? same : fs).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
      return pick ? { x: pick.r.left, y: pick.r.top, w: pick.r.width, h: pick.r.height, vw: innerWidth, vh: innerHeight } : null;
    })()`);
    if (r) return r;
  } catch (_) { /* fall through */ }
  return null;
}

// A friend's shared stream, on your own TV. TVs can't play a live WebRTC
// stream, so the Watch Together page records it in short pieces and ffmpeg
// packs them into a live HLS stream that the relay serves to the TV.
function liveToTv({ ipcMain, relay, ffmpeg, playOnTv }) {
  let live = null; // { id, dir, ff, tvId, title, sent, timer }

  function stop() {
    if (!live) return;
    const l = live;
    live = null;
    clearInterval(l.timer);
    try { l.ff.stdin.end(); } catch (_) { /* */ }
    setTimeout(() => { try { l.ff.kill(); } catch (_) { /* */ } fs.rm(l.dir, { recursive: true, force: true }, () => {}); }, 3000);
  }

  relay.route('live', (req, res, parts) => {
    const [id, file] = parts;
    if (!live || id !== live.id || !/^[\w.-]+$/.test(file || '')) { res.writeHead(404); return res.end(); }
    const full = path.join(live.dir, file);
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      const playlist = file.endsWith('.m3u8');
      res.writeHead(200, {
        'Content-Type': playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Content-Length': data.length,
        'Cache-Control': playlist ? 'no-cache' : 'max-age=60',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(data);
    });
  });

  ipcMain.handle('watch-live-start', (_e, { tvId, title, copyVideo }) => {
    stop();
    const id = crypto.randomBytes(8).toString('hex');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beamline-live-'));
    const video = copyVideo ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-crf', '20', '-g', '60'];
    const ff = spawn(ffmpeg, [
      '-loglevel', 'error', '-fflags', '+genpts+discardcorrupt', '-i', 'pipe:0',
      ...video, '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
      '-f', 'hls', '-hls_time', '2', '-hls_list_size', '8',
      '-hls_flags', 'delete_segments+independent_segments+omit_endlist',
      '-hls_segment_filename', path.join(dir, 's%05d.ts'), path.join(dir, 'live.m3u8'),
    ], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    ff.on('error', () => stop());
    ff.stdin.on('error', () => {});
    live = { id, dir, ff, tvId, title, sent: false };
    // Start the TV once there are a few seconds to play.
    live.timer = setInterval(async () => {
      if (!live || live.sent) return;
      let segs = 0;
      try { segs = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).length; } catch (_) { return; }
      if (segs < 2 || !fs.existsSync(path.join(dir, 'live.m3u8'))) return;
      live.sent = true;
      const l = live;
      try {
        await playOnTv(tvId, { url: (host) => `http://${host}:${relay.port}/live/${l.id}/live.m3u8`, fmt: 'hls', title: title || 'Watch Together' });
      } catch (err) { l.error = err.message; }
    }, 700);
    return id;
  });

  ipcMain.on('watch-live-chunk', (_e, buf) => {
    if (live && live.ff.stdin.writable) live.ff.stdin.write(Buffer.from(buf));
  });
  ipcMain.handle('watch-live-state', () => (live ? { sent: live.sent, error: live.error || null } : null));
  ipcMain.handle('watch-live-stop', () => { stop(); return true; });
}

function setup({ ipcMain, uiSession, relay, ffmpeg, playOnTv }) {
  let shareTarget = null;
  if (relay && playOnTv) liveToTv({ ipcMain, relay, ffmpeg, playOnTv });

  // Capture requests from the Watch Together screen go to the chosen tab,
  // picture and sound, without asking (the user pressed Share).
  uiSession.setDisplayMediaRequestHandler((_req, cb) => {
    const wc = shareTarget && webContents.fromId(shareTarget);
    if (!wc || wc.isDestroyed()) return cb({});
    cb({ video: wc.mainFrame, audio: wc.mainFrame });
  });

  ipcMain.handle('watch-state', async (_e, wcId) => {
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return null;
    const best = await findVideo(wc);
    if (!best) return { ready: false, title: wc.getTitle(), url: wc.getURL() };
    const s = best.state;
    return { ready: true, paused: s.paused, t: s.t, duration: s.d, title: wc.getTitle(), url: wc.getURL() };
  });

  ipcMain.handle('watch-control', async (_e, { wcId, op, t }) => {
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return false;
    const best = await findVideo(wc);
    if (!best) return false;
    try { return await best.frame.executeJavaScript(control(op, t), true); } catch (_) { return false; }
  });

  ipcMain.handle('watch-share', async (_e, wcId) => {
    shareTarget = wcId;
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return null;
    const best = await findVideo(wc);
    return best ? videoRect(wc, best) : null;
  });

  ipcMain.handle('watch-rect', async (_e, wcId) => {
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return null;
    const best = await findVideo(wc);
    return best ? videoRect(wc, best) : null;
  });
}

module.exports = { setup };
