import type { ComponentType } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { activeLangSig, t } from './i18n';
import { bootDoneSig, linkHub } from './link/hub';
import { sessionSig } from './link/topics';
import { detectPlatform } from './platform';
import { AudioScreen } from './screens/AudioScreen';
import { HomeScreen, type SubScreen } from './screens/HomeScreen';
import { InstallScreen } from './screens/InstallScreen';
import { MediaScreen } from './screens/MediaScreen';
import { PairScreen } from './screens/PairScreen';
import { RemoteScreen } from './screens/RemoteScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ToolsScreen } from './screens/ToolsScreen';
import { UnlockSheet } from './screens/UnlockSheet';
import { FilledPill } from './ui/Design';
import { Icon } from './ui/Icon';

type RootTab = 'home' | 'tools' | 'settings';
type LazySubScreen = Exclude<SubScreen, 'remote' | 'audio' | 'media'>;

const SUB_SCREENS: readonly SubScreen[] = [
  'remote',
  'audio',
  'media',
  'player',
  'touchpad',
  'deck',
  'presenter',
  'perf',
  'timers',
  'clipboard',
  'send',
  'voice',
  'screen',
  'camera',
  'mic',
];

const LAZY_LOADERS: Record<LazySubScreen, () => Promise<{ default: ComponentType<{ onBack: () => void }> }>> = {
  player: () => import('./screens/PlayerScreen'),
  touchpad: () => import('./screens/TouchpadScreen'),
  deck: () => import('./screens/DeckScreen'),
  presenter: () => import('./screens/PresenterScreen'),
  perf: () => import('./screens/PerfScreen'),
  timers: () => import('./screens/TimersScreen'),
  clipboard: () => import('./screens/ClipboardScreen'),
  send: () => import('./screens/SendScreen'),
  voice: () => import('./screens/VoiceScreen'),
  screen: () => import('./screens/ScreenScreen'),
  camera: () => import('./screens/CameraScreen'),
  mic: () => import('./screens/MicScreen'),
};

const lazyCache = new Map<LazySubScreen, ComponentType<{ onBack: () => void }>>();

function LazyScreenHost({ screen, onBack }: { screen: LazySubScreen; onBack: () => void }) {
  const [Comp, setComp] = useState<ComponentType<{ onBack: () => void }> | null>(() => lazyCache.get(screen) ?? null);

  useEffect(() => {
    const cached = lazyCache.get(screen);
    if (cached) {
      setComp(() => cached);
      return;
    }
    let cancelled = false;
    setComp(null);
    void LAZY_LOADERS[screen]().then((mod) => {
      lazyCache.set(screen, mod.default);
      if (!cancelled) setComp(() => mod.default);
    });
    return () => {
      cancelled = true;
    };
  }, [screen]);

  if (!Comp) {
    return (
      <main class="page-scroll page-scroll-standalone" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <span class="type-live">{t('loading')}</span>
      </main>
    );
  }
  return <Comp onBack={onBack} />;
}

const INSTALL_DISMISSED_KEY = 'ii.install.dismissed';

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return true;
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

/** On a computer a tab is as good as a window, so the steps are for phones and tablets. */
function canInstall(): boolean {
  return !isStandaloneMode() && detectPlatform() !== 'desktop';
}

function readInstallDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function readSubFromHistory(): SubScreen | null {
  if (typeof window === 'undefined') return null;
  const st = window.history.state as { iiSub?: unknown } | null;
  const sub = st?.iiSub;
  return typeof sub === 'string' && (SUB_SCREENS as readonly string[]).includes(sub)
    ? (sub as SubScreen)
    : null;
}

export function App({
  updateReady,
  onApplyUpdate,
}: {
  updateReady: boolean;
  onApplyUpdate: () => void;
}) {
  // Subscribe to language signal so all views re-render on language change.
  void activeLangSig.value;

  const booted = bootDoneSig.value;
  const session = sessionSig.value;

  const [installDismissed, setInstallDismissed] = useState(() => !canInstall() || readInstallDismissed());
  const [tab, setTab] = useState<RootTab>('home');
  const [subScreen, setSubScreen] = useState<SubScreen | null>(() => readSubFromHistory());
  const [unlockOpen, setUnlockOpen] = useState(false);

  const subScreenRef = useRef<SubScreen | null>(subScreen);
  subScreenRef.current = subScreen;
  const scrollStackRef = useRef<number[]>([]);
  const pendingScrollRef = useRef<number | null>(null);

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    void linkHub.boot();
  }, []);

  // Keep sub-screen state in sync with browser history (iOS edge swipe / Android back).
  useEffect(() => {
    const onPopState = () => {
      const next = readSubFromHistory();
      if (next === subScreenRef.current) return;
      // Restore the previous screen's scroll on back; open at top on forward navigation.
      pendingScrollRef.current = next === null ? (scrollStackRef.current.pop() ?? 0) : 0;
      setSubScreen(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Apply pending scroll after the new screen commits to the DOM, before paint.
  useLayoutEffect(() => {
    const target = pendingScrollRef.current;
    if (target === null) return;
    pendingScrollRef.current = null;
    window.scrollTo(0, target);
  }, [tab, subScreen]);

  // Reset scroll to top when moving between boot, install, pair, and the main app.
  const hasSession = session !== null;
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [booted, hasSession, installDismissed]);

  const openSub = useCallback((next: SubScreen) => {
    if (subScreenRef.current !== next) {
      scrollStackRef.current.push(window.scrollY);
      pendingScrollRef.current = 0;
    }
    setSubScreen(next);
    const st = window.history.state as { iiSheet?: unknown; iiSub?: unknown } | null;
    if (st?.iiSheet !== undefined) {
      // Replace the dismissed sheet's history entry so back returns directly to the previous screen.
      window.history.replaceState({ iiSub: next }, '');
    } else if (st?.iiSub !== next) {
      window.history.pushState({ iiSub: next }, '');
    }
  }, []);

  const closeSub = useCallback(() => {
    if (readSubFromHistory() !== null) {
      window.history.back();
    } else {
      pendingScrollRef.current = scrollStackRef.current.pop() ?? 0;
      setSubScreen(null);
    }
  }, []);

  const selectTab = useCallback((next: RootTab) => {
    setTab((prev) => {
      if (prev !== next) pendingScrollRef.current = 0;
      return next;
    });
  }, []);

  const openUnlock = useCallback(() => setUnlockOpen(true), []);
  const closeUnlock = useCallback(() => setUnlockOpen(false), []);

  // The iPhone gives a page no way to install itself: from Safari, the way back to the steps.
  const [installReopened, setInstallReopened] = useState(false);
  const showInstall = !canInstall() ? undefined : () => setInstallReopened(true);

  const dismissInstall = () => {
    setInstallDismissed(true);
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors.
    }
  };

  if (!booted) {
    return (
      <div class="app-shell">
        <main class="page-scroll page-scroll-standalone" style={{ justifyContent: 'center', alignItems: 'center' }}>
          <span class="type-live">{t('loading')}</span>
        </main>
      </div>
    );
  }

  if (installReopened) {
    return (
      <div class="app-shell">
        <InstallScreen onContinue={() => setInstallReopened(false)} reopened />
      </div>
    );
  }

  if (!installDismissed && !session) {
    return (
      <div class="app-shell">
        <InstallScreen onContinue={dismissInstall} />
      </div>
    );
  }

  if (!session) {
    return (
      <div class="app-shell">
        <PairScreen onShowInstall={showInstall} />
      </div>
    );
  }

  return (
    <div class="app-shell">
      {updateReady && (
        <div style={{ padding: '10px 16px 0', maxWidth: '1040px', width: '100%', margin: '0 auto' }}>
          <div class="update-banner" role="status">
            <Icon name="system_update" size={22} />
            <span class="type-title" style={{ flex: 1, fontSize: '14px' }}>
              {t('updateAvailable')}
            </span>
            <FilledPill text={t('update')} tone="tertiary" onClick={onApplyUpdate} />
          </div>
        </div>
      )}

      {subScreen === 'remote' ? (
        <RemoteScreen onBack={closeSub} onOpenUnlock={openUnlock} />
      ) : subScreen === 'audio' ? (
        <AudioScreen onBack={closeSub} />
      ) : subScreen === 'media' ? (
        <MediaScreen onBack={closeSub} onOpenPlayer={() => openSub('player')} />
      ) : subScreen !== null ? (
        <LazyScreenHost screen={subScreen} onBack={closeSub} />
      ) : tab === 'home' ? (
        <HomeScreen onOpen={openSub} onOpenUnlock={openUnlock} />
      ) : tab === 'tools' ? (
        <ToolsScreen onOpen={openSub} />
      ) : (
        <SettingsScreen updateReady={updateReady} onApplyUpdate={onApplyUpdate} onShowInstall={showInstall} />
      )}

      {subScreen === null && (
        <nav class="bottom-nav" aria-label={t('appName')}>
          {(
            [
              ['home', t('navHome'), 'home'],
              ['tools', t('navTools'), 'widgets'],
              ['settings', t('navSettings'), 'settings'],
            ] as const
          ).map(([id, label, icon]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                class={`nav-item ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => selectTab(id)}
              >
                <Icon name={icon} size={22} />
                <span class="type-title">{label}</span>
              </button>
            );
          })}
        </nav>
      )}

      <UnlockSheet open={unlockOpen} onClose={closeUnlock} />
    </div>
  );
}
