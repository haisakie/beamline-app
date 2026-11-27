'use strict';
// Runs inside every web page tab. Reports which <video> is actually playing
// (the biggest one on screen), so the finder sends the show and not a muted
// background clip or a small ad.
const { ipcRenderer, contextBridge, webFrame } = require('electron');

// ---------- Finding disguised streams ----------
// Players download their playlist with XHR or fetch. A small script in the
// page notices when one of those downloads starts with #EXTM3U (HLS) or
// <MPD (DASH), whatever the file is called, and tells Beamline. It only
// reads the first bytes of small text-like files.
const SNIFF = `(() => {
  if (window.__beamlineSniff) return; window.__beamlineSniff = true;
  const report = (url, text) => {
    if (!url || typeof text !== 'string') return;
    const head = text.slice(0, 2048).replace(/^\\uFEFF/, '').trimStart();
    let kind = '';
    if (head.startsWith('#EXTM3U')) kind = 'hls';
    else if (/^(<\\?xml[^>]*>\\s*)?<MPD[\\s>]/i.test(head)) kind = 'dash';
    if (!kind) return;
    window.postMessage({ __beamline: 'stream', url: new URL(url, location.href).href, kind, master: /#EXT-X-STREAM-INF/.test(text) }, '*');
  };
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__bu = u; return XO.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', () => {
      try {
        const url = this.responseURL || this.__bu;
        if (this.responseType === '' || this.responseType === 'text') report(url, this.responseText);
        else if (this.responseType === 'arraybuffer' && this.response && this.response.byteLength < 2e6) report(url, new TextDecoder().decode(new Uint8Array(this.response, 0, Math.min(2048, this.response.byteLength))));
      } catch (e) {}
    });
    return XS.apply(this, arguments);
  };
  const F = window.fetch;
  if (F) window.fetch = function () {
    return F.apply(this, arguments).then((res) => {
      try {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const len = Number(res.headers.get('content-length') || 0);
        if (!/^(video|audio|image)\\//.test(ct) && (!len || len < 2e6)) res.clone().text().then((t) => report(res.url, t)).catch(() => {});
      } catch (e) {}
      return res;
    });
  };
})();`;
try { webFrame.executeJavaScript(SNIFF); } catch (_) { /* page closed */ }

// ---------- Shield: dangerous copy tricks ----------
// Fake "verify you're human" pages copy a command to your clipboard and ask
// you to paste it into Windows' Run box. Writes that look like a command
// are blocked, whatever the page and whichever way it copies: the
// clipboard API (also from a fresh iframe), copy events, or execCommand.
// Beamline also checks the clipboard itself (main.js), in case a page
// finds a way around this.
const CLIPGUARD = `(() => {
  const BAD = /(powershell|pwsh|mshta|conhost|cmd(\\.exe)?\\s*\\/[ckr]|%comspec%|wscript|cscript|rundll32|regsvr32|certutil|bitsadmin|msiexec|forfiles|finger\\s|ftp\\s+-s|cmstp|msbuild|installutil|schtasks|wmic\\s|reg\\s+add|start\\s+\\/min|explorer(\\.exe)?\\s+(https?:|\\\\\\\\)|\\\\\\\\[\\w.-]+(@ssl|@\\d+)|davwwwroot|osascript|base64\\s+(-d|--decode)|\\|\\s*(sh|bash|zsh|iex)\\b|\\/bin\\/(ba|z)?sh\\s+-c|curl\\s[^\\n]*\\||wget\\s[^\\n]*\\||python3?\\s+-c|invoke-(expression|webrequest|restmethod)|\\biwr\\s|\\birm\\s|iex\\s*\\(|net\\.webclient|downloadstring|start-process|frombase64string|-enc(odedcommand)?\\s|-w(indowstyle)?\\s+h(idden)?\\b|-nop\\b|-ep\\s+bypass|-executionpolicy|\\$env:|\\.(hta|ps1|vbs|bat|cmd)\\b)/i;
  const TAIL = /(robot|captcha|verif|human|cloudflare|ray\\s*id)/i;
  const bad = (t) => { t = String(t || ''); const n = t.replace(/[\\^\`"']/g, '').replace(/\\s+/g, ' '); return BAD.test(n) || (/[#✅✔]/.test(t) && TAIL.test(t) && t.length > 20); };
  const warn = () => { try { window.top.postMessage({ __beamline: 'clip-blocked' }, '*'); } catch (x) {} try { window.postMessage({ __beamline: 'clip-blocked' }, '*'); } catch (x) {} };
  const guard = (w) => {
    try {
      if (!w || w.__beamlineClip) return; w.__beamlineClip = true;
      const C = w.Clipboard && w.Clipboard.prototype;
      if (C && C.writeText) { const W = C.writeText; C.writeText = function (t) { if (bad(t)) { warn(); return Promise.resolve(); } return W.apply(this, arguments); }; }
      if (C && C.write) {
        const WR = C.write;
        C.write = async function (items) {
          try { for (const it of items || []) for (const ty of it.types || []) if (/text/.test(ty)) { const b = await it.getType(ty); if (bad(await b.text())) { warn(); return; } } } catch (x) {}
          return WR.apply(this, arguments);
        };
      }
      const D = w.DataTransfer && w.DataTransfer.prototype;
      if (D && D.setData) { const S = D.setData; D.setData = function (ty, v) { if (bad(v)) { warn(); return; } return S.apply(this, arguments); }; }
      const doc = w.Document && w.Document.prototype;
      if (doc && doc.execCommand) {
        const EC = doc.execCommand;
        doc.execCommand = function (cmd) {
          if (/^(copy|cut)$/i.test(String(cmd))) {
            let t = String(w.getSelection ? w.getSelection() : '');
            const a = this.activeElement;
            try { if (a && typeof a.value === 'string' && a.selectionEnd > a.selectionStart) t += a.value.slice(a.selectionStart, a.selectionEnd); } catch (x) {}
            if (bad(t)) { warn(); return false; }
          }
          return EC.apply(this, arguments);
        };
      }
      w.document.addEventListener('copy', (e) => {
        try { if (bad(String(w.getSelection()))) { e.preventDefault(); warn(); } } catch (x) {}
      }, true);
      // A brand-new iframe has its own, unguarded clipboard: guard it too.
      const F = w.HTMLIFrameElement && w.HTMLIFrameElement.prototype;
      const cw = F && Object.getOwnPropertyDescriptor(F, 'contentWindow');
      if (cw && cw.get) Object.defineProperty(F, 'contentWindow', { configurable: true, enumerable: cw.enumerable, get() { const x = cw.get.call(this); try { if (x && x.location && x.location.origin === w.location.origin || x && x.location.href === 'about:blank') guard(x); } catch (e) {} return x; } });
      const cd = F && Object.getOwnPropertyDescriptor(F, 'contentDocument');
      if (cd && cd.get) Object.defineProperty(F, 'contentDocument', { configurable: true, enumerable: cd.enumerable, get() { const d = cd.get.call(this); try { if (d && d.defaultView) guard(d.defaultView); } catch (e) {} return d; } });
    } catch (x) {}
  };
  guard(window);
})();`;
try { webFrame.executeJavaScript(`try { Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true, configurable: true }); } catch (e) {}`); } catch (_) { /* page closed */ }
try { webFrame.executeJavaScript(CLIPGUARD); } catch (_) { /* page closed */ }
addEventListener('message', (e) => {
  const d = e.data;
  if (e.source === window && d && d.__beamline === 'clip-blocked') { ipcRenderer.send('shield-clip'); return; }
  if (e.source === window && d && d.__beamline === 'stream' && typeof d.url === 'string') {
    ipcRenderer.send('stream-sniffed', { url: d.url, kind: d.kind === 'dash' ? 'dash' : 'hls', master: !!d.master });
  }
});

// The start page (a local file) gets a small, read-only view of
// "Continue watching". Websites never get this.
if (location.protocol === 'file:' && /start\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('beamlineStart', {
    recent: () => ipcRenderer.invoke('recent-list'),
    remove: (id) => ipcRenderer.invoke('recent-remove', id),
    open: (item) => ipcRenderer.sendToHost('open-recent', { url: item.url, position: item.position, title: item.title }),
  });
}

// Beamline's "blocked" page can go back or, if you insist, open the site.
if (location.protocol === 'file:' && /blocked\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('beamlineBlocked', {
    back: () => ipcRenderer.send('shield-back'),
    allow: (url, reason) => ipcRenderer.send('shield-allow-blocked', { url: String(url), reason: String(reason) }),
  });
}

// "Continue watching": jump the page's video to where you stopped, once.
let resumeAt = 0;
ipcRenderer.on('resume-at', (_e, seconds) => { resumeAt = Number(seconds) || 0; });

let last = '';
function check() {
  let best = null;
  let bestArea = 0;
  for (const v of document.querySelectorAll('video')) {
    const r = v.getBoundingClientRect();
    const area = r.width * r.height;
    const active = !v.paused || v.currentTime > 0;
    if (active && area > bestArea) { best = v; bestArea = area; }
  }
  if (!best) return;
  if (resumeAt > 5 && Number.isFinite(best.duration) && best.duration > resumeAt + 5 && best.currentTime < resumeAt - 5) {
    try { best.currentTime = resumeAt; } catch (_) { /* not seekable yet */ }
    resumeAt = 0;
  }
  const info = {
    src: best.currentSrc && !best.currentSrc.startsWith('blob:') ? best.currentSrc : '',
    duration: Number.isFinite(best.duration) ? best.duration : 0,
    time: best.currentTime,
    width: best.videoWidth,
    height: best.videoHeight,
    paused: best.paused,
    title: document.title,
  };
  const key = `${info.src}|${Math.round(info.duration)}|${info.width}x${info.height}|${info.paused}`;
  if (key !== last) {
    last = key;
    if (window.top === window) ipcRenderer.sendToHost('video-playing', info);
    else ipcRenderer.send('video-playing-frame', info);
  }
}

setInterval(check, 1000);

// ---------- Browse from the TV: the remote moves a highlight between links ----------
// (top page only; embedded frames just report videos and streams)
const FOCUSABLE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=menuitem], [onclick], [tabindex]:not([tabindex="-1"]), video';
let current = null;

function ensureStyle() {
  if (document.getElementById('beamline-tv-style')) return;
  const st = document.createElement('style');
  st.id = 'beamline-tv-style';
  st.textContent = '[data-beamline-focus]{outline:4px solid #B07CE8 !important;outline-offset:3px !important;border-radius:6px;box-shadow:0 0 0 8px rgba(176,124,232,.25) !important;}';
  (document.head || document.documentElement).appendChild(st);
}

function visible(el) {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 && !el.disabled;
}

function setFocus(el) {
  if (current) current.removeAttribute('data-beamline-focus');
  current = el;
  if (!el) return;
  ensureStyle();
  el.setAttribute('data-beamline-focus', '');
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function centre(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }

function move(dir) {
  const items = [...document.querySelectorAll(FOCUSABLE)].filter(visible);
  if (!current || !document.contains(current) || !visible(current)) {
    // Start with the item nearest the top left of the screen.
    const first = items.sort((a, b) => {
      const ra = a.getBoundingClientRect(); const rb = b.getBoundingClientRect();
      return (ra.top + ra.left * 0.3) - (rb.top + rb.left * 0.3);
    })[0];
    if (first) { setFocus(first); return true; }
    return false;
  }
  const from = centre(current.getBoundingClientRect());
  let best = null; let bestScore = Infinity;
  for (const el of items) {
    if (el === current || el.contains(current) || current.contains(el)) continue;
    const c = centre(el.getBoundingClientRect());
    const dx = c.x - from.x; const dy = c.y - from.y;
    let main; let side;
    if (dir === 'up') { main = -dy; side = Math.abs(dx); }
    else if (dir === 'down') { main = dy; side = Math.abs(dx); }
    else if (dir === 'left') { main = -dx; side = Math.abs(dy); }
    else { main = dx; side = Math.abs(dy); }
    if (main <= 4) continue;
    const score = main + side * 2.2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { setFocus(best); return true; }
  return false;
}

ipcRenderer.on('tv-nav', (_e, { id, dir }) => {
  let moved = move(dir);
  if (!moved && (dir === 'up' || dir === 'down')) {
    // Nothing further that way on screen: scroll, then try again.
    scrollBy({ top: (dir === 'down' ? 1 : -1) * innerHeight * 0.6, behavior: 'instant' });
    moved = move(dir);
  }
  ipcRenderer.send('tv-nav-result', { id, result: { moved } });
});

ipcRenderer.on('tv-scroll', (_e, { id, by }) => {
  scrollBy({ top: innerHeight * by, behavior: 'instant' });
  if (current && !visible(current)) setFocus(null);
  ipcRenderer.send('tv-nav-result', { id, result: {} });
});

ipcRenderer.on('tv-click', (_e, { id }) => {
  const el = current;
  let result = {};
  if (el) {
    const tag = el.tagName;
    const type = (el.getAttribute('type') || '').toLowerCase();
    const isText = tag === 'TEXTAREA' || (tag === 'INPUT' && !['button', 'submit', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset'].includes(type)) || el.isContentEditable;
    if (isText) {
      el.focus();
      const label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.labels && el.labels[0] && el.labels[0].textContent.trim()) || 'Type';
      result = { needText: true, target: 'field', label: label.slice(0, 60), value: el.value || '', secure: type === 'password' };
    } else if (tag === 'VIDEO') {
      if (el.paused) el.play().catch(() => {}); else el.pause();
    } else {
      el.focus();
      el.click();
    }
  } else {
    move('down');
  }
  ipcRenderer.send('tv-nav-result', { id, result });
});

ipcRenderer.on('tv-type', (_e, { id, text, submit }) => {
  const el = current || document.activeElement;
  if (el && ('value' in el || el.isContentEditable)) {
    el.focus();
    // Set the value the way a person typing would, so page scripts notice.
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value');
    if (el.isContentEditable) el.textContent = text; else if (setter && setter.set) setter.set.call(el, text); else el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (submit) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      if (el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); }
    }
  }
  ipcRenderer.send('tv-nav-result', { id, result: {} });
});

// ---------- Beamline Shield, inside the page ----------
// 1. Tell Beamline about your real clicks and key presses (and which link
//    you clicked), so it can tell them apart from pop-ups a page opens by
//    itself. Pages can't fake these: only real input has isTrusted.
function reportGesture(e) {
  if (!e.isTrusted) return;
  const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  ipcRenderer.send('user-gesture', { href: a ? a.href : '' });
}
addEventListener('pointerdown', reportGesture, true);
addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') reportGesture(e); }, true);

// 2. Click-traps: an invisible layer stretched over the page (often over the
//    video) that turns your first click into a pop-under. Remove it, so the
//    click lands on what you meant; the next click then works normally.
function isTrap(el) {
  if (!el || el === document.body || el === document.documentElement) return false;
  const cs = getComputedStyle(el);
  if (cs.position !== 'fixed' && cs.position !== 'absolute') return false;
  const r = el.getBoundingClientRect();
  if (r.width * r.height < innerWidth * innerHeight * 0.35) return false;
  const z = parseInt(cs.zIndex, 10);
  if (!(z >= 100)) return false;
  const invisible = Number(cs.opacity) <= 0.05 ||
    ((cs.backgroundColor === 'transparent' || /rgba\(.*,\s*0\)$/.test(cs.backgroundColor)) && cs.backgroundImage === 'none' &&
      !el.querySelector('img,video,canvas,svg,picture') && !(el.innerText || '').trim());
  if (!invisible) return false;
  // It has to lead somewhere: a link to another site, or a frame.
  const link = el.closest('a[href]') || el.querySelector('a[href]');
  const leadsAway = link && new URL(link.href, location.href).hostname !== location.hostname;
  return leadsAway || el.tagName === 'IFRAME' || el.hasAttribute('onclick') || el.tagName === 'A';
}
addEventListener('pointerdown', (e) => {
  if (!e.isTrusted) return;
  let el = document.elementFromPoint(e.clientX, e.clientY);
  for (let i = 0; el && i < 4; i++, el = el.parentElement) {
    if (isTrap(el)) {
      e.preventDefault(); e.stopImmediatePropagation();
      const link = el.closest('a[href]') || el.querySelector('a[href]');
      el.style.setProperty('display', 'none', 'important');
      el.style.setProperty('pointer-events', 'none', 'important');
      ipcRenderer.send('shield-trap', { url: link ? link.href : '' });
      addEventListener('click', (c) => { c.preventDefault(); c.stopImmediatePropagation(); }, { capture: true, once: true });
      return;
    }
  }
}, true);


// ---------- Shield: fake "verify you're human" boxes ----------
// Real checks come from Cloudflare, Google, hCaptcha and the like; those
// are left alone. Overlays and ad frames that imitate them are removed.
const FAKE_CHECK = /(i'?m not a robot|human verification|verify (that )?you('| a)re (a )?human|press (the )?(win(dows)?( key)?|⊞)\s*\+?\s*r|ctrl\s*\+\s*v.*(enter|run)|click allow to (continue|verify|confirm|prove)|allow notifications to (continue|verify))/i;
const REAL_CHECK_HOSTS = /(^|\.)(challenges\.cloudflare\.com|google\.com|gstatic\.com|recaptcha\.net|hcaptcha\.com|arkoselabs\.com|funcaptcha\.com)$/i;
function overlayOf(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if ((cs.position === 'fixed' || cs.position === 'absolute') && parseInt(cs.zIndex, 10) >= 100) {
      const r = n.getBoundingClientRect();
      if (r.width * r.height > innerWidth * innerHeight * 0.2) return n;
    }
  }
  return null;
}
// The dangerous kind: a "check" that tells you to run something. The whole
// page is stopped (an ad frame doing it is emptied instead).
const RUN_TRICK = /(win(dows)?\s*(logo\s*)?(key|button)?\s*(\+|and|&)\s*["'“]?r\b|⊞\s*(\+\s*)?["'“]?r\b|press\s+(and\s+hold\s+)?(the\s+)?(windows|win|⊞)\s*(logo\s*)?(key|button)[\s\S]{0,60}\br\b|(ctrl|control|cmd|command|⌘)\s*\+\s*v[\s\S]{0,120}(enter|return|run|ok\b)|open\s+(the\s+)?(run\s+(dialog|box|window)|terminal|powershell|command\s+prompt)|paste[\s\S]{0,60}(run\s+(box|dialog|window)|terminal|powershell|command\s+prompt))/i;
const VERIFY_WORDS = /(robot|captcha|human|verif|bot\b|security check|cloudflare|ray id|prove|access)/i;
function isRunTrick(text) { return RUN_TRICK.test(text) && VERIFY_WORDS.test(text); }
let fakeChecked = 0;
let scamSent = false;
function removeFakeChecks() {
  if (REAL_CHECK_HOSTS.test(location.hostname) || location.protocol === 'file:') return;
  const text = document.body ? document.body.innerText || '' : '';
  const inFrame = window.top !== window;
  if (isRunTrick(text)) {
    if (inFrame) { document.documentElement.innerHTML = ''; }
    if (!scamSent) { scamSent = true; ipcRenderer.send('shield-scam-page', { url: location.href, inFrame }); }
    return;
  }
  if (!FAKE_CHECK.test(text)) return;
  if (inFrame) {
    // An ad frame imitating a check: empty it.
    document.documentElement.innerHTML = '';
    ipcRenderer.send('shield-fake-check', { url: location.href });
    return;
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!FAKE_CHECK.test(n.textContent)) continue;
    const box = overlayOf(n.parentElement);
    if (box) { box.remove(); ipcRenderer.send('shield-fake-check', { url: location.href }); return; }
  }
}
const fakeObserver = new MutationObserver(() => {
  const now = Date.now();
  if (now - fakeChecked < 400) return;
  fakeChecked = now;
  removeFakeChecks();
});
addEventListener('DOMContentLoaded', () => {
  removeFakeChecks();
  if (document.body) fakeObserver.observe(document.body, { childList: true, subtree: true });
});

// ---------- Video didn't load: offer to retry without Shield ----------
let videoErrorSent = false;
function reportVideoError() {
  if (videoErrorSent) return;
  videoErrorSent = true;
  ipcRenderer.send('video-error');
}
addEventListener('error', (e) => { if (e.target && e.target.tagName === 'VIDEO' && e.target.error) reportVideoError(); }, true);
setInterval(() => {
  if (videoErrorSent || !document.body) return;
  // Common players' own error messages.
  const t = document.body.innerText || '';
  if (/(this video (cannot|can't) be played|error code: 2\d{5}|media could not be loaded|video (failed|could not) (to )?load|playback error)/i.test(t)) reportVideoError();
}, 3000);
