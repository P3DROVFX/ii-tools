/// <reference types="node" />
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineConfig } from 'vite';

function collectDistPrecache(distDir: string): { version: string; urls: string[] } {
  if (!existsSync(distDir)) {
    return { version: 'ii-tools-dev', urls: ['/index.html'] };
  }

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = relative(distDir, full).split('\\').join('/');
        if (rel === 'sw.js') continue;
        // The certificate guide is only ever read over plain HTTP, before the app exists.
        if (rel.startsWith('setup/')) continue;
        files.push(rel);
      }
    }
  };
  walk(distDir);
  files.sort();

  const hash = createHash('sha256');
  const urls: string[] = [];
  for (const rel of files) {
    const url = `/${rel}`;
    urls.push(url);
    hash.update(url);
    hash.update('\0');
    hash.update(readFileSync(join(distDir, rel)));
    hash.update('\0');
  }

  const version = `ii-tools-${hash.digest('hex').slice(0, 16)}`;
  return { version, urls };
}

const precache = collectDistPrecache(resolve(process.cwd(), 'dist'));

// Separate build so sw.js lands at the root with no hash, as required by Service Worker scope.
export default defineConfig({
  define: {
    __SW_VERSION__: JSON.stringify(precache.version),
    __SW_PRECACHE__: JSON.stringify(precache.urls),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: false,
    target: 'es2022',
    lib: {
      entry: 'src/sw.ts',
      formats: ['iife'],
      name: 'iiToolsSw',
      fileName: () => 'sw.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
