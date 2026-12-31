declare const __SW_VERSION__: string;
declare const __SW_PRECACHE__: string[];

interface SwExtendableEvent extends Event {
  waitUntil(f: Promise<unknown>): void;
}

interface SwFetchEvent extends SwExtendableEvent {
  readonly request: Request;
  respondWith(r: Response | Promise<Response>): void;
}

interface SwMessageEvent extends SwExtendableEvent {
  readonly data: unknown;
}

interface SwGlobalScope {
  readonly location: Location;
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (ev: SwExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (ev: SwFetchEvent) => void): void;
  addEventListener(type: 'message', listener: (ev: SwMessageEvent) => void): void;
}

const sw = self as unknown as SwGlobalScope;
const CACHE_NAME = typeof __SW_VERSION__ === 'string' ? __SW_VERSION__ : 'ii-tools-v1';
const PRECACHE_URLS = Array.isArray(__SW_PRECACHE__) ? __SW_PRECACHE__ : ['/index.html'];

sw.addEventListener('install', (event) => {
  // addAll fails installation if any file is missing so a partial cache never activates.
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
  // Do NOT call skipWaiting() here: the app prompts the user with "Update".
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null;
  if (data?.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
});

sw.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== sw.location.origin) return;
  // Never intercept or cache private API, WebSocket, or the SW script itself.
  if (url.pathname.startsWith('/web/v1/') || url.pathname === '/sw.js') return;

  if (req.mode === 'navigate') {
    // Cache-first app shell: never overwrite cached index.html at runtime so it stays matched to this SW's assets.
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match('/index.html');
        if (cached) return cached;
        return fetch(req);
      }),
    );
    return;
  }

  // Cache-first for built static assets, fonts and icons.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(req);
      if (cached) return cached;
      const res = await fetch(req);
      if (
        res.ok &&
        !res.redirected &&
        (url.pathname.startsWith('/assets/') ||
          url.pathname.startsWith('/fonts/') ||
          url.pathname.startsWith('/icons/'))
      ) {
        void cache.put(req, res.clone());
      }
      return res;
    }),
  );
});
