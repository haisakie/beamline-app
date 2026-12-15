'use strict';
// Watch Together, main-process side:
//  - finds the main <video> in a tab (in any frame) and plays, pauses or
//    seeks it, so two people's players stay at the same moment;
//  - points screen capture at that tab when you share your stream, and says
//    where the video sits on the page so only the video is sent.
const { webContents } = require('electron');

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

function setup({ ipcMain, uiSession }) {
  let shareTarget = null;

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
