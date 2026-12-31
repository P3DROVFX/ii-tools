# ii tools — Web / iOS PWA

Companion Progressive Web App for the **ii** Quickshell desktop shell, built for iPhone, iPad, and desktop browsers over `/web/v1` (`iilink/1`).

## Setup

```sh
cd web
npm install
npm run assets
```

`npm run assets` copies the app icons from `../.github/assets/` and Google Sans Flex from `../app/src/main/res/font/`, and fetches the bundled Material Symbols Rounded SVG paths into `src/ui/symbols.gen.ts`.

## Develop

Run the mock PC server and Vite dev server in two terminals:

```sh
npm run dev:mock
npm run dev
```

Or build once and let the mock server serve `dist/` directly on `http://127.0.0.1:47211`:

```sh
npm run build
npm run dev:mock
```

The mock server auto-approves pairing after 2 s and accepts `"ii"` as the unlock password.

## Build & Deploy

```sh
npm run build
npm run deploy:shell -- /path/to/shell/web/dir
```

`deploy:shell` copies `dist/` into the target directory and replaces only files written by earlier deploys (tracked via `.ii-web-manifest.json`).

## Test

```sh
npm test
npm run build && npm run e2e
```

Unit tests run with Vitest (`tests/unit/`). End-to-end tests run with Playwright (`tests/e2e/`) in Chromium and WebKit using an iPhone profile against the mock server.
