# Runs the page script's remote-control navigation in Chrome with a stand-in
# for Electron's messaging, and checks where the highlight goes.
import pathlib, json, sys
from playwright.sync_api import sync_playwright
root = pathlib.Path(__file__).resolve().parents[2]
code = (root / 'src/main/page-preload.js').read_text()
SHIM = """
window.__sent = []; window.__handlers = {};
window.require = () => ({
  ipcRenderer: { on: (ch, fn) => { window.__handlers[ch] = fn; }, send: (ch, d) => window.__sent.push([ch, d]), sendToHost: () => {} },
  contextBridge: { exposeInMainWorld() {} },
});
window.__press = (ch, payload) => { window.__handlers[ch](null, { id: 'x', ...payload }); return window.__sent.at(-1); };
0;
"""
PAGE = """<html><body style="margin:0;font:16px sans-serif">
<div style="display:flex;gap:20px;padding:20px"><a id=home href="#">Home</a><a id=news href="#">News</a><a id=sports href="#">Sports</a></div>
<form id=f onsubmit="event.preventDefault();window.__submitted=document.getElementById('q').value">
<input id=q placeholder="Search videos" style="margin:20px;width:300px"></form>
<div style="display:grid;grid-template-columns:repeat(3,200px);gap:20px;padding:20px">
<a id=v1 href="#" style="height:120px;background:#ccc;display:block">Video 1</a><a id=v2 href="#" style="height:120px;background:#ccc;display:block">Video 2</a><a id=v3 href="#" style="height:120px;background:#ccc;display:block">Video 3</a>
<a id=v4 href="#" style="height:120px;background:#ccc;display:block">Video 4</a><a id=v5 href="#" style="height:120px;background:#ccc;display:block" onclick="window.__clicked='v5'">Video 5</a></div>
<div style="height:2000px"></div><a id=bottom href="#">Far below</a></body></html>"""
ok = True
def check(name, cond):
    global ok
    print(('PASS ' if cond else 'FAIL ') + name); ok = ok and cond
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1280, 'height': 720})
    pg.set_content(PAGE)
    pg.evaluate(SHIM)
    pg.add_script_tag(content='(function(){' + code.replace("'use strict';", '') + '})();')
    focus = lambda: pg.evaluate("document.querySelector('[data-beamline-focus]')?.id")
    pg.evaluate("__press('tv-nav', {dir:'down'})"); check('first press highlights the top-left link', focus() == 'home')
    pg.evaluate("__press('tv-nav', {dir:'right'})"); check('right moves to the next link', focus() == 'news')
    pg.evaluate("__press('tv-nav', {dir:'down'})"); check('down moves to the search box', focus() == 'q')
    r = pg.evaluate("__press('tv-click', {})")
    check('OK on a text box asks the TV for its keyboard', r[1]['result'].get('needText') is True and r[1]['result'].get('label') == 'Search videos')
    pg.evaluate("__press('tv-type', {text:'cats', submit:true})"); check('typing fills the box and submits the form', pg.evaluate("window.__submitted") == 'cats')
    pg.evaluate("__press('tv-nav', {dir:'down'})"); check('down moves into the video grid', focus() == 'v1')
    pg.evaluate("__press('tv-nav', {dir:'down'})"); check('down again goes to the row below', focus() == 'v4')
    pg.evaluate("__press('tv-nav', {dir:'right'})"); check('right in the grid', focus() == 'v5')
    pg.evaluate("__press('tv-click', {})"); check('OK clicks the highlighted link', pg.evaluate("window.__clicked") == 'v5')
    y0 = pg.evaluate("scrollY"); pg.evaluate("__press('tv-scroll', {by:0.85})"); check('fast-forward scrolls down', pg.evaluate("scrollY") > y0)
    pg.screenshot(path='/tmp/nav.png')
    b.close()
sys.exit(0 if ok else 1)
