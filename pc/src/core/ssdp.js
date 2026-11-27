'use strict';
// SSDP: how Rokus and DLNA smart TVs announce themselves on a home network.
const dgram = require('dgram');

const ADDR = '239.255.255.250';
const PORT = 1900;

function parseResponse(text) {
  const headers = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return headers;
}

function localAddresses() {
  const out = [];
  for (const list of Object.values(require('os').networkInterfaces())) {
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address);
  }
  return out;
}

// Ask the network for devices of one or more types; resolves with the
// headers of every answer, one per LOCATION. Searches from every network
// adapter, so PCs with a VPN or virtual adapters still find their TVs.
function search(targets, { timeoutMs = 2500 } = {}) {
  const sts = Array.isArray(targets) ? targets : [targets];
  const found = new Map();
  const sockets = [];
  const open = (bindAddr) => new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sockets.push(sock);
    sock.on('message', (buf, rinfo) => {
      const h = parseResponse(buf.toString());
      if (!h.location) return;
      h.address = rinfo.address;
      found.set(h.location + '|' + (h.st || ''), h);
    });
    sock.on('error', () => resolve());
    sock.bind({ address: bindAddr, port: 0 }, () => {
      try {
        sock.setBroadcast(true);
        sock.setMulticastTTL(2);
        if (bindAddr) sock.setMulticastInterface(bindAddr);
      } catch (_) { /* ignore */ }
      const send = () => {
        for (const st of sts) {
          const msg = Buffer.from(
            'M-SEARCH * HTTP/1.1\r\n' +
            `HOST: ${ADDR}:${PORT}\r\n` +
            'MAN: "ssdp:discover"\r\n' +
            `ST: ${st}\r\n` +
            'MX: 2\r\n\r\n');
          try { sock.send(msg, PORT, ADDR, () => {}); } catch (_) { /* closed */ }
        }
      };
      send(); setTimeout(send, 400); setTimeout(send, 1200);
      resolve();
    });
  });
  const addrs = localAddresses();
  return Promise.all((addrs.length ? addrs : [undefined]).map(open)).then(() => new Promise((resolve) => {
    setTimeout(() => {
      for (const s of sockets) { try { s.close(); } catch (_) { /* */ } }
      resolve([...found.values()]);
    }, timeoutMs);
  }));
}

module.exports = { search, parseResponse };
