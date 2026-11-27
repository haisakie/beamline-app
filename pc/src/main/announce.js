'use strict';
// Lets the Beamline TV app find this computer by itself: it answers SSDP
// searches for "urn:beamlineapp:service:pc:1" with the address of the
// TV-link endpoint. No Roku network-control setting is needed for this.
const dgram = require('dgram');
const os = require('os');

const ST = 'urn:beamlineapp:service:pc:1';

function addressFor(remote) {
  const target = remote.split('.').map(Number);
  let fallback = null;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      fallback = fallback || n.address;
      const a = n.address.split('.').map(Number);
      const m = (n.netmask || '255.255.255.0').split('.').map(Number);
      if (a.every((x, i) => (x & m[i]) === (target[i] & m[i]))) return n.address;
    }
  }
  return fallback;
}

function start(linkUrlFor) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', (e) => console.log('announce:', e.message));
  sock.on('message', (buf, rinfo) => {
    const text = buf.toString();
    if (!/^M-SEARCH/i.test(text) || !text.includes(ST)) return;
    const host = addressFor(rinfo.address);
    if (!host) return;
    const reply = Buffer.from(
      'HTTP/1.1 200 OK\r\n' +
      'CACHE-CONTROL: max-age=60\r\n' +
      `ST: ${ST}\r\n` +
      'USN: uuid:beamline-pc::' + ST + '\r\n' +
      `LOCATION: ${linkUrlFor(host)}\r\n` +
      'SERVER: Beamline\r\n\r\n');
    sock.send(reply, rinfo.port, rinfo.address, () => {});
  });
  sock.bind(1900, () => {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) {
        if (n.family !== 'IPv4' || n.internal) continue;
        try { sock.addMembership('239.255.255.250', n.address); } catch (_) { /* adapter without multicast */ }
      }
    }
  });
  return sock;
}

module.exports = { start, ST };
