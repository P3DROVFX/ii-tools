# ii-tools site

A static page for GitHub Pages, in the ii-p3drovfx website's Material 3 Expressive language
(colours from the shell's Matugen palettes, Material shapes, the Neural Expressive hero ported
from `neural.ts`). No build step: edit `index.html` and the files in `assets/`.

- `assets/shapes.css`: Material shapes as SVG masks (`--shape-*`), generated like the website's `shapes.ts`.
- `assets/schemes.js`: six colour schemes, light and dark, from the website's `palettes.json`.
- `assets/shots/`: the phone screenshots from the website.
- `assets/GoogleSansFlex-latin.woff2`: Google Sans Flex, SIL OFL 1.1.

`.github/workflows/pages.yml` deploys this folder when it changes on `master`.
