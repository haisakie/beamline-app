# Takes screenshots of the interface with a pretend backend (no Electron
# needed). Usage: python3 test/ui/shots.py OUT_DIR
import sys, pathlib
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[2]
out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'shots'); out.mkdir(parents=True, exist_ok=True)
index = (root / 'src/renderer/index.html').as_uri()
start = (root / 'src/renderer/start.html').as_uri()
site = (root / 'test/ui/fake-site.html').as_uri()

MOCK = """
(() => {
  const handlers = {};
  const on = (n) => (fn) => { (handlers[n] = handlers[n] || []).push(fn); return () => {}; };
  window.__emit = (n, d) => (handlers[n] || []).forEach((f) => f(d));
  const tvs = [
    { ip: 'roku:192.168.1.20', type: 'roku', kind: 'Roku', address: '192.168.1.20', name: 'Living Room TV', model: 'TCL Roku TV', caps: { maxHeight: 2160 } },
    { ip: 'dlna:uuid-1', type: 'dlna', kind: 'Smart TV', address: '192.168.1.44', name: 'Samsung 55" QLED', model: 'Samsung QN55Q60', caps: { maxHeight: 1080 } },
    { ip: 'cast:abc', type: 'cast', kind: 'Chromecast', address: '192.168.1.52', name: 'Bedroom TV', model: 'Google TV Streamer', caps: { maxHeight: 2160 } },
  ];
  window.beamline = {
    pagePreload: '', startPage: '%START%', platform: 'win32', onShortcut: on('shortcut'), installUpdate: async () => {}, getSession: async () => ({ session: null }), saveSession() {}, tabActivated() {}, browseOnTv: async () => true, updateTvApp: async () => ({ version: '0.6.4' }), onTvAppOutdated: on('tv-app-outdated'), onShieldUpdate: on('shield-update'), onRedirectBlocked: on('redirect-blocked'), shieldAllow: async () => true, vpnState: async () => ({ status: 'off', mode: 'traffic', available: true }), vpnConnect: async () => ({ status: 'on', mode: 'traffic', detail: 'Browsing goes through Cloudflare WARP.', country: 'US', colo: 'EWR' }), vpnDisconnect: async () => ({ status: 'off', mode: 'traffic' }), vpnMode: async (m) => ({ status: 'off', mode: m }), onVpnState: on('vpn-state'), shieldToggle: async () => true,
    copyTvLog: async () => 'log', appVersion: async () => '0.8.3', checkUpdate: async () => null, fixFirewall: async () => 'added', onTvBlocked: on('tv-blocked'), shieldState: async () => ({ site: 'films.example', off: false, counts: { ads: 41, popups: 6, redirects: 2, traps: 1, downloads: 1 }, log: [
      { url: 'https://casino-ads.example/land', reason: 'a pop-under (not the link you clicked)' },
      { url: 'https://prize-winner.example/claim', reason: "a redirect you didn't click" },
      { url: 'https://cdn.example/FlashUpdate.exe', reason: "a program download you didn't start" } ] }), onUpdateAvailable: on('update-available'), onUpdateProgress: on('update-progress'),
    findTvs: async () => ({ tvs, lastTv: 'roku:192.168.1.20' }),
    addTv: async (ip) => ({ ip, name: ip }),
    sendToTv: async () => ({ mode: 'relay', label: '1080p, 30 fps, H.264' }),
    tvCommand: async () => {}, typeOnTv: async () => {}, powerOn: async () => {},
    tabNavigated() {}, tabClosed() {}, videoPlaying() {},
    onVideoFound: on('video-found'), onBlockedCount: on('blocked-count'), onOpenTab: on('open-tab'),
    onTvStatus: on('tv-status'), onTvSent: on('tv-sent'), onTvQuality: on('tv-quality'), onNotice: on('notice'),
  };
  // Stand-in for Electron's <webview>: an iframe with the same methods.
  const make = document.createElement.bind(document);
  let n = 100;
  document.createElement = (tag, ...a) => {
    if (String(tag).toLowerCase() !== 'webview') return make(tag, ...a);
    const f = make('iframe'); const id = n++;
    f.style.border = '0';
    Object.assign(f, { getWebContentsId: () => id, loadURL: (u) => { f.src = u; }, canGoBack: () => false, canGoForward: () => false,
      isLoading: () => false, reload() {}, stop() {}, goBack() {}, goForward() {}, focus() {} });
    f.__id = id;
    return f;
  };
})();
""".replace('%START%', start)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--allow-file-access-from-files'])
    pg = b.new_page(viewport={'width': 1360, 'height': 820}, device_scale_factor=2)
    pg.add_init_script(MOCK)
    pg.goto(index); pg.wait_for_timeout(800)
    # Continue watching on the start page, with pretend history.
    import base64
    thumbs = []
    for a, c in [('#7b4fc0', '#2b1c55'), ('#c0644f', '#3a1a24'), ('#3f8fc0', '#132a45'), ('#4fc09a', '#12322d')]:
        tp = b.new_page(viewport={'width': 640, 'height': 360})
        tp.set_content(f'<body style="margin:0;height:360px;background:radial-gradient(120% 90% at 72% 18%,{a} 0%,{c} 42%,#0d0b1a 80%)"></body>')
        thumbs.append('data:image/png;base64,' + base64.b64encode(tp.screenshot()).decode()); tp.close()
    items = [
      {'id': '1', 'url': 'https://films.example/watch/northern-lights', 'title': 'Northern Lights, in 4K', 'site': 'films.example', 'thumb': thumbs[0], 'position': 1874, 'duration': 5520},
      {'id': '2', 'url': 'https://example.tv/live/match', 'title': 'City at Night, a timelapse', 'site': 'example.tv', 'thumb': thumbs[1], 'position': 3302, 'duration': 6900},
      {'id': '3', 'url': 'https://docs.example/rivers', 'title': 'Ocean Life, episode 3', 'site': 'docs.example', 'thumb': thumbs[2], 'position': 610, 'duration': 2700},
      {'id': '4', 'url': 'https://shorts.example/night', 'title': 'Forest Walk', 'site': 'shorts.example', 'thumb': thumbs[3], 'position': 95, 'duration': 840},
    ]
    fr = [f for f in pg.frames if f.url.endswith('start.html')][0]
    fr.evaluate("(items) => { window.beamlineStart = { recent: async () => items, remove: async () => true, open() {} }; render(); }", items)
    pg.wait_for_timeout(400)
    pg.screenshot(path=str(out / 'start.png'))

    # A video page: video found, sent to the TV, playing.
    pg.evaluate("""(site) => {
      const f = document.querySelector('#views iframe'); f.src = site;
      f.dispatchEvent(Object.assign(new Event('did-navigate'), { url: 'https://films.example/watch/northern-lights' }));
      f.dispatchEvent(Object.assign(new Event('page-title-updated'), { title: 'Northern Lights, in 4K' }));
      __emit('blocked-count', { tabId: f.__id, count: 23 });
      __emit('video-found', { tabId: f.__id, kind: 'hls', label: '1080p, 30 fps, H.264' });
    }""", site)
    pg.wait_for_timeout(1200)
    pg.screenshot(path=str(out / 'found.png'))
    pg.click('#send'); pg.wait_for_timeout(300)
    pg.evaluate("""() => __emit('tv-status', { ip: 'roku:192.168.1.20', state: 'playing', position: 1874, duration: 5520 })""")
    pg.wait_for_timeout(300)
    pg.screenshot(path=str(out / 'playing.png'))
    pg.click('#tvButton'); pg.wait_for_timeout(400)
    pg.screenshot(path=str(out / 'tvs.png'))
    pg.keyboard.press('Escape')
    pg.evaluate("() => __emit('redirect-blocked', { tabId: document.querySelector('#views iframe').__id, url: 'https://prize-winner.example/claim', site: 'prize-winner.example' })")
    pg.click('#shield'); pg.wait_for_timeout(400)
    pg.screenshot(path=str(out / 'shield.png'))
    pg.keyboard.press('Escape'); pg.click('#vpnBtn'); pg.wait_for_timeout(300)
    pg.screenshot(path=str(out / 'vpn-off.png'))
    pg.click('#vpnToggle'); pg.wait_for_timeout(400)
    pg.screenshot(path=str(out / 'vpn-on.png'))
    pg.keyboard.press('Escape')
    pg.evaluate("() => __emit('tv-blocked', { ip: 'roku:192.168.1.20', name: 'Living Room TV' })")
    pg.evaluate("() => __emit('update-progress', 0.42)")
    pg.wait_for_timeout(200)
    pg.screenshot(path=str(out / 'firewall.png'))
    b.close()
print('saved to', out)
