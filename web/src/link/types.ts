export interface SessionInfo {
  id: string;
  name: string;
  host: string;
}

export interface PairRequestResult {
  code: string;
  expires: number;
}

export type PairPollState = 'pending' | 'approved' | 'refused' | 'expired';

export type SocketStatus = 'offline' | 'connecting' | 'online' | 'locked-out';

export interface ShellAction {
  id: string;
  name: string;
  icon: string;
  toggle: boolean;
}

export type HostOs = 'linux' | 'windows' | 'macos';

export interface HelloMsg {
  t: 'hello';
  v: number;
  name: string;
  os?: HostOs;
  host?: string;
  caps: string[];
  actions: ShellAction[];
  shareTargets?: string[];
}

export interface StateMsg {
  t: 'state';
  on: string[];
}

export interface WorkspaceItem {
  id: number;
  windows: number;
}

export interface WorkspacesMsg {
  t: 'workspaces';
  active: number;
  list: WorkspaceItem[];
}

export interface ModeItem {
  id: string;
  name: string;
  icon: string;
}

export interface ModesMsg {
  t: 'modes';
  active: string;
  list: ModeItem[];
}

export interface PresetsMsg {
  t: 'presets';
  active: string;
  list: string[];
}

export interface AudioNode {
  id: number;
  name: string;
  vol: number;
  mute: boolean;
}

export interface EasyEffectsState {
  on: boolean;
  preset: string;
  presets: string[];
}

export interface AudioMsg {
  t: 'audio';
  out: number;
  in: number;
  outputs: AudioNode[];
  inputs: AudioNode[];
  apps: AudioNode[];
  ee: EasyEffectsState | null;
}

export interface PcMediaOn {
  t: 'pcMedia';
  on: true;
  id: string;
  app: string;
  title: string;
  artist: string;
  album?: string;
  playing: boolean;
  position: number;
  length: number;
  rate: number;
  canPlay: boolean;
  canPause: boolean;
  canNext: boolean;
  canPrevious: boolean;
  canSeek: boolean;
  art?: string;
  track?: string;
  url?: string;
  queue?: boolean;
}

export interface PcMediaOff {
  t: 'pcMedia';
  on: false;
}

export type PcMediaMsg = PcMediaOn | PcMediaOff;

export interface LyricWord {
  ms: number;
  end: number;
  text: string;
}

export interface LyricLine {
  ms: number;
  end?: number;
  text: string;
  words?: LyricWord[];
}

export interface PcLyricsMsg {
  t: 'pcLyrics';
  track: string;
  state: 'synced' | 'plain' | 'instrumental' | 'searching' | 'none';
  source?: string;
  offset?: number;
  lines?: LyricLine[];
  plain?: string;
}

export interface QueueItem {
  id: string;
  title: string;
  artist: string;
  length: number;
  art?: string;
}

export interface PcQueueOn {
  t: 'pcQueue';
  on: true;
  index: number;
  total: number;
  start: number;
  more: boolean;
  items: QueueItem[];
}

export interface PcQueueOff {
  t: 'pcQueue';
  on: false;
}

export type PcQueueMsg = PcQueueOn | PcQueueOff;

export interface LookMsg {
  t: 'look';
  wall: string;
}

export type M3ColorRole =
  | 'primary'
  | 'onPrimary'
  | 'primaryContainer'
  | 'onPrimaryContainer'
  | 'secondary'
  | 'onSecondary'
  | 'secondaryContainer'
  | 'onSecondaryContainer'
  | 'tertiary'
  | 'onTertiary'
  | 'tertiaryContainer'
  | 'onTertiaryContainer'
  | 'error'
  | 'onError'
  | 'errorContainer'
  | 'onErrorContainer'
  | 'surface'
  | 'onSurface'
  | 'onSurfaceVariant'
  | 'surfaceContainerLowest'
  | 'surfaceContainerLow'
  | 'surfaceContainer'
  | 'surfaceContainerHigh'
  | 'surfaceContainerHighest'
  | 'outline'
  | 'outlineVariant';

export interface ThemeMsg {
  t: 'theme';
  dark: boolean;
  colors: Partial<Record<M3ColorRole, string>>;
}

export interface IconsMsg {
  t: 'icons';
  paths: Record<string, string>;
}

export interface FileHeaderMsg {
  t: 'file';
  id: number;
  name: string;
  size: number;
  purpose: string;
  target?: string;
}

export interface OkMsg {
  t: 'ok';
  id: number;
}

export interface ErrMsg {
  t: 'err';
  id?: number;
  code: string;
  what?: string;
}

export interface PongMsg {
  t: 'pong';
  id: number;
}

export interface UnpairedMsg {
  t: 'unpaired';
}

export interface DisplayMsg {
  t: 'display';
  monitor: string;
  brightness: number;
  floor: number;
  night: boolean;
  temp: number;
  auto: boolean;
}

export interface DeckItem {
  id: string;
  name: string;
  icon: string;
  group: string;
  toggle: boolean;
}

export interface DeckMsg {
  t: 'deck';
  list: DeckItem[];
}

export interface FocusMsg {
  t: 'focus';
  class: string;
  open: string[];
}

export interface PadErrMsg {
  t: 'pad';
  err: 'uinput' | 'keyboard' | 'disabled';
  msg?: string;
}

export interface PresentMsg {
  t: 'present';
  aspect?: number;
  err?: 'disabled' | 'keyboard';
}

export interface PerfCpu {
  name?: string;
  usage?: number;
  temp?: number;
  clock?: number;
  power?: number;
}

export interface PerfGpu {
  name?: string;
  usage?: number;
  temp?: number;
  clock?: number;
  memClock?: number;
  power?: number;
  fan?: number;
  state?: string;
  vramUsed?: number;
  vramTotal?: number;
}

export interface PerfRam {
  used: number;
  total: number;
  swapUsed?: number;
  swapTotal?: number;
}

export interface PerfFps {
  active?: boolean;
  fps?: number;
  frametime?: number;
  frametimes?: number[];
  avg?: number;
  low1?: number;
  low01?: number;
}

export interface PerfNet {
  online?: boolean;
  target?: string;
  down?: number;
  up?: number;
  ping?: number;
  jitter?: number;
  loss?: number;
}

export interface PerfBattery {
  percent?: number;
  charging?: boolean;
  energy?: number;
  rate?: number;
  timeLeft?: number;
}

export interface PerfGame {
  name?: string;
  resolution?: string;
  running?: boolean;
  driver?: string;
  driverVersion?: string;
  profile?: string;
}

export interface PerfMsg {
  t: 'perf';
  cpu?: PerfCpu;
  gpu?: PerfGpu;
  ram?: PerfRam;
  fps?: PerfFps | null;
  net?: PerfNet | null;
  battery?: PerfBattery | null;
  game?: PerfGame;
  gamemode?: boolean;
}

export interface PcLiveAction {
  id: string;
  label: string;
}

export interface PcLiveItem {
  id: string;
  kind: 'record' | 'timer' | 'stopwatch' | 'alarm' | 'progress';
  title: string;
  text?: string;
  start?: number;
  end?: number;
  paused?: boolean;
  remaining?: number;
  total?: number;
  progress?: number;
  phase?: string;
  cycle?: number;
  cycles?: number;
  elapsedMs?: number;
  laps?: number[];
  actions?: PcLiveAction[];
}

export interface PcLiveMsg {
  t: 'pcLive';
  items: PcLiveItem[];
}

export interface PomodoroConfig {
  focus: number;
  breakTime: number;
  longBreak: number;
  cycles: number;
}

export interface TimersMsg {
  t: 'timers';
  presets: number[];
  pomodoro: PomodoroConfig;
}

export interface ClipMsg {
  t: 'clip';
  text?: string;
  mime?: string;
  data?: string;
}

export interface ClipHistoryEntry {
  id: string;
  text: string;
  image: boolean;
  pinned: boolean;
}

export interface ClipHistoryMsg {
  t: 'clipHistory';
  offset: number;
  total: number;
  list: ClipHistoryEntry[];
}

export interface ClipThumbMsg {
  t: 'clipThumb';
  id: string;
  png: string;
}

export interface ClipHistoryChangedMsg {
  t: 'clipHistoryChanged';
}

export interface VoiceSummaryMsg {
  t: 'voiceSummary';
  inCall: boolean;
  channel: string;
  mute: boolean;
  deaf: boolean;
}

export interface VoiceUser {
  id: string;
  name: string;
  avatar: string;
  mute: boolean;
  deaf: boolean;
  volume: number;
  localMute: boolean;
}

export interface VoiceSelf {
  id: string;
  mute: boolean;
  deaf: boolean;
  mode: string;
  pttShortcut: string;
  video: boolean;
  canMode: boolean;
  canUserVoice: boolean;
  canVideo: boolean;
}

export interface VoicePrivacyItem {
  kind: string;
  app: string;
}

export interface VoiceMsg {
  t: 'voice';
  channel: { id: string; name: string } | null;
  since: number;
  status: string;
  backend: string;
  self: VoiceSelf;
  users: VoiceUser[];
  privacy: VoicePrivacyItem[];
}

export interface VoiceSpeakMsg {
  t: 'voiceSpeak';
  ids: string[];
}

export interface VoiceEventMsg {
  t: 'voiceEvent';
  kind: 'join' | 'leave';
  id: string;
  name: string;
}

export interface PcMonitor {
  name: string;
  label: string;
  w: number;
  h: number;
  focused: boolean;
}

export interface ScreenWorkspace {
  id: number;
  name: string;
  active: boolean;
  windows: number;
}

export interface ScreenWindow {
  addr: string;
  cls: string;
  title: string;
  active: boolean;
  ws: number;
}

export interface ScreenMsg {
  t: 'screen';
  state?: 'starting' | 'ready' | 'live' | 'size' | 'stopped';
  err?: string;
  reason?: string;
  transport?: string;
  port?: number;
  token?: string;
  w?: number;
  h?: number;
  mode?: 'mirror' | 'extend';
  output?: string;
  orient?: 'landscape' | 'portrait';
  screens?: number;
  encoder?: string;
  audio?: boolean;
  monitors?: PcMonitor[];
  workspaces?: ScreenWorkspace[];
  windows?: ScreenWindow[];
  family?: string;
  savedFamily?: string;
  floatWindows?: boolean;
}

export interface CameraMsg {
  t: 'camera';
  a?: 'request' | 'stop' | 'set';
  state?: 'ready' | 'live' | 'stopped';
  err?: string;
  reason?: string;
  token?: string;
  sid?: number;
  device?: string;
  lens?: string;
  aspect?: string;
  quality?: string;
  torch?: boolean;
  zoom?: number;
  stabilize?: boolean;
  mirror?: boolean;
}

export interface MicMsg {
  t: 'mic';
  a?: 'request' | 'stop';
  state?: 'ready' | 'live' | 'stopped';
  err?: string;
  reason?: string;
  token?: string;
  sid?: number;
}

export type IncomingMsg =
  | HelloMsg
  | StateMsg
  | WorkspacesMsg
  | ModesMsg
  | PresetsMsg
  | AudioMsg
  | PcMediaMsg
  | PcLyricsMsg
  | PcQueueMsg
  | LookMsg
  | ThemeMsg
  | IconsMsg
  | FileHeaderMsg
  | OkMsg
  | ErrMsg
  | PongMsg
  | UnpairedMsg
  | DisplayMsg
  | DeckMsg
  | FocusMsg
  | PadErrMsg
  | PresentMsg
  | PerfMsg
  | PcLiveMsg
  | TimersMsg
  | ClipMsg
  | ClipHistoryMsg
  | ClipThumbMsg
  | ClipHistoryChangedMsg
  | VoiceSummaryMsg
  | VoiceMsg
  | VoiceSpeakMsg
  | VoiceEventMsg
  | ScreenMsg
  | CameraMsg
  | MicMsg;

export interface ReceivedFile {
  header: FileHeaderMsg;
  blob: Blob;
}
