'use strict';
// Loads PeerJS (bundled next to this page in the phone app, from
// node_modules in the PC app), then Watch Together itself.
(function () {
  function add(src, next, fallback) {
    const s = document.createElement('script');
    s.src = src;
    s.onload = next;
    s.onerror = fallback || next;
    document.head.appendChild(s);
  }
  const go = () => add('watch.js');
  add('peerjs.min.js', go, () => add('../../../node_modules/peerjs/dist/peerjs.min.js', go));
})();
