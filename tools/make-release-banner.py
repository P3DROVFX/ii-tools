#!/usr/bin/env python3
"""Draws a release announcement banner (1920x1080) in the shell's Neural Expressive style.

The guide is ii-p3drovfx's docs/design/neural-expressive.md, and the surfaces here are a
numpy port of its shader (modules/common/widgets/shaders/neural.frag): a deep card with two
pools of light on its lower edges and a quiet middle, and controls with a solid core whose
edge goes soft, lit and dotted only along a couple of arcs. Text is drawn on top, crisp.
Needs numpy, Pillow and fontTools.

The words come from the release's notes, `.github/releases/<version>.md` (README there),
the version from `app/build.gradle.kts`. CI runs it for every release (release.yml):

    python3 tools/make-release-banner.py [--version 1.4.0] [--out path.png]
"""
import argparse
import importlib.util
import math
import re
import sys
from pathlib import Path

import numpy as np
from fontTools.pens.basePen import BasePen
from fontTools.svgLib.path import parse_path
from PIL import Image, ImageChops, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
NOTES = ROOT / ".github" / "releases"
OUT = ROOT / ".github" / "assets" / "releases"
LOGO = ROOT / ".github" / "assets" / "ii-tools-512.png"
ICONS = ROOT / "app" / "src" / "main" / "res" / "drawable"

sys.dont_write_bytecode = True  # no __pycache__ next to the tools
_spec = importlib.util.spec_from_file_location("readme_assets", Path(__file__).with_name("make-readme-assets.py"))
assets = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(assets)
face, smoothstep = assets.face, assets.smoothstep

FOOTER = "github.com/P3DROVFX/ii-tools"

W, H = 1920, 1080
S = 2  # drawn at twice the size, then scaled down: smooth curves and hairlines
U = 2.1 * S  # one of the shader's logical pixels, in drawn ones

# The shell's dark palette, in ii tools' violet.
PAGE = (8, 5, 15)
CARD = (17, 10, 32)
CARD_LIGHT = (116, 82, 226)
CARD_DOTS = (206, 190, 255)
TONAL = (50, 38, 84)            # secondary container
TONAL_LIGHT = (150, 116, 250)
TONAL_DOTS = (226, 214, 255)
ON_TONAL = (244, 239, 255)
ON_TONAL_SOFT = (205, 194, 232)
INVERSE = (250, 247, 255)       # the one main action
INVERSE_LIGHT = (160, 126, 248)
INVERSE_DOTS = (96, 60, 190)
ON_INVERSE = (82, 50, 160)
LAVENDER = (207, 192, 255)
WHITE = (255, 255, 255)

# Where each control's two arcs of light rest (x, y, x, y): neighbours never repeat.
LIGHTS = [
    (0.05, 0.10, 0.90, 0.96),
    (0.10, 1.00, 0.34, 1.00),
    (0.62, 0.02, 0.96, 0.22),
    (0.97, 0.80, 0.72, 1.00),
    (0.04, 0.72, 0.60, 0.00),
    (0.30, 0.02, 0.97, 0.66),
]


def app_version():
    text = (ROOT / "app" / "build.gradle.kts").read_text()
    return re.search(r'versionName\s*=\s*"([^"]+)"', text).group(1)


def read_notes(version):
    """The lines above the first `---`: `subtitle:`, what is new as `- icon | title | line`
    (the title alone is enough) and, after `fixes:`, what was fixed."""
    path = NOTES / f"{version}.md"
    head, _, _ = path.read_text().partition("\n---")
    subtitle, new, fixes = "", [], []
    group = new
    for line in head.splitlines():
        line = line.strip()
        if line.lower().startswith("subtitle:"):
            subtitle = line.split(":", 1)[1].strip()
        elif line.lower() == "fixes:":
            group = fixes
        elif line.startswith("- "):
            group.append([part.strip() for part in line[2:].split("|")])
    if not subtitle or not new:
        sys.exit(f"{path}: needs a 'subtitle:' line and '- ' highlights above '---'")
    if len(new) > 6:
        sys.exit(f"{path}: the banner has room for six highlights, not {len(new)}")
    tiles = [(p[0], p[1], p[2] if len(p) > 2 else "") if len(p) > 1 else ("", p[0], "") for p in new]
    return subtitle, tiles, [p[0] for p in fixes]


# ── Light (neural.frag) ────────────────────────────────────────────────

def glow(x, y):
    return np.exp(-(x * x + y * y))


def halftone(x, y, pitch, amount):
    """Staggered dots whose size, and not their colour, follows the light."""
    x = x + np.mod(np.floor(y / pitch), 2.0) * pitch * 0.5
    d = np.hypot(np.mod(x, pitch) - 0.5 * pitch, np.mod(y, pitch) - 0.5 * pitch)
    r = pitch * 0.255 * amount
    return (1.0 - smoothstep(r - 0.55, r + 0.55, d)) * smoothstep(0.04, 0.42, amount)


def mix(a, b, t):
    return a + (b - a) * t[..., None]


def rounded(x, y, w, h, r):
    dx, dy = np.abs(x - w / 2) - w / 2 + r, np.abs(y - h / 2) - h / 2 + r
    return np.hypot(np.maximum(dx, 0), np.maximum(dy, 0)) + np.minimum(np.maximum(dx, dy), 0) - r


def cookie(x, y, w, h, lobes=9, depth=0.075):
    """M3E's soft cookie, as a distance: close enough to the true one for a soft edge."""
    dx, dy = x - w / 2, y - h / 2
    r = w / 2 / (1 + depth) * (1 + depth * np.cos(lobes * np.arctan2(dx, -dy)))
    return np.hypot(dx, dy) - r


def paste(img, rgb, alpha, x, y):
    layer = np.dstack([np.clip(rgb, 0, 255), np.clip(alpha, 0, 1) * 255]).astype(np.uint8)
    img.alpha_composite(Image.fromarray(layer, "RGBA"), (round(x), round(y)))


def grid(w, h, margin):
    ys, xs = np.mgrid[0:round((h + 2 * margin) * U), 0:round((w + 2 * margin) * U)].astype(np.float32)
    return (xs + 0.5) / U - margin, (ys + 0.5) / U - margin


def control(img, box, lights, surface=TONAL, light=TONAL_LIGHT, dots=TONAL_DOTS,
            radius=None, emphasis=0.0, diffusion=1.0, shape=rounded, reach=46.0):
    """A lit control. `box` is in drawn pixels; the look is measured in the shader's own."""
    x0, y0, x1, y1 = box
    w, h, margin = (x1 - x0) / U, (y1 - y0) / U, 12.0
    x, y = grid(w, h, margin)
    edge = rounded(x, y, w, h, min(radius / U if radius else h / 2, h / 2)) if shape is rounded else shape(x, y, w, h)
    sx, sy = min(w * 0.24, reach) * (1 + 0.2 * emphasis), h * 0.53 * (1 + 0.2 * emphasis)
    arc = np.maximum(*(glow((x - lights[i] * w) / sx, (y - lights[i + 1] * h) / sy) for i in (0, 2)))
    blur = 0.4 + arc * 9.0 * diffusion
    lit = arc * np.exp(-np.abs(edge) / 16.0)
    col = mix(np.float32(surface), np.float32(light), np.minimum(0.85, (0.62 + 0.22 * emphasis) * lit))
    mask = halftone(x, y, 3.7, np.minimum(arc, 1.3)) * smoothstep(-21.0, -8.0, edge)
    col = mix(col, np.float32(dots), (0.45 + 0.12 * emphasis) * mask)
    alpha = 1.0 - smoothstep(-blur, np.minimum(blur, margin), edge)
    halo = 0.26 * arc * (1.0 - smoothstep(0.0, margin, edge))
    # Both are premultiplied in the shader: back to a plain colour for Pillow.
    total = alpha + halo * (1 - alpha)
    rgb = (col * alpha[..., None] + np.float32(light) * (halo * (1 - alpha))[..., None]) / np.maximum(total, 1e-4)[..., None]
    paste(img, rgb, total, x0 - margin * U, y0 - margin * U)


def card():
    """The page: one lit card whose lower corners dissolve into the dark."""
    inset = 20 * S / U
    w, h, margin = W * S / U - 2 * inset, H * S / U - 2 * inset, inset
    x, y = grid(w, h, margin)
    x, y = x[: H * S, : W * S], y[: H * S, : W * S]
    edge = rounded(x, y, w, h, 60 * S / U)
    # The right pool is wider, a little inset and lifted; the left one stays low.
    left = (x / 190.0, (y - h) / 118.0)
    right = ((x - w) / 300.0, (y - h) / 205.0)
    sweep = glow(left[0] * 0.85, left[1] * 1.22)
    tip = glow((right[0] + 0.10) * 0.95, (right[1] + 0.37) * 0.80)
    wash = np.maximum(sweep, tip)
    rim = np.exp(-np.abs(edge) / (23.0 + 30.0 * tip))
    lit = 0.74 * wash + 0.26 * rim * wash
    lit += 0.24 * glow((x / w - 0.03) * 5.0, (y / h - 0.10) * 3.2)  # balances the title
    col = mix(np.float32(CARD), np.float32(CARD_LIGHT), np.minimum(lit, 1.0))
    col = mix(col, np.float32(CARD_DOTS), (0.19 + 0.22 * tip) * wash * rim)
    # The dots keep to a smaller patch of each pool, so some of the light stays smooth.
    field = np.maximum(glow((left[0] - 0.22) * 1.42, (left[1] + 0.10) * 1.52),
                       glow((right[0] + 0.25) * 1.48, (right[1] + 0.32) * 1.12))
    col = mix(col, np.float32(CARD_DOTS), 0.34 * halftone(x, y, 5.6, np.minimum(field, 1.25)))
    blur = 0.65 + np.maximum(20.0 * sweep, 62.0 * tip)
    alpha = 1.0 - smoothstep(-blur, np.minimum(blur, margin), edge)
    base = mix(np.float32(PAGE), col, alpha)
    # A breath of noise against banding (seeded: CI and a local run match).
    base = base + np.random.default_rng(7).normal(0, 1.6, base.shape[:2] + (1,)).astype(np.float32)
    return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8)).convert("RGBA")


# ── Icons and text ─────────────────────────────────────────────────────

class Outline(BasePen):
    """Flattens a path into polygons."""

    def __init__(self):
        super().__init__(None)
        self.contours = []

    def _moveTo(self, p):
        self.contours.append([p])

    def _lineTo(self, p):
        self.contours[-1].append(p)

    def _curveToOne(self, b, c, d):
        a = self.contours[-1][-1]
        for i in range(1, 13):
            t = i / 12
            k = ((1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3)
            self.contours[-1].append(tuple(sum(f * p[n] for f, p in zip(k, (a, b, c, d))) for n in (0, 1)))


def icon(img, name, cx, cy, size, fill):
    """One of the app's Material Symbols (res/drawable/rounded_<name>.xml), centred."""
    path = ICONS / f"rounded_{name}.xml"
    if not path.exists():
        sys.exit(f"no icon '{name}': add it with tools/fetch-symbols.py {name}")
    xml = path.read_text()
    lift = float((re.search(r'translateY="([-\d.]+)"', xml) or [0, 0])[1])
    size = round(size)
    mask = Image.new("1", (size * 2, size * 2))
    for data in re.findall(r'pathData="([^"]+)"', xml):
        pen = Outline()
        parse_path(data, pen)
        for contour in filter(lambda c: len(c) > 2, pen.contours):
            part = Image.new("1", mask.size)
            ImageDraw.Draw(part).polygon([(x * 2 * size / 960, (y + lift) * 2 * size / 960) for x, y in contour], fill=1)
            mask = ImageChops.logical_xor(mask, part)  # a contour inside another is a hole
    mask = mask.convert("L").resize((size, size), Image.LANCZOS)
    img.paste(Image.new("RGBA", mask.size, fill + (255,)), (round(cx - size / 2), round(cy - size / 2)), mask)


def fitted(draw, text, width, size, **axes):
    """The face at `size`, or smaller when the text needs it."""
    while draw.textlength(text, font=face(round(size), **axes)) > width:
        size *= 0.97
    return face(round(size), **axes)


def lit_text(img, pos, text, font, anchor):
    """Large type with light and dots along its foot, and a solid upper half."""
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).text(pos, text, font=font, fill=255, anchor=anchor)
    x0, y0, x1, y1 = mask.getbbox()
    ys, xs = np.mgrid[0:y1 - y0, 0:x1 - x0].astype(np.float32) / U
    w, h = (x1 - x0) / U, (y1 - y0) / U
    field = np.maximum(glow((xs - 0.10 * w) / (w * 0.24), (ys - h) / (h * 0.55)),
                       glow((xs - 0.88 * w) / (w * 0.30), (ys - h) / (h * 0.70)))
    col = mix(np.float32(LAVENDER), np.float32((146, 110, 246)), 0.72 * field)
    col = mix(col, np.float32(INVERSE), 0.55 * halftone(xs, ys, 3.7, field))
    paste(img, col, np.asarray(mask.crop((x0, y0, x1, y1)), np.float32) / 255, x0, y0)


# ── Layout ─────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", default=None, help="defaults to app/build.gradle.kts's versionName")
    ap.add_argument("--out", default=None, help=f"defaults to {OUT.relative_to(ROOT)}/ii-tools-<version>.png")
    args = ap.parse_args()
    version = args.version or app_version()
    subtitle, tiles, fixes = read_notes(version)

    img = card()
    draw = ImageDraw.Draw(img)
    m, right = 92 * S, (W - 92) * S

    # The mark: the app's icon on a lit cookie.
    r, cx, cy = 150 * S, right - 142 * S, 206 * S
    control(img, (cx - r, cy - r, cx + r, cy + r), (0.10, 0.80, 0.90, 0.30), surface=LAVENDER, light=(140, 104, 246),
            dots=INVERSE, shape=cookie, diffusion=0.9, emphasis=0.4, reach=90.0)
    logo = Image.open(LOGO).convert("RGBA").resize((round(r * 1.12),) * 2, Image.LANCZOS)
    mask = Image.new("L", logo.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, logo.width - 1, logo.height - 1), logo.width * 0.27, fill=255)
    logo.putalpha(mask)
    img.alpha_composite(logo, (round(cx - logo.width / 2), round(cy - logo.height / 2)))

    draw.text((m - 6 * S, 84 * S), "ii-tools", font=face(172 * S, wdth=118, wght=880, rond=100), fill=WHITE, anchor="lt")
    draw.text((m, 272 * S), subtitle, font=fitted(draw, subtitle, cx - r * 1.2 - m, 84 * S, wdth=145, wght=240), fill=WHITE, anchor="lt")

    # What is new: lit tiles, three to a row.
    gap, tile_h, y = 18 * S, 142 * S, 394 * S
    tile_w = (right - m - 2 * gap) / 3
    for i, (symbol, title, line) in enumerate(tiles):
        x, top = m + (i % 3) * (tile_w + gap), y + (i // 3) * (tile_h + gap)
        first = i == 0
        tones = dict(surface=INVERSE, light=INVERSE_LIGHT, dots=INVERSE_DOTS, emphasis=0.5) if first else {}
        control(img, (x, top, x + tile_w, top + tile_h), LIGHTS[i], radius=44 * S, **tones)
        tx, mid = x + 34 * S, top + tile_h / 2
        if symbol:
            icon(img, symbol, tx + 27 * S, mid, 58 * S, ON_INVERSE if first else LAVENDER)
            tx += 78 * S
        room = x + tile_w - 28 * S - tx
        strong, soft = (ON_INVERSE, (104, 78, 168)) if first else (ON_TONAL, ON_TONAL_SOFT)
        draw.text((tx, mid - (21 * S if line else 0)), title, fill=strong, anchor="lm",
                  font=fitted(draw, title, room, 36 * S, wdth=112, wght=780, rond=100))
        if line:
            draw.text((tx, mid + 24 * S), line, fill=soft, anchor="lm",
                      font=fitted(draw, line, room, 27 * S, wdth=100, wght=480, rond=100))
    y += math.ceil(len(tiles) / 3) * (tile_h + gap) + 24 * S

    # The version, large in the corner over the brighter pool, and where to get it.
    big = face(168 * S, wdth=125, wght=880, rond=100)
    base = (H - 142) * S
    lit_text(img, (right, base), "v" + version, big, "rs")
    col = right - draw.textlength("v" + version, font=big) - 56 * S
    ay, ax = (H - 82) * S, right - 4 * S
    draw.line((ax - 32 * S, ay - 12 * S, ax, ay - 12 * S), fill=WHITE, width=4 * S)
    draw.line((ax - 13 * S, ay - 24 * S, ax, ay - 12 * S, ax - 13 * S, ay), fill=WHITE, width=4 * S, joint="curve")
    draw.text((ax - 48 * S, ay), "Update in the app or on GitHub", font=face(33 * S, wdth=118, wght=540, rond=100), fill=WHITE, anchor="rs")

    # What was fixed: quiet pills, in the column left of the version.
    foot_y = (H - 82 - 66) * S
    if fixes:
        label, pill = face(34 * S, wdth=112, wght=820, rond=100), face(27 * S, wdth=102, wght=560, rond=100)
        ph, x = 58 * S, m
        draw.text((x, y + ph / 2), "Fixed", font=label, fill=WHITE, anchor="lm")
        x += draw.textlength("Fixed", font=label) + 24 * S
        for text in fixes:
            pw = 56 * S + draw.textlength(text, font=pill) + 24 * S
            if x + pw > col:
                x, y = m, y + ph + 12 * S
            draw.rounded_rectangle((x, y, x + pw, y + ph), ph / 2, fill=(43, 33, 72))
            icon(img, "check_circle", x + 32 * S, y + ph / 2, 32 * S, LAVENDER)
            draw.text((x + 56 * S, y + ph / 2 + S), text, font=pill, fill=ON_TONAL, anchor="lm")
            x += pw + 12 * S
        if y + ph > foot_y - 14 * S:
            sys.exit("the fixes don't fit above the link: use fewer or shorter ones")

    link = face(31 * S, wdth=118, wght=600, rond=100)
    fw = 66 * S + draw.textlength(FOOTER, font=link) + 34 * S
    control(img, (m, foot_y, m + fw, foot_y + 66 * S), (0.01, 0.75, 0.99, 0.35), reach=22.0)
    icon(img, "link", m + 40 * S, foot_y + 33 * S, 38 * S, LAVENDER)
    draw.text((m + 68 * S, foot_y + 34 * S), FOOTER, font=link, fill=ON_TONAL, anchor="lm")

    out = img.resize((W, H), Image.LANCZOS).convert("RGB")
    path = Path(args.out) if args.out else OUT / f"ii-tools-{version}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    out.save(path, optimize=True)
    print(path)


if __name__ == "__main__":
    main()
