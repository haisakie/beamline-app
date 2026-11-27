'use strict';
// Beamline's VPN, modelled on Cloudflare's own WARP app:
//   Traffic and DNS: everything the browser loads goes through Cloudflare WARP
//   DNS only:        website lookups go privately to 1.1.1.1; traffic is direct
// Only the browser uses it, not the rest of the computer. If WARP drops
// while on, a kill switch stops pages loading instead of leaking.

const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { app, safeStorage } = require('electron');
const warp = require('../core/warp');

// Cloudflare's malware-blocking resolver (1.1.1.2), with Quad9 (which also
// blocks malware) as the backup. Used all the time, VPN or not.
const DOH = ['https://security.cloudflare-dns.com/dns-query', 'https://dns.quad9.net/dns-query'];
const SAFE_DNS = () => app.configureHostResolver({ secureDnsMode: 'automatic', secureDnsServers: DOH });
const DEAD_PROXY = 'socks5://127.0.0.1:9'; // the kill switch: nowhere to go

function wireproxyPath() {
  const exe = process.platform === 'win32' ? 'wireproxy.exe' : 'wireproxy';
  const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'bin'), path.join(__dirname, '..', '..', 'resources', 'bin')].filter(Boolean);
  for (const d of dirs) { const p = path.join(d, exe); if (fs.existsSync(p)) return p; }
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

function waitForPort(port, ms = 8000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', () => { s.destroy(); if (Date.now() > until) reject(new Error('WARP did not start.')); else setTimeout(tryOnce, 250); });
    };
    tryOnce();
  });
}

function create({ ses, store, saveStore, onChange }) {
  let state = { status: 'off', mode: (store.vpn && store.vpn.mode) || 'traffic', detail: '' };
  let child = null;
  let wanted = false;

  const set = (patch) => { state = { ...state, ...patch }; onChange(state); };

  function loadAccount() {
    try { return store.warp ? JSON.parse(safeStorage.decryptString(Buffer.from(store.warp, 'base64'))) : null; } catch (_) { return null; }
  }
  function saveAccount(acc) {
    if (!safeStorage.isEncryptionAvailable()) return;
    store.warp = safeStorage.encryptString(JSON.stringify(acc)).toString('base64');
    saveStore();
  }

  async function trace() {
    const r = await ses.fetch('https://www.cloudflare.com/cdn-cgi/trace', { cache: 'no-store' });
    return warp.parseTrace(await r.text());
  }

  async function startTraffic() {
    const bin = wireproxyPath();
    if (!bin) throw new Error('The full VPN is paused while we check a security alert. DNS only mode still works.');
    let account = loadAccount();
    if (!account) { set({ detail: 'Setting up WARP' }); account = await warp.register(); saveAccount(account); }
    const port = await freePort();
    const conf = path.join(app.getPath('userData'), 'warp.conf');
    fs.writeFileSync(conf, warp.wireproxyConfig(account, port), { mode: 0o600 });
    child = spawn(bin, ['-c', conf], { stdio: 'ignore', windowsHide: true });
    const thisChild = child;
    child.on('exit', () => {
      if (child !== thisChild) return;
      child = null;
      if (wanted && state.mode === 'traffic') {
        // Kill switch: WARP dropped while on, so pages stop loading rather
        // than quietly using your real address.
        ses.setProxy({ proxyRules: DEAD_PROXY });
        set({ status: 'blocked', detail: 'WARP disconnected. Pages are paused so your real address stays hidden.' });
      }
    });
    try { await waitForPort(port); } finally { try { fs.unlinkSync(conf); } catch (_) { /* */ } }
    await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<local>;10.0.0.0/8;172.16.0.0/12;192.168.0.0/16;169.254.0.0/16' });
    await ses.closeAllConnections();
    const t = await trace();
    if (!t.warp) throw new Error('Connected, but Cloudflare does not see WARP. Try again.');
    return t;
  }

  async function connect(mode = state.mode) {
    wanted = true;
    set({ status: 'connecting', mode, detail: '' });
    store.vpn = { on: true, mode }; saveStore();
    try {
      await stopChild();
      if (mode === 'dns') {
        await ses.setProxy({ mode: 'direct' });
        app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: DOH });
        await ses.closeAllConnections();
        set({ status: 'on', detail: 'Website lookups go privately to Cloudflare, which also blocks malware sites.', country: '' });
      } else {
        app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: DOH });
        const t = await startTraffic();
        set({ status: 'on', detail: 'Browsing goes through Cloudflare WARP.', country: t.country, colo: t.colo });
      }
    } catch (err) {
      wanted = false;
      await stopChild();
      await ses.setProxy({ mode: 'direct' });
      set({ status: 'error', detail: err.message });
      store.vpn = { on: false, mode }; saveStore();
    }
    return state;
  }

  function stopChild() {
    return new Promise((resolve) => {
      if (!child) return resolve();
      const c = child; child = null;
      c.once('exit', () => resolve());
      try { c.kill(); } catch (_) { resolve(); }
      setTimeout(resolve, 1500);
    });
  }

  async function disconnect() {
    wanted = false;
    await stopChild();
    await ses.setProxy({ mode: 'direct' });
    SAFE_DNS();
    await ses.closeAllConnections();
    store.vpn = { on: false, mode: state.mode }; saveStore();
    set({ status: 'off', detail: '', country: '' });
    return state;
  }

  return {
    get state() { return state; },
    get carriesTraffic() { return state.status === 'on' && state.mode === 'traffic'; },
    available: () => !!wireproxyPath(),
    connect,
    disconnect,
    setMode: (mode) => (state.status === 'on' || state.status === 'connecting' ? connect(mode) : (set({ mode }), store.vpn = { on: false, mode }, saveStore(), state)),
    resume: () => (store.vpn && store.vpn.on ? connect(store.vpn.mode) : null),
    shutdown: () => { wanted = false; return stopChild(); },
  };
}

module.exports = { create, wireproxyPath, safeDns: SAFE_DNS };
