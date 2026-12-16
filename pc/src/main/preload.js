'use strict';
// Bridge between the app's interface and the main process.
const { contextBridge, ipcRenderer } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const on = (channel) => (fn) => {
  const handler = (_e, data) => fn(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('beamline', {
  platform: process.platform,
  pagePreload: pathToFileURL(path.join(__dirname, 'page-preload.js')).href,
  startPage: pathToFileURL(path.join(__dirname, '..', 'renderer', 'start.html')).href,
  findTvs: () => ipcRenderer.invoke('find-tvs'),
  addTv: (ip) => ipcRenderer.invoke('add-tv', ip),
  sendToTv: (args) => ipcRenderer.invoke('send-to-tv', args),
  tvCommand: (ip, cmd, extra) => ipcRenderer.invoke('tv-command', { ip, cmd, extra }),
  typeOnTv: (ip, text) => ipcRenderer.invoke('type-on-tv', { ip, text }),
  powerOn: (ip) => ipcRenderer.invoke('tv-power-on', ip),
  tabNavigated: (tabId, url) => ipcRenderer.send('tab-navigated', { tabId, url }),
  tabClosed: (tabId) => ipcRenderer.send('tab-closed', tabId),
  videoPlaying: (tabId, info) => ipcRenderer.send('video-playing', { tabId, info }),
  onVideoFound: on('video-found'),
  onBlockedCount: on('blocked-count'),
  onOpenTab: on('open-tab'),
  onTvStatus: on('tv-status'),
  onTvSent: on('tv-sent'),
  onTvQuality: on('tv-quality'),
  onNotice: on('notice'),
  onShortcut: on('shortcut'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  getSession: () => ipcRenderer.invoke('session-get'),
  tabActivated: (id) => ipcRenderer.send('tab-activated', id),
  browseOnTv: (id) => ipcRenderer.invoke('browse-on-tv', id),
  updateTvApp: (id, password) => ipcRenderer.invoke('update-tv-app', { id, password }),
  shieldState: (tabId) => ipcRenderer.invoke('shield-state', tabId),
  shieldAllow: (tabId, url) => ipcRenderer.invoke('shield-allow', { tabId, url }),
  shieldToggle: (tabId, off) => ipcRenderer.invoke('shield-toggle', { tabId, off }),
  onShieldUpdate: on('shield-update'),
  copyTvLog: (id) => ipcRenderer.invoke('tv-log', id),
  appVersion: () => ipcRenderer.invoke('app-version'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  fixFirewall: () => ipcRenderer.invoke('fix-firewall'),
  onTvBlocked: on('tv-blocked'),
  onTvLinked: on('tv-linked'),
  onVideoError: on('video-error'),
  vpnState: () => ipcRenderer.invoke('vpn-state'),
  vpnConnect: () => ipcRenderer.invoke('vpn-connect'),
  vpnDisconnect: () => ipcRenderer.invoke('vpn-disconnect'),
  vpnMode: (mode) => ipcRenderer.invoke('vpn-mode', mode),
  onVpnState: on('vpn-state'),
  onRedirectBlocked: on('redirect-blocked'),
  onTvAppOutdated: on('tv-app-outdated'),
  saveSession: (session) => ipcRenderer.send('session-save', session),
  onUpdateAvailable: on('update-available'),
  onUpdateProgress: on('update-progress'),
  watchState: (wcId) => ipcRenderer.invoke('watch-state', wcId),
  watchControl: (wcId, op, t) => ipcRenderer.invoke('watch-control', { wcId, op, t }),
  watchShare: (wcId) => ipcRenderer.invoke('watch-share', wcId),
  watchRect: (wcId) => ipcRenderer.invoke('watch-rect', wcId),
  watchLiveStart: (args) => ipcRenderer.invoke('watch-live-start', args),
  watchLiveChunk: (buf) => ipcRenderer.send('watch-live-chunk', buf),
  watchLiveState: () => ipcRenderer.invoke('watch-live-state'),
  watchLiveStop: () => ipcRenderer.invoke('watch-live-stop'),
  watchRoom: (st) => ipcRenderer.send('watch-room', st),
  watchTvMsg: (m) => ipcRenderer.send('watch-tv-msg', m),
  onWatchRemote: on('watch-remote'),
  onTvResume: on('tv-resume'),
  watchPage: pathToFileURL(path.join(__dirname, '..', 'renderer', 'watch', 'watch.html')).href,
});
