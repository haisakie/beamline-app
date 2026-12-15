// Runs in every frame. Reports the playing <video> (position, size) and
// obeys "pause" when the video moves to the TV. The top frame also carries
// messages between the app and the background script.
(() => {
  const isTop = window === window.top;

  if (isTop) {
    const port = browser.runtime.connectNative('beamline');
    port.onMessage.addListener((m) => {
      // From the app: forward to every frame of this tab.
      browser.runtime.sendMessage({ broadcast: m }).catch(() => {});
    });
    browser.runtime.onMessage.addListener((m) => { if (m && m.toApp) port.postMessage(m.toApp); });
  }

  browser.runtime.onMessage.addListener((m) => {
    if (!m || !m.cmd) return;
    const vids = [...document.querySelectorAll('video')];
    const main = vids.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (m.cmd === 'pause') vids.forEach((v) => v.pause());
    if (m.cmd === 'play' && main) main.play().catch(() => {});
    if (m.cmd === 'seek') vids.forEach((v) => { if (v.duration) v.currentTime = Number(m.pos) || 0; });
  });

  let last = 0;
  function report(v, force) {
    const now = Date.now();
    if (!force && now - last < 1000) return;
    last = now;
    const src = v.currentSrc || v.src || '';
    browser.runtime.sendMessage({ playing: {
      src: /^https?:/i.test(src) ? src : '',
      time: v.currentTime || 0,
      duration: isFinite(v.duration) ? v.duration : 0,
      width: v.videoWidth || 0,
      height: v.videoHeight || 0,
      paused: v.paused,
      title: isTop ? document.title : '',
    } }).catch(() => {});
  }
  const isVideo = (e) => e.target && e.target.tagName === 'VIDEO';
  document.addEventListener('playing', (e) => { if (isVideo(e)) report(e.target, true); }, true);
  document.addEventListener('pause', (e) => { if (isVideo(e)) report(e.target, true); }, true);
  document.addEventListener('seeked', (e) => { if (isVideo(e)) report(e.target, true); }, true);
  document.addEventListener('timeupdate', (e) => { if (isVideo(e) && !e.target.paused) report(e.target, false); }, true);
})();
