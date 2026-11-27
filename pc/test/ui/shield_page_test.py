# Runs Shield's in-page code in Chrome and checks the click-trap remover.
import pathlib, sys
from playwright.sync_api import sync_playwright
root = pathlib.Path(__file__).resolve().parents[2]
code = (root / 'src/main/page-preload.js').read_text()
SHIM = """window.__sent=[];window.require=()=>({ipcRenderer:{on(){},send:(c,d)=>window.__sent.push([c,d]),sendToHost(){}},contextBridge:{exposeInMainWorld(){}}});0;"""
PAGE = """<html><body style="margin:0">
<div style="position:relative;width:800px;height:450px;background:#222">
  <button id=play style="position:absolute;left:350px;top:200px" onclick="window.__played=1">Play</button>
</div>
<a id=trap href="https://casino-ads.example/land" style="position:fixed;inset:0;z-index:99999;opacity:0"></a>
</body></html>"""
MODAL = """<html><body style="margin:0"><div id=modal style="position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,.6)">
<button id=ok style="margin:200px" onclick="window.__ok=1">OK</button></div></body></html>"""
ok = True
def check(n, c):
    global ok; print(('PASS ' if c else 'FAIL ') + n); ok = ok and c
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = b.new_page(viewport={'width': 1000, 'height': 700})
    pg.set_content(PAGE); pg.evaluate(SHIM); pg.add_script_tag(content='(function(){' + code.replace("'use strict';", '') + '})();')
    pg.mouse.click(370, 210)
    check('first click removes the invisible click-trap', pg.evaluate("getComputedStyle(document.getElementById('trap')).display") == 'none')
    check('Beamline is told a trap was removed', any(c == 'shield-trap' for c, _ in pg.evaluate('window.__sent')))
    check('the trap link did not open', pg.url.startswith('about:'))
    pg.mouse.click(370, 210)
    check('the next click reaches the real Play button', pg.evaluate('window.__played') == 1)
    check('your clicks are reported (pop-up rules need them)', any(c == 'user-gesture' for c, _ in pg.evaluate('window.__sent')))
    m = b.new_page(viewport={'width': 1000, 'height': 700})
    m.set_content(MODAL); m.evaluate(SHIM); m.add_script_tag(content='(function(){' + code.replace("'use strict';", '') + '})();')
    m.click('#ok')
    check('a normal dialog with a dark backdrop is left alone', m.evaluate('window.__ok') == 1 and m.evaluate("getComputedStyle(document.getElementById('modal')).display") != 'none')
    b.close()
sys.exit(0 if ok else 1)
