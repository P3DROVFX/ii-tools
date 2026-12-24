export type ScreenMode = 'mirror' | 'extend';
export type ScreenSide = 'left' | 'right' | 'above' | 'below';
export type ScreenOrient = 'landscape' | 'portrait';
export type ScreenFps = 30 | 60 | 90 | 120;
export type ScreenRes = 1 | 0.75 | 0.5;
export type ScreenScale = 1 | 1.25 | 1.5 | 2;

export interface ScreenPrefs {
  mode: ScreenMode;
  /** Output name to mirror, or "" for whichever screen has focus. */
  output: string;
  /** Target/max bitrate in Mbps. */
  bitrate: number;
  adaptive: boolean;
  fps: ScreenFps;
  res: ScreenRes;
  scale: ScreenScale;
  side: ScreenSide;
  orient: ScreenOrient;
}

export const SCREEN_PREFS_KEY = 'ii.screen.prefs.v1';

export const DEFAULT_SCREEN_PREFS: ScreenPrefs = {
  mode: 'mirror',
  output: '',
  bitrate: 12,
  adaptive: true,
  fps: 60,
  res: 1,
  scale: 1.5,
  side: 'right',
  orient: 'landscape',
};

const VALID_FPS: readonly ScreenFps[] = [30, 60, 90, 120];
const VALID_RES: readonly ScreenRes[] = [1, 0.75, 0.5];
const VALID_SCALE: readonly ScreenScale[] = [1, 1.25, 1.5, 2];
const VALID_SIDE: readonly ScreenSide[] = ['left', 'right', 'above', 'below'];

export function loadScreenPrefs(): ScreenPrefs {
  try {
    const raw = localStorage.getItem(SCREEN_PREFS_KEY);
    if (!raw) return { ...DEFAULT_SCREEN_PREFS };
    const p = JSON.parse(raw) as Partial<ScreenPrefs> | null;
    if (!p || typeof p !== 'object') return { ...DEFAULT_SCREEN_PREFS };
    return {
      mode: p.mode === 'extend' ? 'extend' : 'mirror',
      output: typeof p.output === 'string' ? p.output : '',
      bitrate:
        typeof p.bitrate === 'number' && Number.isFinite(p.bitrate)
          ? Math.max(2, Math.min(80, Math.round(p.bitrate)))
          : DEFAULT_SCREEN_PREFS.bitrate,
      adaptive: typeof p.adaptive === 'boolean' ? p.adaptive : DEFAULT_SCREEN_PREFS.adaptive,
      fps: VALID_FPS.includes(p.fps as ScreenFps) ? (p.fps as ScreenFps) : DEFAULT_SCREEN_PREFS.fps,
      res: VALID_RES.includes(p.res as ScreenRes) ? (p.res as ScreenRes) : DEFAULT_SCREEN_PREFS.res,
      scale: VALID_SCALE.includes(p.scale as ScreenScale)
        ? (p.scale as ScreenScale)
        : DEFAULT_SCREEN_PREFS.scale,
      side: VALID_SIDE.includes(p.side as ScreenSide)
        ? (p.side as ScreenSide)
        : DEFAULT_SCREEN_PREFS.side,
      orient: p.orient === 'portrait' ? 'portrait' : 'landscape',
    };
  } catch {
    return { ...DEFAULT_SCREEN_PREFS };
  }
}

export function saveScreenPrefs(prefs: ScreenPrefs): void {
  try {
    localStorage.setItem(SCREEN_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore private-mode or quota storage errors.
  }
}
