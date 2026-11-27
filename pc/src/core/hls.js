'use strict';
// HLS playlist helpers: detect master playlists, list variants, lock to the
// best variant a TV can decode, and rewrite absolute URIs so they go through
// the relay. Relative URIs are left alone: the relay URL scheme mirrors the
// upstream path, so the TV resolves them to the right relay URL by itself.

function isPlaylistText(text) {
  return typeof text === 'string' && text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U');
}

function isMaster(text) {
  return /#EXT-X-STREAM-INF/i.test(text);
}

// Parse an attribute list such as BANDWIDTH=1,RESOLUTION=1920x1080,CODECS="a,b"
function parseAttrs(str) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  let m;
  while ((m = re.exec(str))) {
    let v = m[2];
    if (v.startsWith('"')) v = v.slice(1, -1);
    out[m[1].toUpperCase()] = v;
  }
  return out;
}

function codecFamily(codecs) {
  const c = (codecs || '').toLowerCase();
  if (/(hvc1|hev1|dvh1|dvhe)/.test(c)) return 'hevc';
  if (/av01/.test(c)) return 'av1';
  if (/vp09|vp9/.test(c)) return 'vp9';
  if (/(avc1|avc3)/.test(c)) return 'h264';
  return c ? 'other' : 'unknown';
}

// Returns [{index, lineIndex, uriLineIndex, bandwidth, width, height, fps, codecs, family, uri}]
function listVariants(text) {
  const lines = text.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#EXT-X-STREAM-INF:/i.test(line)) {
      const a = parseAttrs(line.slice(line.indexOf(':') + 1));
      let j = i + 1;
      while (j < lines.length && (lines[j].trim() === '' || lines[j].startsWith('#'))) j++;
      const [w, h] = (a.RESOLUTION || '0x0').split('x').map(Number);
      variants.push({
        index: variants.length,
        lineIndex: i,
        uriLineIndex: j,
        bandwidth: Number(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH || 0),
        peak: Number(a.BANDWIDTH || 0),
        width: w || 0,
        height: h || 0,
        fps: Number(a['FRAME-RATE'] || 0),
        codecs: a.CODECS || '',
        family: codecFamily(a.CODECS),
        hdr: /PQ|HLG/i.test(a['VIDEO-RANGE'] || ''),
        uri: (lines[j] || '').trim(),
      });
    }
  }
  return variants;
}

// caps: {maxHeight, hevc, av1, vp9, hdr}
function canPlay(v, caps = {}) {
  const maxH = caps.maxHeight || 1080;
  if (v.height && v.height > maxH) return false;
  if (v.family === 'hevc' && !caps.hevc) return false;
  if (v.family === 'av1' && !caps.av1) return false;
  if (v.family === 'vp9' && !caps.vp9) return false;
  if (v.hdr && caps.hdr === false) return false;
  return true;
}

function pickBest(variants, caps) {
  const ok = variants.filter((v) => canPlay(v, caps));
  const pool = ok.length ? ok : variants; // never return nothing
  return pool.slice().sort((a, b) =>
    (b.height - a.height) || (b.fps - a.fps) || (b.bandwidth - a.bandwidth))[0];
}

// Keep only the chosen variant in a master playlist (EXT-X-MEDIA audio and
// subtitle renditions stay, so languages and captions still work).
function lockToVariant(text, chosen) {
  const lines = text.split(/\r?\n/);
  const drop = new Set();
  for (const v of listVariants(text)) {
    if (v.lineIndex === chosen.lineIndex) continue;
    drop.add(v.lineIndex);
    drop.add(v.uriLineIndex);
  }
  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

// Rewrite absolute http(s) URIs (whole lines and URI="..." attributes).
function rewriteAbsolute(text, toRelay) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      if (!line.startsWith('#')) {
        const t = line.trim();
        return /^https?:\/\//i.test(t) ? toRelay(t) : line;
      }
      return line.replace(/URI="(https?:\/\/[^"]+)"/gi, (_, u) => `URI="${toRelay(u)}"`);
    })
    .join('\n');
}

// Segment URIs of a media playlist, resolved against its URL (for prefetch).
function segmentUrls(text, baseUrl) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    try { out.push(new URL(t, baseUrl).href); } catch (_) { /* skip */ }
  }
  return out;
}

function describeVariant(v) {
  if (!v) return '';
  const parts = [];
  if (v.height) parts.push(`${v.height}p`);
  if (v.fps) parts.push(`${Math.round(v.fps)} fps`);
  const fam = { hevc: 'HEVC', h264: 'H.264', av1: 'AV1', vp9: 'VP9' }[v.family];
  if (fam) parts.push(fam);
  if (v.hdr) parts.push('HDR');
  return parts.join(' · ');
}

module.exports = {
  isPlaylistText, isMaster, parseAttrs, listVariants, canPlay, pickBest,
  lockToVariant, rewriteAbsolute, segmentUrls, describeVariant, codecFamily,
};
