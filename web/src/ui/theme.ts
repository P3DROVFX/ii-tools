import type { M3ColorRole, ThemeMsg } from '../link/types';

const STORAGE_KEY = 'ii.theme.v1';

const FALLBACK_DARK: Record<M3ColorRole, string> = {
  primary: '#9ECAFF',
  onPrimary: '#003258',
  primaryContainer: '#00497D',
  onPrimaryContainer: '#D1E4FF',
  secondary: '#BBC7DB',
  onSecondary: '#253140',
  secondaryContainer: '#3B4858',
  onSecondaryContainer: '#D7E3F7',
  tertiary: '#D6BEE4',
  onTertiary: '#3B2948',
  tertiaryContainer: '#523F5F',
  onTertiaryContainer: '#F2DAFF',
  error: '#FFB4AB',
  onError: '#690005',
  errorContainer: '#93000A',
  onErrorContainer: '#FFDAD6',
  surface: '#111318',
  onSurface: '#E2E2E9',
  onSurfaceVariant: '#C3C7CF',
  surfaceContainerLowest: '#0C0E13',
  surfaceContainerLow: '#191C20',
  surfaceContainer: '#1D2024',
  surfaceContainerHigh: '#282A2F',
  surfaceContainerHighest: '#33353A',
  outline: '#8D9199',
  outlineVariant: '#43474E',
};

const FALLBACK_LIGHT: Record<M3ColorRole, string> = {
  primary: '#0061A4',
  onPrimary: '#FFFFFF',
  primaryContainer: '#D1E4FF',
  onPrimaryContainer: '#001D36',
  secondary: '#535F70',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#D7E3F7',
  onSecondaryContainer: '#101C2B',
  tertiary: '#6B5778',
  onTertiary: '#FFFFFF',
  tertiaryContainer: '#F2DAFF',
  onTertiaryContainer: '#251431',
  error: '#BA1A1A',
  onError: '#FFFFFF',
  errorContainer: '#FFDAD6',
  onErrorContainer: '#410002',
  surface: '#F8F9FF',
  onSurface: '#191C20',
  onSurfaceVariant: '#43474E',
  surfaceContainerLowest: '#FFFFFF',
  surfaceContainerLow: '#F2F3FA',
  surfaceContainer: '#ECEDF4',
  surfaceContainerHigh: '#E6E8EE',
  surfaceContainerHighest: '#E0E2E8',
  outline: '#73777F',
  outlineVariant: '#C3C7CF',
};

const ROLES = Object.keys(FALLBACK_DARK) as M3ColorRole[];

function toCssVar(role: M3ColorRole): string {
  return `--m3-${role.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
}

function isValidHex(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value);
}

let hasServerTheme = false;

export function applyTheme(theme: ThemeMsg, persist = true): void {
  hasServerTheme = true;
  const base = theme.dark ? FALLBACK_DARK : FALLBACK_LIGHT;
  const merged: Record<M3ColorRole, string> = { ...base };
  for (const role of ROLES) {
    const incoming = theme.colors?.[role];
    if (isValidHex(incoming)) {
      merged[role] = incoming;
    }
  }
  writeCssVars(merged, theme.dark);

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ dark: theme.dark, colors: merged }));
    } catch {
      // Ignore quota/private-mode storage errors.
    }
  }
}

export function initTheme(): void {
  if (typeof document === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as ThemeMsg;
      if (cached && typeof cached.dark === 'boolean' && cached.colors) {
        applyTheme(cached, false);
        return;
      }
    }
  } catch {
    // Fall back to system colour scheme.
  }

  const mq = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;
  const applyFallback = (dark: boolean) => {
    if (hasServerTheme) return;
    writeCssVars(dark ? FALLBACK_DARK : FALLBACK_LIGHT, dark);
  };
  applyFallback(mq ? mq.matches : true);
  mq?.addEventListener('change', (ev) => applyFallback(ev.matches));
}

function writeCssVars(colors: Record<M3ColorRole, string>, dark: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  for (const role of ROLES) {
    root.style.setProperty(toCssVar(role), colors[role]);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', colors.surface);
  }
}
