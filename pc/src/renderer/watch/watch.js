'use strict';
// Beamline Watch Together. The same page runs in the PC app (inside the
// browser window) and the phone app (as a page of the built-in extension).
//
// Two ways to watch together:
//  - Sync: everyone opens the same video; play, pause and seeking are shared,
//    and players that drift more than ~1 s apart are pulled back in line.
//  - Share: one person sends what they're playing as a live stream (PC only:
//    it captures just the video from the tab, with its sound).
// People connect directly (WebRTC). PeerJS's free public server is only used
// to find each other from the room code.
(() => {
  const $ = (id) => document.getElementById(id);
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }] };
  const PREFIX = 'beamline-room-';
  const WORDS = ['MOON', 'STAR', 'COMET', 'NOVA', 'ORBIT', 'LUNA', 'SUN', 'SKY', 'WAVE', 'CORAL', 'MAPLE', 'CEDAR', 'PEACH', 'MANGO', 'OLIVE', 'PEARL', 'RUBY', 'JADE', 'EMBER', 'FROST', 'CLOUD', 'RIVER', 'DUNE', 'BLOOM'];
  const REACTIONS = ['😂', '❤️', '😮', '😭', '🔥', '👏'];
  const DRIFT = 1.2;        // seconds apart before a player is pulled back
  const TICK = 500;

  // ---------------------------------------------------------------- platform bridge
  const platform = (() => {
    let n = 0;
    const waiting = new Map();
    const handlers = {};
    function onReply(m) {
      if (m && m.reply != null && waiting.has(m.reply)) { waiting.get(m.reply)(m.value); waiting.delete(m.reply); }
      else if (m && m.event && handlers[m.event]) handlers[m.event](m.data);
    }
    let post;
    const isPhone = typeof browser !== 'undefined' && browser.runtime && browser.runtime.connectNative;
    if (isPhone) {
      const port = browser.runtime.connectNative('beamline-watch');
      port.onMessage.addListener(onReply);
      post = (m) => port.postMessage(m);
    } else {
      window.addEventListener('message', (e) => { if (e.source === window.parent) onReply(e.data); });
      post = (m) => window.parent.postMessage(Object.assign({ beamlineWatch: true }, m), '*');
    }
    const ask = (type, data) => new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      post({ id, type, data });
      setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); resolve(null); } }, 5000);
    });
    return {
      kind: isPhone ? 'phone' : 'pc',
      canShare: !isPhone && !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && window.MediaStreamTrackProcessor),
      state: () => ask('state'),                 // { ready, paused, t, duration, title, url, tv }
      command: (op, t) => ask('cmd', { op, t }),
      shareRect: () => ask('share'),             // where the video is in the tab
      rect: () => ask('rect'),
      layout: (mode) => ask('layout', mode),     // 'panel' | 'full' | 'hidden'
      tvs: () => ask('tvs'),                     // PC: { tvs: [{ id, name }], current }
      liveStart: (data) => ask('live-start', data),
      liveChunk: (buf) => post({ id: 0, type: 'live-chunk', data: buf }),
      liveState: () => ask('live-state'),
      liveStop: () => ask('live-stop'),
      room: (state) => post({ id: 0, type: 'room', data: state }),   // mirrored to your TVs
      tvMessage: (m) => post({ id: 0, type: 'tvmsg', data: m }),
      notify: (text) => ask('notify', text),
      on: (event, fn) => { handlers[event] = fn; },
    };
  })();

  // ---------------------------------------------------------------- state
  let peer = null;
  let isHost = false;
  let code = '';
  const conns = new Map();      // peerId -> DataConnection (host: every guest; guest: just the host)
  const people = new Map();     // peerId -> { name }
  const rtt = new Map();        // peerId -> ms
  let myName = '';
  let shown = 'hidden';
  let leader = null;            // whose player the others follow
  let local = null;             // my player, last reading
  let localAt = 0;
  let quietUntil = 0;           // ignore my player's changes we caused ourselves
  let lastBeat = 0;
  let lastRemote = null;        // leader's last heartbeat
  let shareOut = null;          // { stream, stop, calls }
  let shareIn = null;           // { call, by }
  let tick = null;
  const chatLog = [];            // last messages, for TVs showing the room

  try { myName = localStorage.getItem('beamline-name') || ''; } catch (_) { /* storage off */ }
  $('name').value = myName;

  // ---------------------------------------------------------------- lobby
  function lobbyError(text) { $('lobbyError').textContent = text; $('lobbyError').hidden = !text; }
  function saveName() {
    myName = $('name').value.trim().slice(0, 24) || (platform.kind === 'phone' ? 'Phone' : 'Friend');
    try { localStorage.setItem('beamline-name', myName); } catch (_) { /* storage off */ }
  }
  const newCode = () => `${WORDS[Math.floor(Math.random() * WORDS.length)]}-${10 + Math.floor(Math.random() * 90)}`;
  const tidyCode = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]+)(\d+)$/, '$1-$2');

  function noPeerJs() {
    if (window.Peer) return false;
    lobbyError("Watch Together couldn't load. Check your internet connection and try again.");
    return true;
  }

  $('create').addEventListener('click', () => {
    if (noPeerJs()) return;
    saveName(); lobbyError('');
    startHost(newCode(), 0);
  });

  function startHost(c, tries) {
    isHost = true;
    code = c;
    peer = new Peer(PREFIX + c.toLowerCase(), { config: ICE, debug: 0 });
    peer.on('open', () => enterRoom());
    peer.on('connection', (conn) => wire(conn));
    peer.on('call', answerCall);
    peer.on('error', (err) => {
      if (err.type === 'unavailable-id' && tries < 4) { peer.destroy(); startHost(newCode(), tries + 1); return; }
      roomTrouble(err);
    });
    peer.on('disconnected', () => { if (peer && !peer.destroyed) setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 2000); });
  }

  $('joinForm').addEventListener('submit', (e) => { e.preventDefault(); joinRoom($('joinCode').value); });

  function joinRoom(raw) {
    if (noPeerJs()) return;
    const c = tidyCode(raw);
    if (!/^[A-Z]+-\d+$/.test(c)) { lobbyError('Type the code they gave you, like MOON-42.'); return; }
    saveName(); lobbyError('');
    isHost = false;
    code = c;
    peer = new Peer(undefined, { config: ICE, debug: 0 });
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + c.toLowerCase(), { reliable: true, metadata: { name: myName } });
      wire(conn);
      conn.on('open', () => enterRoom());
    });
    peer.on('call', answerCall);
    peer.on('error', (err) => {
      if (err.type === 'peer-unavailable') { lobbyError(`No room called ${c}. Check the code, and that their Watch Together is still open.`); leave(true); return; }
      roomTrouble(err);
    });
  }

  function roomTrouble(err) {
    const t = err && err.type;
    const text = t === 'network' || t === 'server-error' || t === 'socket-error'
      ? "Couldn't reach the matchmaking server. Check your internet connection."
      : t === 'browser-incompatible' ? "This device can't make direct connections."
        : `Something went wrong (${t || 'unknown'}). Try again.`;
    if (!$('room').hidden) note(text); else { lobbyError(text); leave(true); }
  }

  $('closeLobby').addEventListener('click', () => show('hidden'));

  // ---------------------------------------------------------------- connections
  function wire(conn) {
    conn.on('open', () => {
      conns.set(conn.peer, conn);
      people.set(conn.peer, { name: (conn.metadata && conn.metadata.name) || 'Friend' });
      send({ type: 'hello', name: myName, kind: platform.kind }, conn);
      if (isHost) {
        roster();
        note(`${people.get(conn.peer).name} joined`);
        if (shareOut) callPeer(conn.peer);
        if (local && local.ready) send({ type: 'beat', paused: local.paused, t: estimate(), title: local.title, leader: leader || peer.id }, conn);
      }
      renderPeople();
    });
    conn.on('data', (m) => receive(m, conn));
    conn.on('close', () => gone(conn.peer));
    conn.on('error', () => gone(conn.peer));
  }

  function gone(id) {
    if (!conns.has(id)) return;
    const name = (people.get(id) || {}).name || 'Someone';
    conns.delete(id); people.delete(id); rtt.delete(id);
    if (shareIn && shareIn.from === id) stopWatchingStream();
    if (leader === id) leader = null;
    note(isHost ? `${name} left` : `${name} closed the room`);
    if (isHost) roster();
    renderPeople();
  }

  // Host relays everything so everyone hears everyone.
  function send(m, only) {
    m.from = m.from || (peer && peer.id);
    m.fromName = m.fromName || myName;
    for (const [id, c] of conns) if ((!only || c === only) && c.open && id !== m.relayExcept) c.send(m);
  }

  function roster() {
    const list = [{ id: peer.id, name: myName }, ...[...people].map(([id, p]) => ({ id, name: p.name }))];
    send({ type: 'roster', people: list });
  }

  function receive(m, conn) {
    if (!m || typeof m !== 'object') return;
    if (isHost && ['cmd', 'chat', 'react', 'share', 'beat'].includes(m.type)) send(Object.assign({}, m, { relayExcept: conn.peer }));
    switch (m.type) {
      case 'hello': if (people.has(conn.peer)) people.get(conn.peer).name = m.name || 'Friend'; renderPeople(); break;
      case 'roster':
        if (!isHost) {
          people.clear();
          for (const p of m.people) if (p.id !== peer.id) people.set(p.id, { name: p.name });
          renderPeople();
        }
        break;
      case 'ping': conn.send({ type: 'pong', s: m.s }); break;
      case 'pong': rtt.set(conn.peer, Date.now() - m.s); break;
      case 'cmd': applyCommand(m); break;
      case 'beat': onBeat(m); break;
      case 'chat':
        addMessage(m.fromName, m.text, false);
        platform.tvMessage({ name: m.fromName, text: m.text });
        if (shown === 'hidden') platform.notify(`${m.fromName}: ${m.text}`);
        break;
      case 'react':
        float(m.emoji);
        platform.tvMessage({ name: m.fromName, emoji: m.emoji });
        if (shown === 'hidden') platform.notify(`${m.fromName} ${m.emoji}`);
        break;
      case 'share': if (!m.on && shareIn && shareIn.from === m.from) stopWatchingStream(); else if (m.on) note(`${m.fromName} is sharing their video`); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- sync
  const latency = () => {
    const values = [...rtt.values()];
    return values.length ? Math.min(...values) / 2000 : 0.08;
  };
  // Where my player is right now, counting time since the last reading.
  const estimate = () => (local ? local.t + (local.paused ? 0 : (Date.now() - localAt) / 1000) : 0);

  function shareAction(op, t) {
    leader = peer.id;
    send({ type: 'cmd', op, t, title: local && local.title });
  }

  async function applyCommand(m) {
    leader = m.from;
    quietUntil = Date.now() + 2500;
    const ahead = m.op === 'pause' ? 0 : latency();
    const target = (Number(m.t) || 0) + ahead;
    if (m.op === 'seek' || Math.abs(estimate() - target) > DRIFT) await platform.command('seek', target);
    if (m.op === 'play') await platform.command('play');
    if (m.op === 'pause') await platform.command('pause');
    // Their player is now exactly here: compare against this, not an older heartbeat.
    lastRemote = { at: Date.now(), t: target, paused: m.op === 'pause' ? true : m.op === 'play' ? false : !!(lastRemote && lastRemote.paused), fromName: m.fromName };
    const who = m.fromName || 'They';
    flash(m.op === 'pause' ? `${who} paused` : m.op === 'play' ? `${who} pressed play` : `${who} skipped to ${clock(target)}`);
  }

  async function onBeat(m) {
    lastRemote = Object.assign({ at: Date.now() }, m);
    if (m.leader) leader = m.leader;
    if (leader === (peer && peer.id) || !local || !local.ready || shareIn || Date.now() < quietUntil) return;
    const target = m.t + (m.paused ? 0 : latency());
    if (m.paused !== local.paused) {
      quietUntil = Date.now() + 2500;
      if (Math.abs(estimate() - target) > DRIFT) await platform.command('seek', target);
      await platform.command(m.paused ? 'pause' : 'play');
    } else if (Math.abs(estimate() - target) > DRIFT) {
      quietUntil = Date.now() + 2500;
      await platform.command('seek', target);
    }
  }

  async function loop() {
    if (!peer || peer.destroyed) return;
    const s = await platform.state();
    const now = Date.now();
    if (!s || !s.ready) { local = s && Object.assign({ ready: false }, s); localAt = now; renderSync(); return; }
    const prev = local && local.ready ? local : null;
    const prevAt = localAt;
    local = s; localAt = now;

    // Something changed on my side that we didn't cause: tell everyone.
    if (prev && now > quietUntil && !shareIn && conns.size) {
      if (s.paused !== prev.paused) shareAction(s.paused ? 'pause' : 'play', s.t);
      else {
        const expected = prev.t + (prev.paused ? 0 : (now - prevAt) / 1000);
        if (Math.abs(s.t - expected) > 2.5) shareAction('seek', s.t);
      }
    }
    if (!leader && conns.size) leader = isHost ? peer.id : null;
    if (leader === peer.id && now - lastBeat > 2000 && conns.size) {
      lastBeat = now;
      send({ type: 'beat', paused: s.paused, t: s.t, title: s.title, leader: peer.id });
    }
    renderSync();
  }

  function pingAll() { for (const c of conns.values()) if (c.open) c.send({ type: 'ping', s: Date.now() }); }

  // Buttons in the panel control everyone.
  $('playAll').addEventListener('click', async () => {
    if (!local || !local.ready) return;
    const op = local.paused ? 'play' : 'pause';
    quietUntil = Date.now() + 1500;
    await platform.command(op);
    shareAction(op, estimate());
  });
  for (const [id, by] of [['back10', -10], ['fwd10', 10]]) {
    $(id).addEventListener('click', async () => {
      if (!local || !local.ready) return;
      const t = Math.max(0, estimate() + by);
      quietUntil = Date.now() + 1500;
      await platform.command('seek', t);
      shareAction('seek', t);
    });
  }

  // ---------------------------------------------------------------- share a stream (PC)
  async function startSharing() {
    const rect0 = await platform.shareRect();
    if (!rect0) { note('Play the video on this page first, then share.'); return; }
    let rect = rect0;
    let raw;
    try {
      raw = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
    } catch (_) { note("Couldn't capture this tab."); return; }
    const [vt] = raw.getVideoTracks();
    const audio = raw.getAudioTracks();

    // Send only the video: crop every frame of the tab capture to where the player is.
    const processor = new MediaStreamTrackProcessor({ track: vt });
    const generator = new MediaStreamTrackGenerator({ kind: 'video' });
    const even = (n) => Math.max(0, Math.floor(n / 2) * 2);
    processor.readable.pipeThrough(new TransformStream({
      transform(frame, ctl) {
        const scale = frame.displayWidth / (rect.vw || frame.displayWidth);
        const x = even(rect.x * scale);
        const y = even(rect.y * scale);
        const w = even(Math.min(rect.w * scale, frame.displayWidth - x));
        const h = even(Math.min(rect.h * scale, frame.displayHeight - y));
        if (w < 64 || h < 64) { ctl.enqueue(frame); return; }
        try {
          const cropped = new VideoFrame(frame, { visibleRect: { x, y, width: w, height: h } });
          frame.close();
          ctl.enqueue(cropped);
        } catch (_) { ctl.enqueue(frame); }
      },
    })).pipeTo(generator.writable).catch(() => {});
    generator.contentHint = 'motion';

    const follow = setInterval(async () => { const r = await platform.rect(); if (r) rect = r; }, 1000);
    const stream = new MediaStream([generator, ...audio]);
    shareOut = {
      stream,
      calls: new Map(),
      stop() { clearInterval(follow); raw.getTracks().forEach((t) => t.stop()); generator.stop(); },
    };
    vt.addEventListener('ended', () => stopSharing());
    for (const id of people.keys()) callPeer(id);
    send({ type: 'share', on: true });
    renderShare();
    note('You are sharing your video');
  }

  function callPeer(id) {
    if (!shareOut || shareOut.calls.has(id)) return;
    const call = peer.call(id, shareOut.stream, { metadata: { name: myName } });
    if (!call) return;
    shareOut.calls.set(id, call);
    call.on('close', () => shareOut && shareOut.calls.delete(id));
    // Good picture: up to ~6 Mbps, keep resolution and drop frames first if the line is slow.
    setTimeout(() => {
      const pc = call.peerConnection;
      if (!pc) return;
      for (const sender of pc.getSenders()) {
        if (!sender.track || sender.track.kind !== 'video') continue;
        const p = sender.getParameters();
        p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
        p.encodings[0].maxBitrate = 6_000_000;
        p.degradationPreference = 'maintain-resolution';
        sender.setParameters(p).catch(() => {});
      }
    }, 1500);
  }

  function stopSharing() {
    if (!shareOut) return;
    shareOut.stop();
    for (const c of shareOut.calls.values()) c.close();
    shareOut = null;
    send({ type: 'share', on: false });
    renderShare();
    note('You stopped sharing');
  }

  $('share').addEventListener('click', () => (shareOut ? stopSharing() : startSharing()));

  function answerCall(call) {
    call.answer();
    call.on('stream', (stream) => {
      if (shareIn && shareIn.call !== call) shareIn.call.close();
      shareIn = { call, from: call.peer, by: (call.metadata && call.metadata.name) || 'Friend' };
      const v = $('stream');
      v.srcObject = stream;
      v.muted = false;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); $('unmute').hidden = false; });
      $('streamLabel').textContent = `${shareIn.by}'s video`;
      $('streamBox').hidden = false;
      show('full');
      renderShare();
    });
    call.on('close', () => { if (shareIn && shareIn.call === call) stopWatchingStream(); });
  }

  // ---------------------------------------------------------------- their stream on my TV (PC)
  let toTv = null; // { rec, timer }
  $('toTv').hidden = platform.kind !== 'pc' || !window.MediaRecorder;

  async function pickTv() {
    const box = $('tvPick');
    if (!box.hidden) { box.hidden = true; return; }
    if (toTv) { stopTv(); return; }
    const r = await platform.tvs();
    const list = (r && r.tvs) || [];
    box.innerHTML = '';
    if (!list.length) {
      const p = document.createElement('p');
      p.textContent = 'No TVs yet. Use the TV button at the top of Beamline to find your TV, then try again.';
      box.appendChild(p);
    }
    for (const tv of list) {
      const b = document.createElement('button');
      b.textContent = (tv.id === r.current ? '● ' : '') + tv.name;
      b.addEventListener('click', () => { box.hidden = true; startTv(tv); });
      box.appendChild(b);
    }
    box.hidden = false;
  }

  async function startTv(tv) {
    const stream = $('stream').srcObject;
    if (!stream) return;
    const h264 = MediaRecorder.isTypeSupported('video/webm;codecs=h264,opus');
    const mimeType = h264 ? 'video/webm;codecs=h264,opus' : 'video/webm;codecs=vp8,opus';
    await platform.liveStart({ tvId: tv.id, title: shareIn ? `${shareIn.by}'s video` : 'Watch Together', copyVideo: false }); // re-encode: TVs need a keyframe every 2 s to start a live stream
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    let queue = Promise.resolve();
    rec.ondataavailable = (e) => {
      if (!e.data || !e.data.size) return;
      queue = queue.then(() => e.data.arrayBuffer()).then((buf) => platform.liveChunk(buf)).catch(() => {});
    };
    rec.start(500);
    $('stream').muted = true; // the TV plays the sound now
    toTv = { rec, name: tv.name };
    $('toTv').classList.add('on');
    $('toTvText').textContent = `Starting on ${tv.name}…`;
    toTv.timer = setInterval(async () => {
      const st = await platform.liveState();
      if (!toTv || !st) return;
      if (st.error) { note(`Couldn't play on ${tv.name}: ${st.error}`); stopTv(); return; }
      if (st.sent) $('toTvText').textContent = `On ${tv.name} · Stop`;
    }, 1000);
    note(`Sending ${shareIn ? shareIn.by + "'s" : 'the'} video to ${tv.name}. The TV runs a few seconds behind.`);
  }

  function stopTv() {
    if (!toTv) return;
    clearInterval(toTv.timer);
    try { toTv.rec.stop(); } catch (_) { /* */ }
    toTv = null;
    platform.liveStop();
    $('toTv').classList.remove('on');
    $('toTvText').textContent = 'Play on my TV';
    $('stream').muted = false;
  }

  $('toTv').addEventListener('click', pickTv);

  function stopWatchingStream() {
    stopTv();
    if (!shareIn) return;
    shareIn = null;
    $('stream').srcObject = null;
    $('streamBox').hidden = true;
    if (shown === 'full') show('panel');
    renderShare();
  }

  $('unmute').addEventListener('click', () => { $('stream').muted = false; $('unmute').hidden = true; });
  $('full').addEventListener('click', () => {
    const box = $('streamBox');
    if (document.fullscreenElement) document.exitFullscreen(); else (box.requestFullscreen || box.webkitRequestFullscreen).call(box);
  });
  $('streamBox').addEventListener('touchstart', () => { $('streamBox').classList.add('touch'); setTimeout(() => $('streamBox').classList.remove('touch'), 3000); }, { passive: true });

  // ---------------------------------------------------------------- chat & reactions
  function reportRoom() {
    const inRoom = !$('room').hidden && !!peer;
    platform.room({
      inRoom, code: inRoom ? code : '',
      people: inRoom ? [myName, ...[...people.values()].map((p) => p.name)] : [],
      messages: chatLog.slice(-12),
    });
  }

  function addMessage(name, text, mine) {
    chatLog.push({ name: mine ? `${name} (you)` : name, text });
    if (chatLog.length > 40) chatLog.shift();
    reportRoom();
    const el = document.createElement('div');
    el.className = mine ? 'msg me' : 'msg';
    const b = document.createElement('b'); b.textContent = name;
    const span = document.createElement('span'); span.textContent = text;
    el.append(b, span);
    $('messages').appendChild(el);
    $('messages').scrollTop = $('messages').scrollHeight;
  }
  function note(text) {
    const el = document.createElement('div');
    el.className = 'note';
    el.textContent = text;
    $('messages').appendChild(el);
    $('messages').scrollTop = $('messages').scrollHeight;
  }
  let flashTimer;
  function flash(text) {
    $('syncHint').textContent = text;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { $('syncHint').textContent = 'Play, pause or skip anywhere and it happens for everyone.'; }, 4000);
  }
  function float(emoji) {
    const el = document.createElement('span');
    el.className = 'floater';
    el.textContent = emoji;
    el.style.left = `${10 + Math.random() * 75}%`;
    const host = $('streamBox').hidden ? document.body : $('floaters');
    if (host === document.body) { el.style.position = 'fixed'; }
    host.appendChild(el);
    setTimeout(() => el.remove(), 2700);
  }

  $('reactions').innerHTML = REACTIONS.map((e) => `<button type="button" data-e="${e}" aria-label="React ${e}">${e}</button>`).join('');
  $('reactions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    float(b.dataset.e);
    send({ type: 'react', emoji: b.dataset.e });
  });
  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatText').value.trim();
    if (!text) return;
    $('chatText').value = '';
    addMessage(myName, text, true);
    send({ type: 'chat', text });
  });

  // ---------------------------------------------------------------- rendering
  const clock = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
  };
  const initial = (n) => (n || '?').trim().charAt(0).toUpperCase();

  function renderPeople() {
    setTimeout(reportRoom, 0);
    const list = [{ name: myName, me: true }, ...[...people.values()]];
    $('people').innerHTML = '';
    for (const p of list) {
      const el = document.createElement('span');
      el.className = p.me ? 'person me' : 'person';
      const i = document.createElement('i'); i.textContent = initial(p.name);
      el.append(i, document.createTextNode(p.me ? `${p.name} (you)` : p.name));
      $('people').appendChild(el);
    }
    if (!people.size) {
      const w = document.createElement('span');
      w.className = 'person waiting';
      w.textContent = `Waiting · share code ${code}`;
      $('people').appendChild(w);
    }
  }

  function renderSync() {
    const ready = local && local.ready;
    const others = people.size;
    const dot = $('syncDot');
    let text;
    if (!others) { text = 'Waiting for someone to join'; dot.className = 'dot'; }
    else if (shareIn) { text = `Watching ${shareIn.by}'s video`; dot.className = 'dot good'; }
    else if (!ready) { text = 'Open the video here and press play'; dot.className = 'dot warn'; }
    else if (lastRemote && Date.now() - lastRemote.at < 6000 && leader !== peer.id) {
      const gap = Math.abs(estimate() - (lastRemote.t + (lastRemote.paused ? 0 : (Date.now() - lastRemote.at) / 1000)));
      text = gap < DRIFT ? `In sync with ${(people.get(leader) || {}).name || lastRemote.fromName || 'them'}` : 'Catching up…';
      dot.className = gap < DRIFT ? 'dot good' : 'dot warn';
    } else { text = 'In sync'; dot.className = 'dot good'; }
    $('syncText').textContent = text + (ready && local.tv ? ' · on your TV' : '');
    $('syncTitle').textContent = ready ? (local.title || 'Video') : (local && local.title ? local.title : 'Open a video and press play');
    $('playAll').disabled = !ready; $('back10').disabled = !ready; $('fwd10').disabled = !ready;
    $('icoPlay').hidden = ready && !local.paused;
    $('icoPause').hidden = !(ready && !local.paused);
  }

  function renderShare() {
    $('shareRow').hidden = !platform.canShare || !!shareIn;
    $('share').classList.toggle('on', !!shareOut);
    $('shareText').textContent = shareOut ? 'Stop sharing my video' : 'Share my video instead';
  }

  function show(mode) {
    shown = mode;
    document.body.classList.toggle('full', mode === 'full');
    platform.layout(mode);
  }
  $('minimize').addEventListener('click', () => show('hidden'));

  // ---------------------------------------------------------------- room lifetime
  function enterRoom() {
    $('lobby').hidden = true;
    $('room').hidden = false;
    $('code').textContent = code;
    $('messages').innerHTML = '';
    note(isHost ? `Room ${code} is open. Send this code to the person you're watching with.` : `You joined ${code}`);
    renderPeople(); renderShare(); renderSync();
    clearInterval(tick);
    tick = setInterval(loop, TICK);
    if (!enterRoom.pinging) enterRoom.pinging = setInterval(pingAll, 5000);
    show(shown === 'hidden' ? 'panel' : shown);
  }

  function leave(quiet) {
    if (shareOut) stopSharing();
    stopWatchingStream();
    clearInterval(tick);
    for (const c of conns.values()) c.close();
    conns.clear(); people.clear(); rtt.clear();
    if (peer) { peer.destroy(); peer = null; }
    leader = null; local = null; lastRemote = null;
    $('room').hidden = true;
    $('lobby').hidden = false;
    if (!quiet) show('panel');
    reportRoom();
  }
  $('leave').addEventListener('click', () => leave(false));

  $('code').addEventListener('click', async () => {
    const invite = `Watch with me on Beamline. Open Watch Together and enter ${code}`;
    try { await navigator.clipboard.writeText(invite); $('code').textContent = 'Copied'; } catch (_) { $('code').textContent = code; }
    setTimeout(() => { $('code').textContent = code; }, 1500);
  });

  // The app can open the panel, or prefill a code from an invite.
  platform.on('open', (data) => {
    if (data && data.code && $('room').hidden) $('joinCode').value = data.code;
    if (shown === 'hidden') show(shareIn ? 'full' : 'panel');
  });
  // From a TV (through Beamline on this PC): start, join or leave a room, chat, react.
  platform.on('remote', (d) => {
    if (!d) return;
    const inRoom = !$('room').hidden && peer;
    if (!myName) saveName();
    if (d.action === 'create' && !inRoom) { if (!noPeerJs()) startHost(newCode(), 0); }
    else if (d.action === 'join' && !inRoom) joinRoom(String(d.code || ''));
    else if (d.action === 'leave' && inRoom) leave(true);
    else if (d.action === 'chat' && inRoom && d.text) { addMessage(myName, String(d.text).slice(0, 300), true); send({ type: 'chat', text: String(d.text).slice(0, 300) }); }
    else if (d.action === 'react' && inRoom && d.emoji) { float(d.emoji); send({ type: 'react', emoji: d.emoji }); }
    else reportRoom();
  });
  platform.on('hidden', () => { shown = 'hidden'; document.body.classList.remove('full'); });
  window.addEventListener('beforeunload', () => { if (peer) peer.destroy(); });
})();
