'use strict';
// Known malware, phishing and scam sites. These are stopped as whole pages
// (when you click a link, type the address, or a page redirects you), not
// just as ads inside a page. Pure functions, so they're easy to test.

// Reads hosts files ("0.0.0.0 bad.com"), plain domain lists ("bad.com") and
// ad-block lists ("||bad.com^"). Only whole-site rules are taken; rules for
// one path or with conditions are left to the ad blocker.
function parse(text, into = new Set()) {
  for (let line of String(text).split(/\r?\n/)) {
    line = line.trim();
    if (!line || line[0] === '!' || line[0] === '#' || line[0] === '[' || line.startsWith('@@')) continue;
    let host = null;
    let m;
    if ((m = /^\|\|([a-z0-9.-]+)\^(\$(all|document|doc|important|popup)(,(all|document|doc|important|popup))*)?$/i.exec(line))) host = m[1];
    else if ((m = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+([a-z0-9.-]+)(\s*#.*)?$/i.exec(line))) host = m[1];
    else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(line)) host = line;
    if (!host) continue;
    host = host.toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    if (!host.includes('.') || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host) && /^(0\.0\.0\.0|127\.)/.test(host)) continue;
    into.add(host);
  }
  return into;
}

// "a.b.bad.com" is bad if "bad.com" is listed.
function isBad(set, url) {
  if (!set || !set.size) return false;
  let host;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ''); } catch (_) { return false; }
  if (!host) return false;
  for (let h = host; h.includes('.'); h = h.slice(h.indexOf('.') + 1)) if (set.has(h)) return true;
  return false;
}

module.exports = { parse, isBad };
