import { computed, signal } from '@preact/signals';
import type {
  AudioMsg,
  CameraMsg,
  ClipHistoryEntry,
  ClipMsg,
  DeckItem,
  DisplayMsg,
  FocusMsg,
  HelloMsg,
  IncomingMsg,
  MicMsg,
  ModesMsg,
  PcLiveItem,
  PcLyricsMsg,
  PcMediaOn,
  PcMonitor,
  PcQueueOn,
  PerfMsg,
  PresetsMsg,
  ReceivedFile,
  ScreenMsg,
  ScreenWindow,
  ScreenWorkspace,
  SessionInfo,
  SocketStatus,
  ThemeMsg,
  TimersMsg,
  VoiceEventMsg,
  VoiceMsg,
  VoiceSummaryMsg,
  WorkspacesMsg,
} from './types';

export const sessionSig = signal<SessionInfo | null>(null);
export const socketStatusSig = signal<SocketStatus>('offline');
export const socketReasonSig = signal<string>('');

export const helloSig = signal<HelloMsg | null>(null);
export const activeStateSig = signal<string[]>([]);
export const workspacesSig = signal<WorkspacesMsg | null>(null);
export const modesSig = signal<ModesMsg | null>(null);
export const presetsSig = signal<PresetsMsg | null>(null);
export const audioSig = signal<AudioMsg | null>(null);
export const pcMediaSig = signal<PcMediaOn | null>(null);
export const pcLyricsSig = signal<PcLyricsMsg | null>(null);
export const pcQueueSig = signal<PcQueueOn | null>(null);
export const themeSig = signal<ThemeMsg | null>(null);
export const displaySig = signal<DisplayMsg | null>(null);
export const deckSig = signal<DeckItem[]>([]);
export const focusSig = signal<FocusMsg | null>(null);
export const padErrSig = signal<string | null>(null);
export const presentAspectSig = signal<number | null>(null);
export const presentErrSig = signal<string | null>(null);
export const perfSig = signal<PerfMsg | null>(null);
export const pcLiveSig = signal<PcLiveItem[]>([]);
export const timersSig = signal<TimersMsg | null>(null);
export const clipLatestSig = signal<{ seq: number; msg: ClipMsg } | null>(null);
export const clipHistorySig = signal<{ total: number; entries: ClipHistoryEntry[] }>({ total: 0, entries: [] });
export const clipHistoryErrSig = signal<string | null>(null);
export const clipHistoryChangedSeqSig = signal<number>(0);
export const clipThumbsSig = signal<Record<string, string>>({});
export const voiceSummarySig = signal<VoiceSummaryMsg | null>(null);
export const voiceSig = signal<VoiceMsg | null>(null);
export const voiceSpeakSig = signal<string[]>([]);
export const voiceEventSig = signal<{ seq: number; ev: VoiceEventMsg } | null>(null);

// Phase 3: screen, camera, microphone control messages.
export const screenMonitorsSig = signal<PcMonitor[]>([]);
export const screenWorkspacesSig = signal<ScreenWorkspace[]>([]);
export const screenWindowsSig = signal<ScreenWindow[]>([]);
export const screenAudioOnSig = signal<boolean>(false);
export const screenEventSig = signal<{ seq: number; msg: ScreenMsg } | null>(null);
export const cameraEventSig = signal<{ seq: number; msg: CameraMsg } | null>(null);
export const micEventSig = signal<{ seq: number; msg: MicMsg } | null>(null);

// Object URLs for received binary images, revoked when replaced or cleared.
export const mediaArtUrlsSig = signal<Record<string, string>>({});
export const queueArtUrlsSig = signal<Record<string, string>>({});
export const voiceAvatarUrlsSig = signal<Record<string, string>>({});
export const wallpaperUrlSig = signal<string | null>(null);
export const wallpaperHashSig = signal<string | null>(null);

// Runtime Material Symbol paths fetched from the helper via `icons` message.
export const dynamicIconsSig = signal<Record<string, string>>({});

export const isLockedSig = computed(() => activeStateSig.value.includes('lock'));
export const isOnlineSig = computed(() => socketStatusSig.value === 'online' && helloSig.value !== null);

export function hasCap(cap: string): boolean {
  return helloSig.value?.caps.includes(cap) ?? false;
}

export function canScreenMirror(): boolean {
  return hasCap('screen') && (hasCap('screenMirror') || !hasCap('screenExtend'));
}

export function canScreenExtend(): boolean {
  return hasCap('screen') && (hasCap('screenExtend') || !hasCap('screenMirror'));
}

export function supportsShareTarget(target: string): boolean {
  const list = helloSig.value?.shareTargets;
  return !list || list.includes(target);
}

const mediaArtCache = new Map<string, string>();
const queueArtCache = new Map<string, string>();
const voiceAvatarCache = new Map<string, string>();
let clipSeq = 0;
let voiceEventSeq = 0;
let screenEventSeq = 0;
let cameraEventSeq = 0;
let micEventSeq = 0;

function revokeUrl(url: string | null | undefined): void {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

export function handleIncomingMessage(msg: IncomingMsg, onTheme?: (t: ThemeMsg) => void): void {
  switch (msg.t) {
    case 'hello':
      helloSig.value = msg;
      break;
    case 'state':
      // Keep topic signals across lock/unlock; the UI hides them while locked because the shell only resends `state` on unlock.
      activeStateSig.value = msg.on;
      break;
    case 'workspaces':
      workspacesSig.value = msg;
      break;
    case 'modes':
      modesSig.value = msg;
      break;
    case 'presets':
      presetsSig.value = msg;
      break;
    case 'audio':
      audioSig.value = msg;
      break;
    case 'pcMedia':
      if (msg.on) {
        pcMediaSig.value = msg;
        if (pcLyricsSig.value && msg.track && pcLyricsSig.value.track !== msg.track) {
          pcLyricsSig.value = null;
        }
      } else {
        pcMediaSig.value = null;
        pcLyricsSig.value = null;
        pcQueueSig.value = null;
      }
      break;
    case 'pcLyrics':
      if (!pcMediaSig.value?.track || pcMediaSig.value.track === msg.track) {
        pcLyricsSig.value = msg;
      }
      break;
    case 'pcQueue':
      pcQueueSig.value = msg.on ? msg : null;
      break;
    case 'look':
      wallpaperHashSig.value = msg.wall;
      break;
    case 'theme':
      themeSig.value = msg;
      onTheme?.(msg);
      break;
    case 'icons':
      if (msg.paths && typeof msg.paths === 'object') {
        dynamicIconsSig.value = { ...dynamicIconsSig.value, ...msg.paths };
      }
      break;
    case 'display':
      displaySig.value = msg;
      break;
    case 'deck':
      deckSig.value = Array.isArray(msg.list) ? msg.list : [];
      break;
    case 'focus':
      focusSig.value = msg;
      break;
    case 'pad':
      padErrSig.value = msg.err;
      break;
    case 'present':
      if (typeof msg.aspect === 'number' && msg.aspect > 0) {
        presentAspectSig.value = msg.aspect;
      }
      if (msg.err) {
        presentErrSig.value = msg.err;
      }
      break;
    case 'perf':
      perfSig.value = msg;
      break;
    case 'pcLive':
      pcLiveSig.value = Array.isArray(msg.items) ? msg.items : [];
      break;
    case 'timers':
      timersSig.value = msg;
      break;
    case 'clip':
      clipLatestSig.value = { seq: ++clipSeq, msg };
      break;
    case 'clipHistory': {
      clipHistoryErrSig.value = null;
      const incoming = Array.isArray(msg.list) ? msg.list : [];
      if (msg.offset <= 0) {
        clipHistorySig.value = { total: msg.total, entries: incoming };
      } else {
        const prev = clipHistorySig.value.entries;
        const seen = new Set(prev.map((e) => e.id));
        const merged = [...prev, ...incoming.filter((e) => !seen.has(e.id))];
        clipHistorySig.value = { total: msg.total, entries: merged };
      }
      break;
    }
    case 'clipThumb':
      if (msg.id && msg.png) {
        clipThumbsSig.value = { ...clipThumbsSig.value, [msg.id]: `data:image/png;base64,${msg.png}` };
      }
      break;
    case 'clipHistoryChanged':
      clipHistoryChangedSeqSig.value = clipHistoryChangedSeqSig.value + 1;
      break;
    case 'err':
      if (msg.what === 'clipHistory') {
        clipHistoryErrSig.value = msg.code || 'error';
      }
      break;
    case 'voiceSummary':
      voiceSummarySig.value = msg;
      break;
    case 'voice':
      voiceSig.value = msg;
      break;
    case 'voiceSpeak':
      voiceSpeakSig.value = Array.isArray(msg.ids) ? msg.ids : [];
      break;
    case 'voiceEvent':
      voiceEventSig.value = { seq: ++voiceEventSeq, ev: msg };
      break;
    case 'screen':
      if (Array.isArray(msg.monitors)) {
        screenMonitorsSig.value = msg.monitors;
      }
      if (Array.isArray(msg.workspaces)) {
        screenWorkspacesSig.value = msg.workspaces;
      }
      if (Array.isArray(msg.windows)) {
        screenWindowsSig.value = msg.windows;
      }
      if (typeof msg.audio === 'boolean') {
        screenAudioOnSig.value = msg.audio;
      }
      if (msg.state || msg.err) {
        screenEventSig.value = { seq: ++screenEventSeq, msg };
      }
      break;
    case 'camera':
      cameraEventSig.value = { seq: ++cameraEventSeq, msg };
      break;
    case 'mic':
      micEventSig.value = { seq: ++micEventSeq, msg };
      break;
    default:
      break;
  }
}

export function handleIncomingFile(file: ReceivedFile): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const { purpose, name } = file.header;
  const url = URL.createObjectURL(file.blob);

  if (purpose === 'pcMediaArt') {
    const prev = mediaArtCache.get(name);
    if (prev) revokeUrl(prev);
    mediaArtCache.set(name, url);
    if (mediaArtCache.size > 16) {
      const firstKey = mediaArtCache.keys().next().value;
      if (firstKey !== undefined) {
        revokeUrl(mediaArtCache.get(firstKey));
        mediaArtCache.delete(firstKey);
      }
    }
    mediaArtUrlsSig.value = Object.fromEntries(mediaArtCache);
  } else if (purpose === 'pcQueueArt') {
    const prev = queueArtCache.get(name);
    if (prev) revokeUrl(prev);
    queueArtCache.set(name, url);
    if (queueArtCache.size > 80) {
      const firstKey = queueArtCache.keys().next().value;
      if (firstKey !== undefined) {
        revokeUrl(queueArtCache.get(firstKey));
        queueArtCache.delete(firstKey);
      }
    }
    queueArtUrlsSig.value = Object.fromEntries(queueArtCache);
  } else if (purpose === 'voiceAvatar') {
    const prev = voiceAvatarCache.get(name);
    if (prev) revokeUrl(prev);
    voiceAvatarCache.set(name, url);
    if (voiceAvatarCache.size > 64) {
      const firstKey = voiceAvatarCache.keys().next().value;
      if (firstKey !== undefined) {
        revokeUrl(voiceAvatarCache.get(firstKey));
        voiceAvatarCache.delete(firstKey);
      }
    }
    voiceAvatarUrlsSig.value = Object.fromEntries(voiceAvatarCache);
  } else if (purpose === 'look') {
    revokeUrl(wallpaperUrlSig.value);
    wallpaperUrlSig.value = url;
    wallpaperHashSig.value = name;
  } else {
    revokeUrl(url);
  }
}

/** Clears private content when the PC locks while keeping hello/state/theme intact. */
export function clearSensitiveTopics(): void {
  pcMediaSig.value = null;
  pcLyricsSig.value = null;
  pcQueueSig.value = null;
  workspacesSig.value = null;
  modesSig.value = null;
  presetsSig.value = null;
  audioSig.value = null;
  displaySig.value = null;
  deckSig.value = [];
  focusSig.value = null;
  perfSig.value = null;
  pcLiveSig.value = [];
  timersSig.value = null;
  clipHistorySig.value = { total: 0, entries: [] };
  clipHistoryErrSig.value = null;
  clipThumbsSig.value = {};
  voiceSummarySig.value = null;
  voiceSig.value = null;
  voiceSpeakSig.value = [];
  voiceEventSig.value = null;
  screenMonitorsSig.value = [];
  screenWorkspacesSig.value = [];
  screenWindowsSig.value = [];
  screenAudioOnSig.value = false;
  screenEventSig.value = null;
  cameraEventSig.value = null;
  micEventSig.value = null;
}

/** Resets all live topics on logout or revocation. */
export function clearAllTopics(): void {
  helloSig.value = null;
  activeStateSig.value = [];
  padErrSig.value = null;
  presentAspectSig.value = null;
  presentErrSig.value = null;
  clipLatestSig.value = null;
  clearSensitiveTopics();
  for (const url of mediaArtCache.values()) revokeUrl(url);
  mediaArtCache.clear();
  mediaArtUrlsSig.value = {};
  for (const url of queueArtCache.values()) revokeUrl(url);
  queueArtCache.clear();
  queueArtUrlsSig.value = {};
  for (const url of voiceAvatarCache.values()) revokeUrl(url);
  voiceAvatarCache.clear();
  voiceAvatarUrlsSig.value = {};
  revokeUrl(wallpaperUrlSig.value);
  wallpaperUrlSig.value = null;
  wallpaperHashSig.value = null;
}

export function getKnownHaveHashes(): Record<string, string[]> {
  const have: Record<string, string[]> = {};
  if (wallpaperHashSig.value) have.look = [wallpaperHashSig.value];
  if (mediaArtCache.size > 0) have.pcMediaArt = Array.from(mediaArtCache.keys());
  if (voiceAvatarCache.size > 0) have.voiceAvatar = Array.from(voiceAvatarCache.keys());
  return have;
}
