'use strict';
// Listens to a Roku's developer log (port 8085, developer mode only) and
// keeps the most recent lines, so "Copy TV log" can show what the Beamline
// TV app did, including any error and the line it happened on.
const net = require('net');

class RokuLog {
  constructor(ip, { port = 8085, maxLines = 400 } = {}) {
    this.ip = ip; this.port = port; this.max = maxLines;
    this.lines = []; this.partial = ''; this.sock = null; this.closed = false; this.connected = false;
  }

  start() {
    if (this.sock || this.closed) return this;
    const s = net.connect(this.port, this.ip);
    this.sock = s;
    s.setEncoding('utf8');
    s.on('connect', () => { this.connected = true; });
    s.on('data', (d) => this._add(d));
    s.on('error', () => { /* not in developer mode, or busy */ });
    s.on('close', () => {
      this.sock = null; this.connected = false;
      if (!this.closed) setTimeout(() => this.start(), 5000); // the TV restarted the app or slept
    });
    return this;
  }

  _add(text) {
    const parts = (this.partial + text.replace(/\r/g, '')).split('\n');
    this.partial = parts.pop();
    for (const line of parts) {
      this.lines.push(`${new Date().toISOString().slice(11, 19)}  ${line}`);
    }
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  text() {
    const head = `Beamline TV log from ${this.ip} (${this.connected ? 'connected' : 'not connected: is developer mode on?'})`;
    return [head, ...this.lines, this.partial].filter(Boolean).join('\n');
  }

  // Did the TV app crash recently? Roku prints "BrightScript Micro Debugger"
  // or "Runtime Error" with the file and line.
  lastError() {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      if (/Runtime Error|BrightScript Micro Debugger|Syntax Error|compile error|Backtrace/i.test(this.lines[i])) {
        return this.lines.slice(Math.max(0, i - 2), i + 8).join('\n');
      }
    }
    return '';
  }

  stop() { this.closed = true; if (this.sock) this.sock.destroy(); }
}

module.exports = { RokuLog };
