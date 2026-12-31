#!/usr/bin/env node
/**
 * Local mock PC server implementing the /web/v1 HTTP + WebSocket contract.
 * Serves dist/ (when built) and simulates pairing, lock/unlock (password "ii"),
 * workspaces, modes, presets, audio, media with clock/lyrics/queue, and theme.
 */
import { createServer } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const PORT = Number(process.env.PORT ?? 47211);
const PAIR_DELAY_MS = Number(process.env.MOCK_PAIR_DELAY_MS ?? 2000);
const UNLOCK_PASSWORD = process.env.MOCK_UNLOCK_PASSWORD ?? 'ii';

const CSP =
  "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

// 1x1 dark-blue PNG used for mock cover art transfers.
const MOCK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const pairs = new Map();
const sessions = new Map();
const activeSockets = new Map();
const mediaSlots = {
  screen: null,
  camera: null,
  mic: null,
};
let mediaSidSeq = 1;

const state = {
  host: 'fedora-ii',
  locked: false,
  actionsOn: new Set(),
  workspaces: {
    active: 2,
    list: [
      { id: 1, windows: 2 },
      { id: 2, windows: 3 },
      { id: 3, windows: 1 },
      { id: 5, windows: 2 },
    ],
  },
  modes: {
    active: 'focus',
    list: [
      { id: 'focus', name: 'Focus', icon: 'tune' },
      { id: 'gaming', name: 'Gaming', icon: 'bolt' },
      { id: 'night', name: 'Night', icon: 'brightness_empty' },
    ],
  },
  presets: {
    active: 'Material Midnight',
    list: ['Material Midnight', 'Nordic Mist', 'Warm Dawn'],
  },
  audio: {
    out: 101,
    in: 201,
    outputs: [
      { id: 101, name: 'Soundcore Life Q30', vol: 0.68, mute: false },
      { id: 102, name: 'HDMI Audio', vol: 0.45, mute: false },
    ],
    inputs: [
      { id: 201, name: 'USB Condenser Mic', vol: 0.8, mute: false },
      { id: 202, name: 'Webcam Mic', vol: 0.5, mute: true },
    ],
    apps: [
      { id: 301, name: 'Firefox', vol: 0.85, mute: false },
      { id: 302, name: 'ii Music', vol: 0.72, mute: false },
    ],
    ee: {
      on: true,
      preset: 'Warm Studio',
      presets: ['Warm Studio', 'Flat Reference', 'Bass Boost'],
    },
  },
  media: {
    on: true,
    id: 'org.mpris.MediaPlayer2.iiMusic',
    app: 'ii Music',
    title: 'A Via-Láctea',
    artist: 'Lô Borges',
    album: 'A Via-Láctea',
    playing: true,
    position: 42_000,
    length: 238_000,
    rate: 1,
    canPlay: true,
    canPause: true,
    canNext: true,
    canPrevious: true,
    canSeek: true,
    art: 'mock-art-1',
    track: 'mock-track-1',
    queue: true,
    updatedAt: Date.now(),
  },
  queue: [
    { id: 'q1', title: 'A Via-Láctea', artist: 'Lô Borges', length: 238_000, art: 'mock-art-1' },
    { id: 'q2', title: 'Clube da Esquina Nº 2', artist: 'Milton Nascimento', length: 218_000, art: 'mock-art-2' },
    { id: 'q3', title: 'Tudo Que Você Podia Ser', artist: 'Milton Nascimento', length: 177_000, art: 'mock-art-3' },
  ],
  queueIndex: 0,
  themeDark: true,
  lyricsWatchers: new Set(),
  queueWatchers: new Set(),
  displayWatchers: new Set(),
  focusWatchers: new Set(),
  perfWatchers: new Map(),
  voiceWatchers: new Set(),
  clipHistoryWatchers: new Set(),
  display: {
    monitor: 'DP-1',
    brightness: 0.72,
    floor: 0.05,
    night: true,
    temp: 4200,
    auto: false,
  },
  deck: [
    { id: 'g:audioMute', name: 'Mute audio', icon: 'volume_off', group: 'Media', toggle: true },
    { id: 'g:micMute', name: 'Mute mic', icon: 'mic_off', group: 'Media', toggle: true },
    { id: 'g:mediaPlayPause', name: 'Play / Pause', icon: 'play_arrow_fill1', group: 'Media', toggle: true },
    { id: 'g:scratchpad', name: 'Scratchpad', icon: 'inventory_2', group: 'Window', toggle: true },
    { id: 'g:toggleLightDark', name: 'Dark mode', icon: 'nightlight', group: 'System', toggle: true },
    { id: 'c:terminal', name: 'Terminal', icon: 'bolt', group: 'System', toggle: false },
  ],
  pcLive: [
    {
      id: 'pomodoro',
      kind: 'timer',
      title: 'Pomodoro',
      phase: 'focus',
      cycle: 0,
      cycles: 4,
      total: 1500_000,
      end: Date.now() + 1140_000,
      paused: false,
      actions: [{ id: 'pause', label: 'Pause' }],
    },
    {
      id: 't1',
      kind: 'timer',
      title: 'Tea',
      total: 300_000,
      end: Date.now() + 185_000,
      paused: false,
      actions: [{ id: 'pause', label: 'Pause' }],
    },
  ],
  clipHistory: [
    { id: 'c1', text: 'https://quickshell.outfoxxed.me', image: false, pinned: true },
    { id: 'c2', text: 'Screenshot 2026-12-23', image: true, pinned: false },
    { id: 'c3', text: 'systemctl --user restart quickshell', image: false, pinned: false },
  ],
  voice: {
    channel: { id: 'ch-1', name: 'General Lounge' },
    since: Date.now() - 420_000,
    status: 'connected',
    backend: 'vencord',
    self: {
      id: 'u1',
      mute: false,
      deaf: false,
      mode: 'VOICE_ACTIVITY',
      pttShortcut: 'Ctrl+Shift+M',
      video: false,
      canMode: true,
      canUserVoice: true,
      canVideo: false,
    },
    users: [
      { id: 'u1', name: 'Pedro', avatar: '', mute: false, deaf: false, volume: 100, localMute: false },
      { id: 'u2', name: 'Ana', avatar: '', mute: false, deaf: false, volume: 115, localMute: false },
      { id: 'u3', name: 'Lucas', avatar: '', mute: true, deaf: false, volume: 85, localMute: false },
    ],
    privacy: [{ kind: 'microphone', app: 'Vesktop' }],
  },
  monitors: [
    { name: 'DP-1', label: 'LG UltraGear 27"', w: 2560, h: 1440, focused: true },
    { name: 'HDMI-A-1', label: 'Dell 24"', w: 1920, h: 1080, focused: false },
  ],
};

function currentMediaPosition() {
  if (!state.media.playing) return state.media.position;
  const elapsed = Date.now() - state.media.updatedAt;
  return Math.min(state.media.length, Math.max(0, Math.round(state.media.position + elapsed * state.media.rate)));
}

function getThemeMsg() {
  return {
    t: 'theme',
    dark: state.themeDark,
    colors: state.themeDark
      ? {
          primary: '#7CC4FA',
          onPrimary: '#003253',
          primaryContainer: '#004A77',
          onPrimaryContainer: '#C8E6FF',
          secondary: '#B8C8D8',
          onSecondary: '#22323F',
          secondaryContainer: '#153954',
          onSecondaryContainer: '#D4E4F5',
          tertiary: '#CBB8F5',
          onTertiary: '#332258',
          tertiaryContainer: '#4A3970',
          onTertiaryContainer: '#E7DCFF',
          error: '#FFB4AB',
          onError: '#690005',
          errorContainer: '#93000A',
          onErrorContainer: '#FFDAD6',
          surface: '#0B1219',
          onSurface: '#E2E8F0',
          onSurfaceVariant: '#AEBAC8',
          surfaceContainerLowest: '#070D13',
          surfaceContainerLow: '#101822',
          surfaceContainer: '#131F2C',
          surfaceContainerHigh: '#1B2836',
          surfaceContainerHighest: '#253342',
          outline: '#8593A3',
          outlineVariant: '#3B4856',
        }
      : {
          primary: '#00629E',
          onPrimary: '#FFFFFF',
          primaryContainer: '#CFE5FF',
          onPrimaryContainer: '#001D34',
          secondary: '#526070',
          onSecondary: '#FFFFFF',
          secondaryContainer: '#D5E4F7',
          onSecondaryContainer: '#0E1D2A',
          tertiary: '#67568C',
          onTertiary: '#FFFFFF',
          tertiaryContainer: '#EBDDFF',
          onTertiaryContainer: '#221244',
          surface: '#F7F9FF',
          onSurface: '#181C20',
          onSurfaceVariant: '#42474E',
          surfaceContainer: '#EBF0F7',
          surfaceContainerHigh: '#E3E9F2',
          surfaceContainerHighest: '#DCE2EC',
        },
  };
}

function getHelloMsg() {
  return {
    t: 'hello',
    v: 1,
    name: state.host,
    caps: [
      'remote',
      'display',
      'workspaces',
      'modes',
      'presets',
      'audio',
      'pcMedia',
      'pcLyrics',
      'pcQueue',
      'power',
      'unlock',
      'touchpad',
      'deck',
      'deckFocus',
      'present',
      'perf',
      'pcLive',
      'focus',
      'clip',
      'clipHistory',
      'share',
      'wallpaper',
      'voice',
      'screen',
      'screenWifi',
      'screenTools',
      'screenAudio',
      'camera',
      'mic',
    ],
    actions: [
      { id: 'lock', name: 'Lock', icon: 'lock', toggle: true },
      { id: 'lockAod', name: 'Lock and AOD', icon: 'screen_lock_portrait', toggle: true },
      { id: 'oledSaver', name: 'Always-on display', icon: 'brightness_empty', toggle: true },
      { id: 'mediaMode', name: 'Media mode', icon: 'music_note', toggle: true },
      { id: 'scratchpad', name: 'Scratchpad', icon: 'inventory_2', toggle: true },
    ],
  };
}

function getVoiceSummaryMsg() {
  return {
    t: 'voiceSummary',
    inCall: Boolean(state.voice.channel),
    channel: state.voice.channel?.name ?? '',
    mute: state.voice.self.mute,
    deaf: state.voice.self.deaf,
  };
}

const GIB = 1024 ** 3;

function getPerfSample() {
  return {
    t: 'perf',
    cpu: { name: 'AMD Ryzen 7 7800X3D', usage: 28 + randomInt(-4, 6), temp: 58, clock: 4850, power: 46.2 },
    gpu: {
      name: 'NVIDIA RTX 4080',
      usage: 42 + randomInt(-5, 7),
      temp: 61,
      clock: 2520,
      vramUsed: Math.round(5.4 * GIB),
      vramTotal: 16 * GIB,
      power: 145,
    },
    ram: {
      used: Math.round(14.2 * GIB),
      total: 32 * GIB,
      swapUsed: Math.round(0.4 * GIB),
      swapTotal: 8 * GIB,
    },
    net: { online: true, target: '1.1.1.1', down: 420_000, up: 85_000, ping: 14, jitter: 2, loss: 0 },
    game: { name: 'Fedora Desktop', running: false, profile: 'balanced' },
  };
}

function getStateMsg() {
  const on = Array.from(state.actionsOn);
  if (state.locked && !on.includes('lock')) on.push('lock');
  return { t: 'state', on };
}

function getMediaMsg() {
  const { updatedAt: _u, ...rest } = state.media;
  return { t: 'pcMedia', ...rest, position: currentMediaPosition() };
}

function getLyricsMsg() {
  return {
    t: 'pcLyrics',
    track: state.media.track,
    state: 'synced',
    source: 'mock',
    offset: 0,
    lines: [
      { ms: 0, text: 'Quando você ficar triste' },
      { ms: 20_000, text: 'Que seja por um dia e não o ano inteiro' },
      { ms: 40_000, text: 'E que você descubra que rir é bom' },
      { ms: 65_000, text: 'Mas que rir de tudo é desespero' },
      { ms: 90_000, text: 'Desejo que você tenha a quem amar' },
    ],
  };
}

function getQueueMsg() {
  return {
    t: 'pcQueue',
    on: true,
    index: state.queueIndex,
    total: state.queue.length,
    start: 0,
    more: false,
    items: state.queue,
  };
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function isSecureReq(req) {
  return Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';
}

function cookieName(req, base) {
  return isSecureReq(req) ? `__Host-${base}` : base;
}

function buildCookie(req, base, value, maxAgeSec) {
  const name = cookieName(req, base);
  const parts = [`${name}=${encodeURIComponent(value)}`, 'HttpOnly', 'SameSite=Strict', 'Path=/'];
  if (isSecureReq(req)) parts.push('Secure');
  if (typeof maxAgeSec === 'number') parts.push(`Max-Age=${maxAgeSec}`);
  return parts.join('; ');
}

function getSessionFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies['__Host-ii-web'] || cookies['ii-web'];
  if (!token) return null;
  return sessions.get(token) ?? null;
}

function setSecurityHeaders(res, isHashedAsset = false) {
  res.setHeader(
    'Cache-Control',
    isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-store',
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP);
}

function sendJson(res, status, data, extraHeaders = {}) {
  setSecurityHeaders(res, false);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 4096) throw new Error('body_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sendWs(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function broadcastAll(obj) {
  for (const ws of activeSockets.values()) sendWs(ws, obj);
}

function sendFile(ws, purpose, name, buf) {
  if (ws.readyState !== 1) return;
  sendWs(ws, { t: 'file', id: randomInt(1, 100_000), name, size: buf.length, purpose });
  ws.send(buf);
}

function pushInitialState(ws) {
  sendWs(ws, getHelloMsg());
  sendWs(ws, getThemeMsg());
  sendWs(ws, getStateMsg());
  if (!state.locked) {
    sendWs(ws, { t: 'workspaces', ...state.workspaces });
    sendWs(ws, { t: 'modes', ...state.modes });
    sendWs(ws, { t: 'presets', ...state.presets });
    sendWs(ws, { t: 'audio', ...state.audio });
    sendWs(ws, { t: 'deck', list: state.deck });
    sendWs(ws, { t: 'pcLive', items: state.pcLive });
    sendWs(ws, getVoiceSummaryMsg());
    sendWs(ws, getMediaMsg());
    sendFile(ws, 'pcMediaArt', state.media.art, MOCK_PNG);
  }
}

async function serveStatic(req, res, pathname) {
  let clean = decodeURIComponent(pathname);
  if (clean === '/') clean = '/index.html';
  const candidate = resolve(distDir, '.' + clean);
  const ext = extname(clean);

  try {
    const realDist = await realpath(distDir);
    let target = candidate;
    let info = await stat(target).catch(() => null);
    if (!info || !info.isFile()) {
      if (ext) {
        setSecurityHeaders(res, false);
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      target = join(realDist, 'index.html');
      info = await stat(target);
    }
    const realTarget = await realpath(target);
    if (!realTarget.startsWith(realDist + '/') && realTarget !== realDist) {
      setSecurityHeaders(res, false);
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const body = await readFile(realTarget);
    const mime = MIME[extname(realTarget)] ?? 'application/octet-stream';
    const isAsset = pathname.startsWith('/assets/');
    setSecurityHeaders(res, isAsset);
    res.writeHead(200, { 'Content-Type': mime });
    res.end(body);
  } catch {
    setSecurityHeaders(res, false);
    res.writeHead(404);
    res.end('dist/ not built. Run "npm run build" first.');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

  if (url.pathname === '/web/v1/pair' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const id = randomBytes(8).toString('hex');
      const code = `${randomInt(100, 999)} ${randomInt(100, 999)}`;
      const expires = Date.now() + 5 * 60_000;
      const entry = {
        id,
        name: String(body.name || 'iPhone').slice(0, 40),
        model: String(body.model || 'iPhone').slice(0, 40),
        code,
        expires,
        state: 'pending',
        waiters: [],
      };
      pairs.set(id, entry);

      setTimeout(() => {
        if (entry.state === 'pending') {
          entry.state = 'approved';
          for (const resolveWaiter of entry.waiters) resolveWaiter();
          entry.waiters = [];
        }
      }, PAIR_DELAY_MS);

      sendJson(
        res,
        200,
        { code, expires },
        { 'Set-Cookie': buildCookie(req, 'ii-pair', id, 300) },
      );
    } catch {
      sendJson(res, 400, { err: 'bad_arg' });
    }
    return;
  }

  if (url.pathname === '/web/v1/pair' && req.method === 'GET') {
    const cookies = parseCookies(req);
    const pairId = cookies['__Host-ii-pair'] || cookies['ii-pair'];
    const entry = pairId ? pairs.get(pairId) : null;
    if (!entry || Date.now() > entry.expires) {
      sendJson(res, 200, { state: 'expired' });
      return;
    }

    if (entry.state === 'pending') {
      await new Promise((r) => {
        const timer = setTimeout(r, 20_000);
        entry.waiters.push(() => {
          clearTimeout(timer);
          r();
        });
      });
    }

    if (entry.state === 'approved') {
      // Reuse the same session token if the client repeats the poll after a dropped response.
      if (!entry.sessionToken) {
        const sessionId = randomBytes(8).toString('hex');
        const token = `${sessionId}.${randomBytes(32).toString('hex')}`;
        sessions.set(token, { id: sessionId, name: entry.name, host: state.host });
        entry.sessionToken = token;
      }
      sendJson(
        res,
        200,
        { state: 'approved' },
        {
          'Set-Cookie': [
            buildCookie(req, 'ii-pair', '', 0),
            buildCookie(req, 'ii-web', entry.sessionToken, 34_560_000),
          ],
        },
      );
      return;
    }

    sendJson(res, 200, { state: entry.state });
    return;
  }

  if (url.pathname === '/web/v1/session' && req.method === 'GET') {
    const sess = getSessionFromReq(req);
    if (!sess) {
      sendJson(res, 401, { err: 'no_session' });
      return;
    }
    sendJson(res, 200, sess);
    return;
  }

  if (url.pathname === '/web/v1/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    const token = cookies['__Host-ii-web'] || cookies['ii-web'];
    if (token) {
      const sess = sessions.get(token);
      sessions.delete(token);
      if (sess) {
        const sock = activeSockets.get(sess.id);
        if (sock) {
          sock.close(4003, 'revoked');
          activeSockets.delete(sess.id);
        }
        closeMediaSlotsForDev(sess.id);
      }
    }
    setSecurityHeaders(res, false);
    res.writeHead(204, { 'Set-Cookie': buildCookie(req, 'ii-web', '', 0) });
    res.end();
    return;
  }

  if (req.method === 'GET') {
    await serveStatic(req, res, url.pathname);
    return;
  }

  setSecurityHeaders(res, false);
  res.writeHead(404);
  res.end('Not found');
});

const wss = new WebSocketServer({ noServer: true });

function closeMediaSlot(kind, reason = 'stopped', notify = false) {
  const slot = mediaSlots[kind];
  if (!slot) return;
  mediaSlots[kind] = null;
  if (slot.statsTimer) clearInterval(slot.statsTimer);
  if (slot.ws && slot.ws.readyState <= 1) {
    try {
      slot.ws.close(1000, reason);
    } catch {
      // Ignore already closed.
    }
  }
  if (notify) {
    const ctrl = activeSockets.get(slot.dev);
    if (ctrl) {
      sendWs(ctrl, { t: kind, state: 'stopped', reason, sid: slot.sid });
    }
  }
}

function closeMediaSlotsForDev(devId) {
  for (const kind of ['screen', 'camera', 'mic']) {
    if (mediaSlots[kind]?.dev === devId) {
      closeMediaSlot(kind, 'revoked', false);
    }
  }
}

function handleMediaUpgrade(kind, req, socket, head, sess) {
  wss.handleUpgrade(req, socket, head, (ws) => {
    let authed = false;
    let slot = null;
    const authTimer = setTimeout(() => {
      if (!authed) ws.close(1008, 'timeout');
    }, 5000);

    ws.on('close', () => {
      clearTimeout(authTimer);
      if (slot && mediaSlots[kind] === slot) {
        if (slot.statsTimer) {
          clearInterval(slot.statsTimer);
          slot.statsTimer = null;
        }
        if (slot.ws === ws) slot.ws = null;
      }
    });

    ws.on('message', (raw, isBinary) => {
      if (!authed) {
        if (isBinary) {
          ws.close(1008, 'expected_hello');
          return;
        }
        let msg;
        try {
          msg = JSON.parse(raw.toString('utf8'));
        } catch {
          ws.close(1008, 'bad_json');
          return;
        }
        const armed = mediaSlots[kind];
        if (
          msg.t !== 'hello' ||
          typeof msg.token !== 'string' ||
          !armed ||
          armed.token !== msg.token ||
          armed.dev !== sess.id
        ) {
          ws.close(1008, 'bad_token');
          return;
        }
        clearTimeout(authTimer);
        authed = true;
        slot = armed;
        if (slot.ws && slot.ws !== ws) {
          try {
            slot.ws.close(1000, 'replaced');
          } catch {
            // Ignore.
          }
        }
        slot.ws = ws;

        const ctrl = activeSockets.get(sess.id);
        if (kind === 'screen') {
          sendWs(ws, { t: 'encoder', encoder: 'nvenc', refresh: true });
          if (ctrl) sendWs(ctrl, { t: 'screen', state: 'live', encoder: 'nvenc' });
          if (slot.statsTimer) clearInterval(slot.statsTimer);
          slot.statsTimer = setInterval(() => {
            sendWs(ws, {
              t: 'stats',
              bitrate: 12_000_000,
              max: 12_000_000,
              kbps: 0,
              fps: 0,
              dropped: 0,
              encoder: 'nvenc',
              refresh: true,
              fec: null,
              cap: null,
              capmax: null,
            });
          }, 1000);
        }
        return;
      }

      if (isBinary) {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        if (kind === 'camera' && !slot.liveSent && buf.length >= 9 && buf[0] === 2) {
          slot.liveSent = true;
          const ctrl = activeSockets.get(sess.id);
          if (ctrl) sendWs(ctrl, { t: 'camera', state: 'live', device: '/dev/video9', sid: slot.sid });
        } else if (kind === 'mic' && !slot.liveSent && buf.length > 0) {
          slot.liveSent = true;
          const ctrl = activeSockets.get(sess.id);
          if (ctrl) sendWs(ctrl, { t: 'mic', state: 'live', sid: slot.sid });
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (kind === 'screen' && msg.t === 'ping' && typeof msg.id === 'number') {
        sendWs(ws, { t: 'pong', id: msg.id, now: Math.round(performance.now() * 1000) });
      } else if ((kind === 'camera' || kind === 'mic') && msg.t === 'bye') {
        closeMediaSlot(kind, 'stopped', true);
      }
    });
  });
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  const isEvents = url.pathname === '/web/v1/events';
  const mediaMatch = /^\/web\/v1\/(screen|camera|mic)$/.exec(url.pathname);
  if (!isEvents && !mediaMatch) {
    socket.destroy();
    return;
  }
  const sess = getSessionFromReq(req);
  if (!sess) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  if (mediaMatch) {
    handleMediaUpgrade(mediaMatch[1], req, socket, head, sess);
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    const prev = activeSockets.get(sess.id);
    if (prev && prev !== ws) {
      prev.close(4001, 'replaced');
    }
    activeSockets.set(sess.id, ws);
    pushInitialState(ws);

    ws.on('close', () => {
      if (activeSockets.get(sess.id) === ws) activeSockets.delete(sess.id);
      state.lyricsWatchers.delete(ws);
      state.queueWatchers.delete(ws);
      state.displayWatchers.delete(ws);
      state.focusWatchers.delete(ws);
      state.voiceWatchers.delete(ws);
      state.clipHistoryWatchers.delete(ws);
      const perfTimer = state.perfWatchers.get(ws);
      if (perfTimer) {
        clearInterval(perfTimer);
        state.perfWatchers.delete(ws);
      }
    });

    let incomingFile = null;

    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        if (!incomingFile) return;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        incomingFile.received += buf.length;
        if (incomingFile.received > incomingFile.size) {
          sendWs(ws, { t: 'err', id: incomingFile.id, code: 'write' });
          incomingFile = null;
        } else if (incomingFile.received === incomingFile.size) {
          sendWs(ws, { t: 'ok', id: incomingFile.id });
          incomingFile = null;
        }
        return;
      }
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.t === 'file') {
        const size = Number(msg.size ?? 0);
        if (size <= 0) {
          incomingFile = null;
          sendWs(ws, { t: 'err', id: msg.id, code: 'bad_arg' });
        } else if (size > 64 * 1024 * 1024) {
          sendWs(ws, { t: 'err', id: msg.id, code: 'too_large' });
        } else {
          incomingFile = { id: msg.id, size, received: 0 };
        }
        return;
      }
      handleWsMessage(ws, msg, sess.id);
    });
  });
});

function handleWsMessage(ws, msg, sessId) {
  const replyOk = () => typeof msg.id === 'number' && sendWs(ws, { t: 'ok', id: msg.id });
  const replyErr = (code) => typeof msg.id === 'number' && sendWs(ws, { t: 'err', id: msg.id, code });

  if (msg.t === 'ping') {
    sendWs(ws, { t: 'pong', id: msg.id });
    return;
  }

  if (msg.t === 'icons' && Array.isArray(msg.names)) {
    const paths = {};
    for (const name of msg.names.slice(0, 64)) {
      // Minimal circle dot path in 0..960 box for unknown mock icons.
      paths[name] = 'M480,240 A240,240 0 1,0 480,720 A240,240 0 1,0 480,240 Z';
    }
    sendWs(ws, { t: 'icons', paths });
    return;
  }

  if (msg.t === 'caps') {
    if (!state.locked) {
      sendWs(ws, { t: 'pcLive', items: state.pcLive });
    }
    return;
  }

  if (msg.t === 'pad' || msg.t === 'kbd') {
    return;
  }

  if (msg.t === 'present') {
    if (msg.a === 'start') {
      sendWs(ws, { t: 'present', aspect: 16 / 9 });
    }
    return;
  }

  if (msg.t === 'screen') {
    if (msg.a === 'monitors') {
      sendWs(ws, { t: 'screen', monitors: state.monitors });
      return;
    }
    if (msg.a === 'start') {
      if (state.locked) {
        sendWs(ws, { t: 'screen', err: 'locked' });
        return;
      }
      closeMediaSlot('screen', 'stopped', false);
      const token = randomBytes(16).toString('hex');
      const sid = mediaSidSeq++;
      const mode = msg.mode === 'extend' ? 'extend' : 'mirror';
      const orient = msg.orient === 'portrait' ? 'portrait' : 'landscape';
      const w = mode === 'extend' ? Number(msg.w || 1280) : 1920;
      const h = mode === 'extend' ? Number(msg.h || 720) : 1080;
      mediaSlots.screen = { token, dev: sessId, sid, ws: null, statsTimer: null };
      sendWs(ws, { t: 'screen', state: 'starting' });
      sendWs(ws, {
        t: 'screen',
        state: 'ready',
        transport: 'wifi',
        token,
        w,
        h,
        mode,
        output: msg.output || 'DP-1',
        orient,
        screens: state.monitors.length,
      });
      sendWs(ws, {
        t: 'screen',
        workspaces: state.workspaces.list.map((wItem) => ({
          id: wItem.id,
          name: String(wItem.id),
          active: wItem.id === state.workspaces.active,
          windows: wItem.windows,
        })),
        windows: [
          { addr: '0x101', cls: 'firefox', title: 'Firefox', active: true, ws: state.workspaces.active },
          { addr: '0x102', cls: 'kitty', title: 'Terminal', active: false, ws: state.workspaces.active },
        ],
        family: 'ii',
        savedFamily: '',
        floatWindows: false,
      });
      return;
    }
    if (msg.a === 'stop') {
      closeMediaSlot('screen', 'stopped', false);
      sendWs(ws, { t: 'screen', state: 'stopped', reason: 'stopped' });
      return;
    }
    if (msg.a === 'switch') {
      sendWs(ws, { t: 'screen', state: 'size', w: 1920, h: 1080, output: 'HDMI-A-1' });
      return;
    }
    if (msg.a === 'orient') {
      const orient = msg.to === 'portrait' ? 'portrait' : 'landscape';
      sendWs(ws, {
        t: 'screen',
        state: 'size',
        w: orient === 'portrait' ? 1080 : 1920,
        h: orient === 'portrait' ? 1920 : 1080,
        output: 'II-PHONE',
        orient,
      });
      return;
    }
    if (msg.a === 'audio') {
      sendWs(ws, { t: 'screen', audio: Boolean(msg.on) });
      return;
    }
    return;
  }

  if (msg.t === 'camera') {
    if (msg.a === 'start') {
      if (state.locked) {
        sendWs(ws, { t: 'camera', err: 'disabled' });
        return;
      }
      closeMediaSlot('camera', 'stopped', false);
      const token = randomBytes(16).toString('hex');
      const sid = mediaSidSeq++;
      mediaSlots.camera = { token, dev: sessId, sid, ws: null, liveSent: false };
      sendWs(ws, { t: 'camera', state: 'ready', token, sid, usb: false });
      return;
    }
    if (msg.a === 'stop') {
      const sid = mediaSlots.camera?.sid ?? 0;
      closeMediaSlot('camera', 'stopped', false);
      sendWs(ws, { t: 'camera', state: 'stopped', reason: 'stopped', sid });
      return;
    }
    return;
  }

  if (msg.t === 'mic') {
    if (msg.a === 'start') {
      if (state.locked) {
        sendWs(ws, { t: 'mic', err: 'disabled' });
        return;
      }
      closeMediaSlot('mic', 'stopped', false);
      const token = randomBytes(16).toString('hex');
      const sid = mediaSidSeq++;
      mediaSlots.mic = { token, dev: sessId, sid, ws: null, liveSent: false };
      sendWs(ws, { t: 'mic', state: 'ready', token, sid });
      return;
    }
    if (msg.a === 'stop') {
      const sid = mediaSlots.mic?.sid ?? 0;
      closeMediaSlot('mic', 'stopped', false);
      sendWs(ws, { t: 'mic', state: 'stopped', reason: 'stopped', sid });
      return;
    }
    return;
  }

  if (msg.t === 'sub' || msg.t === 'unsub') {
    const on = msg.t === 'sub' && msg.on !== false;
    if (msg.what === 'display') {
      if (on) {
        state.displayWatchers.add(ws);
        sendWs(ws, { t: 'display', ...state.display });
      } else {
        state.displayWatchers.delete(ws);
      }
    } else if (msg.what === 'focus') {
      if (on) {
        state.focusWatchers.add(ws);
        sendWs(ws, { t: 'focus', class: 'firefox', open: ['firefox', 'kitty', 'code'] });
      } else {
        state.focusWatchers.delete(ws);
      }
    } else if (msg.what === 'perf') {
      const existing = state.perfWatchers.get(ws);
      if (existing) clearInterval(existing);
      if (on) {
        sendWs(ws, getPerfSample());
        const timer = setInterval(() => sendWs(ws, getPerfSample()), 1000);
        state.perfWatchers.set(ws, timer);
      } else {
        state.perfWatchers.delete(ws);
      }
    } else if (msg.what === 'clipHistory') {
      if (on) state.clipHistoryWatchers.add(ws);
      else state.clipHistoryWatchers.delete(ws);
    } else if (msg.what === 'voice') {
      if (on) {
        state.voiceWatchers.add(ws);
        sendWs(ws, { t: 'voice', ...state.voice });
        sendWs(ws, { t: 'voiceSpeak', ids: ['u2'] });
      } else {
        state.voiceWatchers.delete(ws);
      }
    }
    return;
  }

  if (msg.t === 'get') {
    if (msg.what === 'timers') {
      sendWs(ws, {
        t: 'timers',
        presets: [60, 300, 600, 1500],
        pomodoro: { focus: 1500, breakTime: 300, longBreak: 900, cycles: 4 },
      });
    } else if (msg.what === 'clipHistory') {
      if (state.locked) {
        sendWs(ws, { t: 'err', code: 'locked', what: 'clipHistory' });
        return;
      }
      const off = Math.max(0, Number(msg.offset ?? 0));
      const lim = Math.max(1, Math.min(100, Number(msg.limit ?? 50)));
      sendWs(ws, {
        t: 'clipHistory',
        offset: off,
        total: state.clipHistory.length,
        list: state.clipHistory.slice(off, off + lim),
      });
    } else if (msg.what === 'clipThumbs' && Array.isArray(msg.ids)) {
      const b64 = MOCK_PNG.toString('base64');
      for (const id of msg.ids.slice(0, 24)) {
        sendWs(ws, { t: 'clipThumb', id: String(id), png: b64 });
      }
    }
    return;
  }

  if (msg.t !== 'cmd') return;

  const { a, arg } = msg;

  if (a === 'unlock') {
    if (arg === UNLOCK_PASSWORD) {
      state.locked = false;
      state.actionsOn.delete('lock');
      replyOk();
      // Real shell only sends `state` on unlock, not the other topics.
      broadcastAll(getStateMsg());
    } else {
      replyErr('wrong_password');
    }
    return;
  }

  if (a === 'lock') {
    state.locked = true;
    state.actionsOn.add('lock');
    replyOk();
    broadcastAll(getStateMsg());
    return;
  }

  if (state.locked && a !== 'lockAod') {
    replyErr('locked');
    return;
  }

  if (a === 'lockAod' || a === 'oledSaver' || a === 'mediaMode' || a === 'scratchpad') {
    if (state.actionsOn.has(a)) state.actionsOn.delete(a);
    else state.actionsOn.add(a);
    replyOk();
    broadcastAll(getStateMsg());
    return;
  }

  if (a === 'workspace' && typeof arg === 'number') {
    state.workspaces.active = arg;
    replyOk();
    broadcastAll({ t: 'workspaces', ...state.workspaces });
    return;
  }

  if (a === 'mode' && typeof arg === 'string') {
    state.modes.active = state.modes.active === arg ? '' : arg;
    replyOk();
    broadcastAll({ t: 'modes', ...state.modes });
    return;
  }

  if (a === 'preset' && typeof arg === 'string') {
    state.presets.active = arg;
    state.themeDark = arg !== 'Warm Dawn';
    replyOk();
    broadcastAll({ t: 'presets', ...state.presets });
    broadcastAll(getThemeMsg());
    return;
  }

  if (a === 'volume' && arg && typeof arg.id === 'number' && typeof arg.vol === 'number') {
    const vol = Math.max(0, Math.min(1, arg.vol));
    for (const list of [state.audio.outputs, state.audio.inputs, state.audio.apps]) {
      const node = list.find((n) => n.id === arg.id);
      if (node) node.vol = vol;
    }
    replyOk();
    broadcastAll({ t: 'audio', ...state.audio });
    return;
  }

  if (a === 'mute' && arg && typeof arg.id === 'number' && typeof arg.mute === 'boolean') {
    for (const list of [state.audio.outputs, state.audio.inputs, state.audio.apps]) {
      const node = list.find((n) => n.id === arg.id);
      if (node) node.mute = arg.mute;
    }
    replyOk();
    broadcastAll({ t: 'audio', ...state.audio });
    return;
  }

  if (a === 'default' && typeof arg === 'number') {
    if (state.audio.outputs.some((n) => n.id === arg)) state.audio.out = arg;
    if (state.audio.inputs.some((n) => n.id === arg)) state.audio.in = arg;
    replyOk();
    broadcastAll({ t: 'audio', ...state.audio });
    return;
  }

  if (a === 'eeBypass' && typeof arg === 'boolean') {
    state.audio.ee.on = !arg;
    replyOk();
    broadcastAll({ t: 'audio', ...state.audio });
    return;
  }

  if (a === 'eePreset' && typeof arg === 'string') {
    state.audio.ee.preset = arg;
    replyOk();
    broadcastAll({ t: 'audio', ...state.audio });
    return;
  }

  if (a === 'power' && (arg === 'reboot' || arg === 'poweroff')) {
    replyOk();
    return;
  }

  if (a === 'brightness' && typeof arg === 'number') {
    state.display.brightness = Math.max(state.display.floor, Math.min(1, arg));
    replyOk();
    for (const dSock of state.displayWatchers) sendWs(dSock, { t: 'display', ...state.display });
    return;
  }

  if (a === 'night' && typeof arg === 'boolean') {
    state.display.night = arg;
    replyOk();
    for (const dSock of state.displayWatchers) sendWs(dSock, { t: 'display', ...state.display });
    return;
  }

  if (a === 'nightTemp' && typeof arg === 'number') {
    state.display.temp = Math.max(1200, Math.min(6500, Math.round(arg)));
    replyOk();
    for (const dSock of state.displayWatchers) sendWs(dSock, { t: 'display', ...state.display });
    return;
  }

  if (a === 'deck' && typeof arg === 'string') {
    const item = state.deck.find((d) => d.id === arg);
    if (!item) {
      replyErr('not_found');
      return;
    }
    if (item.toggle) {
      if (state.actionsOn.has(item.id)) state.actionsOn.delete(item.id);
      else state.actionsOn.add(item.id);
      broadcastAll(getStateMsg());
    }
    replyOk();
    return;
  }

  if (a === 'live' && arg && typeof arg.id === 'string') {
    const item = state.pcLive.find((i) => i.id === arg.id);
    if (item) {
      if (arg.action === 'pause') {
        item.remaining = Math.max(0, (item.end ?? Date.now()) - Date.now());
        item.paused = true;
        item.actions = [{ id: 'resume', label: 'Resume' }];
      } else if (arg.action === 'resume') {
        item.end = Date.now() + (item.remaining ?? 60_000);
        item.paused = false;
        item.actions = [{ id: 'pause', label: 'Pause' }];
      } else if (arg.action === 'stop') {
        state.pcLive = state.pcLive.filter((i) => i.id !== arg.id);
      }
      broadcastAll({ t: 'pcLive', items: state.pcLive });
    }
    replyOk();
    return;
  }

  if (a === 'focus' && arg && typeof arg.a === 'string') {
    if (arg.a === 'timerStart' && typeof arg.seconds === 'number') {
      const id = `t${Date.now()}`;
      const total = Math.max(1000, Math.round(arg.seconds * 1000));
      state.pcLive.push({
        id,
        kind: 'timer',
        title: typeof arg.label === 'string' && arg.label ? arg.label : 'Timer',
        total,
        end: Date.now() + total,
        paused: false,
        actions: [{ id: 'pause', label: 'Pause' }],
      });
    } else if (arg.a === 'timer' && typeof arg.id === 'string') {
      const idx = state.pcLive.findIndex((i) => i.id === arg.id);
      if (idx >= 0) {
        const it = state.pcLive[idx];
        if (arg.op === 'remove') state.pcLive.splice(idx, 1);
        else if (arg.op === 'pause') {
          it.remaining = Math.max(0, (it.end ?? Date.now()) - Date.now());
          it.paused = true;
        } else if (arg.op === 'resume') {
          it.end = Date.now() + (it.remaining ?? 60_000);
          it.paused = false;
        } else if (arg.op === 'extend') {
          const addMs = (Number(arg.seconds ?? 60)) * 1000;
          if (it.paused) it.remaining = (it.remaining ?? 0) + addMs;
          else it.end = (it.end ?? Date.now()) + addMs;
        }
      }
    } else if (arg.a === 'pomodoro') {
      const pomo = state.pcLive.find((i) => i.id === 'pomodoro');
      if (arg.op === 'start' && !pomo) {
        state.pcLive.unshift({
          id: 'pomodoro',
          kind: 'timer',
          title: 'Pomodoro',
          phase: 'focus',
          cycle: 0,
          cycles: 4,
          total: 1500_000,
          end: Date.now() + 1500_000,
          paused: false,
          actions: [{ id: 'pause', label: 'Pause' }],
        });
      } else if (pomo) {
        if (arg.op === 'pause') {
          pomo.remaining = Math.max(0, (pomo.end ?? Date.now()) - Date.now());
          pomo.paused = true;
        } else if (arg.op === 'resume') {
          pomo.end = Date.now() + (pomo.remaining ?? 60_000);
          pomo.paused = false;
        } else if (arg.op === 'reset') {
          state.pcLive = state.pcLive.filter((i) => i.id !== 'pomodoro');
        } else if (arg.op === 'skip') {
          pomo.phase = pomo.phase === 'focus' ? 'break' : 'focus';
          pomo.total = pomo.phase === 'focus' ? 1500_000 : 300_000;
          pomo.end = Date.now() + pomo.total;
          pomo.paused = false;
        }
      }
    } else if (arg.a === 'stopwatch') {
      const sw = state.pcLive.find((i) => i.id === 'stopwatch');
      if (arg.op === 'start' && !sw) {
        state.pcLive.push({
          id: 'stopwatch',
          kind: 'stopwatch',
          title: 'Stopwatch',
          start: Date.now(),
          paused: false,
          laps: [],
        });
      } else if (sw) {
        if (arg.op === 'pause') {
          sw.elapsedMs = Math.max(0, Date.now() - (sw.start ?? Date.now()));
          sw.paused = true;
        } else if (arg.op === 'resume') {
          sw.start = Date.now() - (sw.elapsedMs ?? 0);
          sw.paused = false;
        } else if (arg.op === 'lap') {
          sw.laps = [...(sw.laps ?? []), Math.max(0, Date.now() - (sw.start ?? Date.now()))];
        } else if (arg.op === 'reset') {
          state.pcLive = state.pcLive.filter((i) => i.id !== 'stopwatch');
        }
      }
    }
    replyOk();
    broadcastAll({ t: 'pcLive', items: state.pcLive });
    return;
  }

  if (a === 'clip' && arg && typeof arg.text === 'string') {
    state.clipHistory.unshift({
      id: `c${Date.now()}`,
      text: arg.text.slice(0, 200),
      image: false,
      pinned: false,
    });
    replyOk();
    for (const cSock of state.clipHistoryWatchers) sendWs(cSock, { t: 'clipHistoryChanged' });
    return;
  }

  if (a === 'clipCopyPc' && typeof arg === 'string') {
    replyOk();
    return;
  }

  if (a === 'clipPull' && typeof arg === 'string') {
    const entry = state.clipHistory.find((e) => e.id === arg);
    if (!entry) {
      replyErr('not_found');
      return;
    }
    sendWs(ws, { t: 'clip', text: entry.text });
    replyOk();
    return;
  }

  if (a === 'share' && arg && typeof arg.to === 'string' && typeof arg.text === 'string') {
    replyOk();
    return;
  }

  if (a === 'voice' && arg && typeof arg.a === 'string') {
    if (arg.a === 'mute') {
      state.voice.self.mute = typeof arg.on === 'boolean' ? arg.on : !state.voice.self.mute;
      const selfUser = state.voice.users.find((u) => u.id === state.voice.self.id);
      if (selfUser) selfUser.mute = state.voice.self.mute;
    } else if (arg.a === 'deaf') {
      state.voice.self.deaf = typeof arg.on === 'boolean' ? arg.on : !state.voice.self.deaf;
      const selfUser = state.voice.users.find((u) => u.id === state.voice.self.id);
      if (selfUser) selfUser.deaf = state.voice.self.deaf;
    } else if (arg.a === 'mode' && typeof arg.mode === 'string') {
      state.voice.self.mode = arg.mode;
    } else if (arg.a === 'userVolume' && typeof arg.id === 'string' && typeof arg.vol === 'number') {
      const u = state.voice.users.find((x) => x.id === arg.id);
      if (u) u.volume = Math.max(0, Math.min(200, Math.round(arg.vol)));
    } else if (arg.a === 'userMute' && typeof arg.id === 'string' && typeof arg.mute === 'boolean') {
      const u = state.voice.users.find((x) => x.id === arg.id);
      if (u) u.localMute = arg.mute;
    }
    replyOk();
    broadcastAll(getVoiceSummaryMsg());
    for (const vSock of state.voiceWatchers) sendWs(vSock, { t: 'voice', ...state.voice });
    return;
  }

  if (a === 'pcMedia' && arg && typeof arg.a === 'string') {
    const pos = currentMediaPosition();
    if (arg.a === 'play') {
      state.media.position = pos;
      state.media.playing = true;
      state.media.updatedAt = Date.now();
    } else if (arg.a === 'pause') {
      state.media.position = pos;
      state.media.playing = false;
      state.media.updatedAt = Date.now();
    } else if (arg.a === 'toggle') {
      state.media.position = pos;
      state.media.playing = !state.media.playing;
      state.media.updatedAt = Date.now();
    } else if (arg.a === 'seek' && typeof arg.value === 'number') {
      state.media.position = Math.max(0, Math.min(state.media.length, Math.round(arg.value)));
      state.media.updatedAt = Date.now();
    } else if (arg.a === 'next' || arg.a === 'previous') {
      const delta = arg.a === 'next' ? 1 : -1;
      state.queueIndex = (state.queueIndex + delta + state.queue.length) % state.queue.length;
      const item = state.queue[state.queueIndex];
      state.media.title = item.title;
      state.media.artist = item.artist;
      state.media.length = item.length;
      state.media.art = item.art;
      state.media.position = 0;
      state.media.updatedAt = Date.now();
    }
    replyOk();
    broadcastAll(getMediaMsg());
    for (const qSock of state.queueWatchers) sendWs(qSock, getQueueMsg());
    return;
  }

  if (a === 'pcLyrics' && arg && arg.a === 'watch') {
    if (arg.on) {
      state.lyricsWatchers.add(ws);
      sendWs(ws, getLyricsMsg());
    } else {
      state.lyricsWatchers.delete(ws);
    }
    replyOk();
    return;
  }

  if (a === 'pcQueue' && arg) {
    if (arg.a === 'watch') {
      if (arg.on) {
        state.queueWatchers.add(ws);
        sendWs(ws, getQueueMsg());
      } else {
        state.queueWatchers.delete(ws);
      }
      replyOk();
      return;
    }
    if (arg.a === 'select' && typeof arg.id === 'string') {
      const idx = state.queue.findIndex((i) => i.id === arg.id);
      if (idx >= 0) {
        state.queueIndex = idx;
        const item = state.queue[idx];
        state.media.title = item.title;
        state.media.artist = item.artist;
        state.media.length = item.length;
        state.media.art = item.art;
        state.media.position = 0;
        state.media.playing = true;
        state.media.updatedAt = Date.now();
        replyOk();
        broadcastAll(getMediaMsg());
        for (const qSock of state.queueWatchers) sendWs(qSock, getQueueMsg());
      } else {
        replyErr('not_found');
      }
      return;
    }
    if (arg.a === 'art' && Array.isArray(arg.keys)) {
      for (const key of arg.keys.slice(0, 64)) {
        sendFile(ws, 'pcQueueArt', String(key), MOCK_PNG);
      }
      replyOk();
      return;
    }
  }

  replyErr('unknown_action');
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`ii tools mock server listening on http://127.0.0.1:${PORT} (pair delay ${PAIR_DELAY_MS} ms, unlock password "${UNLOCK_PASSWORD}")`);
});
