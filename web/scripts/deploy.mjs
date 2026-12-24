#!/usr/bin/env node
/**
 * Copies dist/ into a target directory given as CLI argument.
 * Tracks deployed relative paths in .ii-web-manifest.json so only files from
 * earlier deploys are removed, leaving unrelated files in target untouched.
 */
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const targetArg = process.argv[2];

if (!targetArg) {
  console.error('Usage: npm run deploy:shell -- <target-dir>');
  process.exit(1);
}

const targetDir = resolve(targetArg);
const manifestPath = join(targetDir, '.ii-web-manifest.json');

async function walk(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walk(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function readPrevManifest() {
  try {
    const raw = await readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.files) ? parsed.files : [];
  } catch {
    return [];
  }
}

async function pruneEmptyDirs(dir, stopAt) {
  if (dir === stopAt || !dir.startsWith(stopAt)) return;
  try {
    const entries = await readdir(dir);
    if (entries.length === 0) {
      await rm(dir, { recursive: false });
      await pruneEmptyDirs(dirname(dir), stopAt);
    }
  } catch {
    // Ignore already-removed directories.
  }
}

try {
  const s = await stat(distDir);
  if (!s.isDirectory()) throw new Error('dist is not a directory');
} catch {
  console.error('dist/ does not exist. Run "npm run build" first.');
  process.exit(1);
}

await mkdir(targetDir, { recursive: true });
const prevFiles = new Set(await readPrevManifest());
const srcFiles = await walk(distDir);
const nextFiles = [];

for (const src of srcFiles) {
  const rel = relative(distDir, src).replaceAll('\\', '/');
  nextFiles.push(rel);
  const dest = join(targetDir, rel);
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
  prevFiles.delete(rel);
}

for (const staleRel of prevFiles) {
  const stalePath = resolve(targetDir, staleRel);
  if (!stalePath.startsWith(targetDir + '/')) continue;
  await rm(stalePath, { force: true });
  await pruneEmptyDirs(dirname(stalePath), targetDir);
}

await writeFile(
  manifestPath,
  JSON.stringify({ deployedAt: new Date().toISOString(), files: nextFiles.sort() }, null, 2) + '\n',
  'utf8',
);

console.log(`Deployed ${nextFiles.length} files to ${targetDir} (removed ${prevFiles.size} stale).`);
