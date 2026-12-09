import { X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, ipcMain, safeStorage } from 'electron';
import { runConnector } from '../connector.mjs';
import { publishLocalCertificate, readLocalDesktop } from './local-peer.mjs';
import { pairAccount } from './pairing.mjs';
import { loadProfile, saveProfile, validatePeer } from './profile.mjs';

const page = new URL('./window.html', import.meta.url);
const shutdown = new AbortController();
let window;
let profile;
let pairing;
let transport;
let action;
let origin;
let profileEnvironment;
let localCandidate;
let state = { phase: 'booting', revision: 0 };

function relayOrigin() {
  const override = !app.isPackaged && process.env.BULLSHIFT_CONNECTOR_TEST_ORIGIN;
  if (!override) return 'https://api.bullshift.live';
  const url = new URL(override);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.href !== `${url.origin}/`) {
    throw new Error('Invalid loopback origin');
  }
  return url.origin;
}

function update(changes) {
  state = { ...state, ...changes, revision: state.revision + 1 };
  if (window && !window.isDestroyed()) window.webContents.send('setup:state-changed', state);
}

function startTransport() {
  if (!profile?.peer || !profile.token || transport || shutdown.signal.aborted) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown.signal]);
  const url = new URL('/connector', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  update({ phase: 'connecting', message: '' });
  const done = Promise.resolve().then(() => runConnector({
    url, token: profile.token, cert: profile.cert, key: profile.key, peer: profile.peer, signal,
    onStatus(phase) {
      if (!signal.aborted && (phase === 'waiting' || phase === 'offline') && phase !== state.phase) {
        update({ phase });
      }
    },
  })).then(() => {
    if (!signal.aborted) update({ phase: 'transport-error' });
  }).catch((error) => {
    if (signal.aborted) return;
    if (error?.code === 'RELAY_UNAUTHORIZED') {
      localCandidate = undefined;
      update({ phase: 'auth-expired', localStep: null, comparison: null, message: '' });
    } else {
      update({ phase: 'transport-error' });
    }
  }).finally(() => {
    transport = undefined;
  });
  transport = { controller, done };
}

function readyProfile() {
  update({ paired: Boolean(profile.token), pinned: Boolean(profile.peer), phase: profile.token ? 'pin' : 'unpaired' });
  startTransport();
}

async function pair() {
  if (!profile || !['unpaired', 'auth-expired'].includes(state.phase)) return;
  const previousPhase = state.phase;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown.signal]);
  pairing = controller;
  update({ phase: 'pairing', pairCode: null, message: '' });
  try {
    const token = await pairAccount({
      origin, signal,
      onCode(code) {
        if (!signal.aborted) update({ pairCode: code });
      },
    });
    signal.throwIfAborted();
    update({ phase: 'saving-pair', pairCode: null });
    const next = { ...profile, token, peer: undefined };
    try {
      await saveProfile(next, profileEnvironment);
    } catch {
      update({ phase: previousPhase, pairCode: null, message: 'Не удалось сохранить привязку. Проверьте доступ к хранилищу, удалите эту привязку в Bullshift и создайте новый код.' });
      return;
    }
    profile = next;
    readyProfile();
  } catch (error) {
    if (!shutdown.signal.aborted) {
      const message = signal.aborted ? 'Привязка отменена.' :
        String(error?.code).startsWith('PAIRING_') ? error.message : 'Не удалось привязать коннектор.';
      update({ phase: previousPhase, pairCode: null, message });
    }
  } finally {
    pairing = undefined;
  }
}

function canPin() {
  return profile?.token && ['pin', 'connecting', 'waiting', 'offline', 'transport-error'].includes(state.phase);
}

async function savePeer(peer) {
  if (!canPin()) return false;
  const next = { ...profile, peer };
  try {
    await saveProfile(next, profileEnvironment);
  } catch {
    update({ message: 'Не удалось сохранить сертификат Desktop. Проверьте доступ к локальному хранилищу.' });
    return false;
  }
  profile = next;
  if (transport) {
    const running = transport;
    running.controller.abort();
    await running.done;
  }
  localCandidate = undefined;
  update({ localStep: null, comparison: null, message: '' });
  readyProfile();
  return true;
}

function pin(certificate, fingerprint) {
  if (!canPin() || typeof certificate !== 'string' || certificate.length > 8192 ||
      typeof fingerprint !== 'string' || fingerprint.length > 100) return false;
  let peer;
  try {
    peer = validatePeer(certificate, fingerprint);
  } catch {
    update({ message: 'Сертификат Desktop недействителен или его отпечаток не совпадает. Проверьте PEM и полный SHA‑256.' });
    return false;
  }
  return savePeer(peer);
}

async function publishLocal() {
  if (!canPin()) return;
  localCandidate = undefined;
  try {
    await publishLocalCertificate(app.getPath('appData'), profile.cert);
    if (canPin()) update({ localStep: 'published', comparison: null, message: '' });
  } catch {
    update({ message: 'Не удалось подготовить локальный обмен. Проверьте доступ к хранилищу или используйте ручной обмен.' });
  }
}

async function readLocal() {
  if (!canPin() || !state.localStep) return;
  localCandidate = undefined;
  try {
    const candidate = await readLocalDesktop(app.getPath('appData'), profile.cert);
    if (!canPin()) return;
    localCandidate = candidate;
    update({ localStep: 'review', comparison: candidate.comparison, message: '' });
  } catch {
    if (!canPin()) return;
    update({ localStep: 'published', comparison: null, message: 'Сертификат Desktop недоступен. Запустите локальный обмен в Bullshift Desktop и повторите попытку.' });
  }
}

async function confirmLocal() {
  if (!canPin() || state.localStep !== 'review' || !localCandidate) return false;
  const expected = localCandidate;
  try {
    const current = await readLocalDesktop(app.getPath('appData'), profile.cert);
    if (!canPin()) return false;
    if (current.peer === expected.peer && current.comparison === expected.comparison) return savePeer(expected.peer);
  } catch {
    if (!canPin()) return false;
  }
  localCandidate = undefined;
  update({ localStep: 'published', comparison: null, message: 'Сертификат Desktop изменился или стал недоступен. Прочитайте его ещё раз и сравните новый код.' });
  return false;
}

function exclusive(run) {
  if (action || shutdown.signal.aborted) return;
  action = Promise.resolve().then(run).finally(() => { action = undefined; });
  return action;
}

function handle(channel, run) {
  ipcMain.handle(`setup:${channel}`, (event, ...args) => {
    if (!window || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url !== page.href) {
      throw new Error('Invalid setup window');
    }
    return run(...args);
  });
}

async function initialize() {
  window = new BrowserWindow({
    width: 640,
    height: 780,
    minWidth: 420,
    minHeight: 420,
    backgroundColor: '#f5f6f1',
    autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      partition: 'connector-setup',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  });
  window.removeMenu();
  const contents = window.webContents;
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  window.once('closed', () => { window = undefined; });

  handle('state', () => state);
  handle('pair', () => exclusive(pair));
  handle('cancel-pair', () => {
    if (state.phase === 'pairing') pairing?.abort();
  });
  handle('pin', (...args) => exclusive(() => pin(...args)));
  handle('local-publish', () => exclusive(publishLocal));
  handle('local-read', () => exclusive(readLocal));
  handle('local-pin', () => exclusive(confirmLocal));
  handle('local-cancel', () => exclusive(() => {
    if (!canPin()) return;
    localCandidate = undefined;
    update({ localStep: null, comparison: null, message: '' });
  }));
  handle('retry', () => {
    if (state.phase === 'transport-error') startTransport();
  });
  handle('copy', (item) => {
    const value = item === 'certificate' ? state.certificate :
      item === 'fingerprint' ? state.fingerprint :
      item === 'code' && Date.parse(state.pairCode?.expiresAt) > Date.now() ? state.pairCode.code : undefined;
    if (!value) return false;
    clipboard.writeText(value);
    return true;
  });

  await window.loadFile(fileURLToPath(page));
  try {
    origin = relayOrigin();
    if (origin.startsWith('http:')) {
      const { hostname, port } = new URL(origin);
      const host = hostname === '[::1]' ? 'ipv6' : 'ipv4';
      profileEnvironment = {
        userData: join(app.getPath('userData'), 'loopback-test', `${host}-${port || '80'}`),
        safeStorage,
        platform: process.platform,
      };
    }
    profile = await loadProfile(profileEnvironment);
    if (shutdown.signal.aborted) return;
    update({ certificate: profile.cert, fingerprint: new X509Certificate(profile.cert).fingerprint256 });
    readyProfile();
  } catch {
    update({ phase: 'profile-error' });
  }
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    const pending = [action, transport?.done].filter(Boolean);
    if (pending.length) {
      event.preventDefault();
      void Promise.allSettled(pending).then(() => app.quit());
    }
  });
  app.whenReady().then(initialize).catch(() => {
    console.error('Could not open the Connector setup window.');
    app.exit(1);
  });
} else {
  app.quit();
}
