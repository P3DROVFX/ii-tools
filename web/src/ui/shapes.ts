/**
 * Material 3 Expressive shapes computed as closed SVG paths in a 0..100 viewBox.
 * Every shape is sampled with the same point count so StateShape can smoothly morph
 * between a circle and any scalloped polygon without snapping.
 */
export type ShapeKind =
  | 'circle'
  | 'cookie6'
  | 'cookie7'
  | 'cookie9'
  | 'cookie12'
  | 'clover4'
  | 'flower'
  | 'sunny'
  | 'softBurst';

const SAMPLES = 72;

interface ShapeSpec {
  lobes: number;
  amplitude: number;
  phase: number;
  power: number;
}

const SPECS: Record<ShapeKind, ShapeSpec> = {
  circle: { lobes: 0, amplitude: 0, phase: 0, power: 1 },
  cookie6: { lobes: 6, amplitude: 0.085, phase: -Math.PI / 2, power: 1 },
  cookie7: { lobes: 7, amplitude: 0.08, phase: -Math.PI / 2, power: 1 },
  cookie9: { lobes: 9, amplitude: 0.072, phase: -Math.PI / 2, power: 1 },
  cookie12: { lobes: 12, amplitude: 0.06, phase: -Math.PI / 2, power: 1 },
  clover4: { lobes: 4, amplitude: 0.14, phase: Math.PI / 4, power: 1.1 },
  flower: { lobes: 8, amplitude: 0.125, phase: -Math.PI / 2, power: 1.15 },
  sunny: { lobes: 8, amplitude: 0.11, phase: 0, power: 0.85 },
  softBurst: { lobes: 10, amplitude: 0.135, phase: -Math.PI / 2, power: 0.9 },
};

function sampleRadii(kind: ShapeKind): Float32Array {
  const spec = SPECS[kind];
  const out = new Float32Array(SAMPLES);
  const maxR = 49;
  for (let i = 0; i < SAMPLES; i += 1) {
    const theta = (i / SAMPLES) * Math.PI * 2;
    if (spec.lobes === 0) {
      out[i] = maxR;
    } else {
      const wave = 0.5 + 0.5 * Math.cos(spec.lobes * theta + spec.phase);
      const shaped = Math.pow(wave, spec.power);
      out[i] = maxR * (1 - spec.amplitude + spec.amplitude * shaped);
    }
  }
  return out;
}

const RADII_CACHE = new Map<ShapeKind, Float32Array>();

function getRadii(kind: ShapeKind): Float32Array {
  let cached = RADII_CACHE.get(kind);
  if (!cached) {
    cached = sampleRadii(kind);
    RADII_CACHE.set(kind, cached);
  }
  return cached;
}

/** Builds a smooth closed SVG path in 0..100 coordinates by morphing `from` -> `to` at `t` in [0,1]. */
export function morphShapePath(from: ShapeKind, to: ShapeKind, t: number): string {
  const p = Math.max(0, Math.min(1, t));
  const rA = getRadii(from);
  const rB = getRadii(to);
  const pts: [number, number][] = [];

  for (let i = 0; i < SAMPLES; i += 1) {
    const theta = (i / SAMPLES) * Math.PI * 2;
    const r = rA[i]! + (rB[i]! - rA[i]!) * p;
    pts.push([50 + r * Math.cos(theta), 50 + r * Math.sin(theta)]);
  }

  // Quadratic midpoint smoothing keeps scalloped lobes crisp without corners.
  const first = pts[0]!;
  const last = pts[SAMPLES - 1]!;
  const startX = (last[0] + first[0]) / 2;
  const startY = (last[1] + first[1]) / 2;
  const parts = [`M${startX.toFixed(2)},${startY.toFixed(2)}`];

  for (let i = 0; i < SAMPLES; i += 1) {
    const curr = pts[i]!;
    const next = pts[(i + 1) % SAMPLES]!;
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    parts.push(`Q${curr[0].toFixed(2)},${curr[1].toFixed(2)} ${midX.toFixed(2)},${midY.toFixed(2)}`);
  }
  parts.push('Z');
  return parts.join(' ');
}

const STATIC_CACHE = new Map<ShapeKind, string>();

export function shapePath(kind: ShapeKind): string {
  let cached = STATIC_CACHE.get(kind);
  if (!cached) {
    cached = morphShapePath(kind, kind, 1);
    STATIC_CACHE.set(kind, cached);
  }
  return cached;
}
