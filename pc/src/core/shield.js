'use strict';
// Beamline Shield: rules that block the tricks themselves (pop-unders,
// redirects you didn't ask for, drive-by downloads), whatever site uses
// them. Pure functions, so they're easy to test.

const GESTURE_MS = 1500;     // how long a click "counts" for opening something
const DOWNLOAD_MS = 4000;

const RISKY_DOWNLOADS = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|cpl|vbs|vbe|js|jse|wsf|wsh|ps1|psm1|hta|jar|lnk|reg|apk|dmg|pkg|iso|img|vhd)(\?|#|$)/i;

// "example.co.uk" and "www.example.co.uk" are the same site.
const TWO_PART = /\.(co|com|net|org|gov|edu|ac|or|ne|go)\.[a-z]{2}$/i;
function site(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || !h.includes('.')) return h;
    const parts = h.split('.');
    return parts.slice(TWO_PART.test(h) ? -3 : -2).join('.');
  } catch (_) { return ''; }
}
function sameSite(a, b) { const x = site(a); return !!x && x === site(b); }

function recent(gesture, now, ms) { return !!gesture && now - gesture.at <= ms; }

// Does the clicked link point at this URL? (Popunders open a different
// address than the thing you clicked.)
function matchesClick(url, gesture) {
  if (!gesture || !gesture.href) return false;
  try {
    const a = new URL(gesture.href); const b = new URL(url);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch (_) { return false; }
}

// A page wants to open a new tab or window.
function decidePopup({ url, opener, disposition, gesture, now = Date.now(), listsBlock = false }) {
  if (!/^https?:/i.test(url)) return { allow: false, reason: 'odd-scheme' };
  if (listsBlock) return { allow: false, reason: 'known-ad-or-scam' };
  if (!recent(gesture, now, GESTURE_MS)) return { allow: false, reason: 'no-click' };
  if (matchesClick(url, gesture)) return { allow: true };
  // A click on something that isn't a link to this address: a classic
  // pop-under. Same-site openings (a site's own share or help windows) pass.
  if (sameSite(url, opener) && disposition !== 'new-window') return { allow: true };
  return { allow: false, reason: 'not-what-you-clicked' };
}

// The current page is about to move somewhere else.
function decideNavigation({ url, from, gesture, now = Date.now(), listsBlock = false, allowed = [] }) {
  if (!/^(https?|about|data|file):/i.test(url)) return { allow: false, reason: 'odd-scheme' };
  if (listsBlock) return { allow: false, reason: 'known-ad-or-scam' };
  if (!from || !/^https?:/i.test(from) || sameSite(url, from)) return { allow: true };
  if (allowed.includes(site(url))) return { allow: true };
  if (recent(gesture, now, GESTURE_MS)) return { allow: true };
  return { allow: false, reason: 'redirect-without-click' };
}

// A download is starting.
function decideDownload({ url, filename = '', gesture, now = Date.now() }) {
  const risky = RISKY_DOWNLOADS.test(filename) || RISKY_DOWNLOADS.test(url);
  if (!risky) return { allow: true };
  if (recent(gesture, now, DOWNLOAD_MS)) return { allow: true, warn: true };
  return { allow: false, reason: 'program-without-click' };
}

const REASONS = {
  'known-ad-or-scam': 'a known ad, tracker or scam site',
  'no-click': 'a pop-up you didn\'t click',
  'not-what-you-clicked': 'a pop-under (not the link you clicked)',
  'redirect-without-click': 'a redirect you didn\'t click',
  'program-without-click': 'a program download you didn\'t start',
  'odd-scheme': 'a link to an outside app',
};


// Text that would do something if pasted into Windows' Run box, Terminal or
// PowerShell. Pages have no business copying this; fake checks do.
const COMMAND = /(powershell|pwsh|mshta|conhost|cmd(\.exe)?\s*\/[ckr]|%comspec%|wscript|cscript|rundll32|regsvr32|certutil|bitsadmin|msiexec|forfiles|finger\s|ftp\s+-s|cmstp|msbuild|installutil|schtasks|wmic\s|reg\s+add|start\s+\/min|explorer(\.exe)?\s+(https?:|\\\\)|\\\\[\w.-]+(@ssl|@\d+)|davwwwroot|osascript|base64\s+(-d|--decode)|\|\s*(sh|bash|zsh|iex)\b|\/bin\/(ba|z)?sh\s+-c|curl\s[^\n]*\||wget\s[^\n]*\||python3?\s+-c|invoke-(expression|webrequest|restmethod)|\biwr\s|\birm\s|iex\s*\(|net\.webclient|downloadstring|start-process|frombase64string|-enc(odedcommand)?\s|-w(indowstyle)?\s+h(idden)?\b|-nop\b|-ep\s+bypass|-executionpolicy|\$env:|\.(hta|ps1|vbs|bat|cmd)\b)/i;
const FAKE_TAIL = /(robot|captcha|verif|human|cloudflare|ray\s*id)/i;
function looksLikeCommand(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  const n = t.replace(/[\^`"']/g, '').replace(/\s+/g, ' ');
  return COMMAND.test(n) || (/[#✅✔]/.test(t) && FAKE_TAIL.test(t) && t.length > 20);
}

// Tracking tags added to links (Facebook, Google, TikTok, email campaigns).
// They identify you across sites and do nothing for the page.
const TRACKING_PARAMS = /^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|ttclid|twclid|li_fat_id|igshid|igsh|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|yclid|ysclid|oly_anon_id|oly_enc_id|vero_id|wickedid|rb_clickid|s_cid|_openstat|srsltid|sc_cid|epik)$/i;
function cleanUrl(url) {
  let u;
  try { u = new URL(url); } catch (_) { return url; }
  if (!/^https?:$/.test(u.protocol) || !u.search) return url;
  let changed = false;
  for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.test(k)) { u.searchParams.delete(k); changed = true; }
  return changed ? u.href : url;
}

module.exports = { looksLikeCommand, cleanUrl, decidePopup, decideNavigation, decideDownload, site, sameSite, REASONS, RISKY_DOWNLOADS };
