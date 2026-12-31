import { render } from 'preact';
import { signal } from '@preact/signals';
import { App } from './App';
import { activeLangSig } from './i18n';
import { initTheme } from './ui/theme';
import './ui/styles.css';

initTheme();
document.documentElement.lang = activeLangSig.value === 'pt' ? 'pt-BR' : 'en';

const waitingWorkerSig = signal<ServiceWorker | null>(null);

const SW_UPDATE_INTERVAL_MS = 60 * 60 * 1000;

function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.waiting) waitingWorkerSig.value = reg.waiting;
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorkerSig.value = worker;
            }
          });
        });

        let lastUpdateCheck = Date.now();
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          const now = Date.now();
          if (now - lastUpdateCheck < SW_UPDATE_INTERVAL_MS) return;
          lastUpdateCheck = now;
          void reg.update().catch(() => {});
        });
      })
      .catch(() => {
        // Service worker registration is optional in non-secure contexts.
      });
  });

  // Reload only after the user explicitly accepted an update and controller changes.
  let userRequestedReload = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (userRequestedReload) {
      window.location.reload();
    }
  });

  applyUpdateImpl = () => {
    const worker = waitingWorkerSig.value;
    if (!worker) return;
    userRequestedReload = true;
    worker.postMessage({ type: 'SKIP_WAITING' });
  };
}

let applyUpdateImpl = () => {};

registerServiceWorker();

function Root() {
  return <App updateReady={waitingWorkerSig.value !== null} onApplyUpdate={() => applyUpdateImpl()} />;
}

const mount = document.getElementById('app');
if (mount) {
  render(<Root />, mount);
}
