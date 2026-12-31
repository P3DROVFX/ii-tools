export type CameraLens = 'front' | 'main';
export type CameraQuality = '720p' | '1080p';
export type CameraRot = 0 | 90 | 180 | 270;

export const CAMERA_PACKET_CONFIG = 0;
export const CAMERA_PACKET_DELTA = 1;
export const CAMERA_PACKET_KEY = 2;
export const CAMERA_BUFFER_LIMIT_BYTES = 512 * 1024;
export const CAMERA_KEYFRAME_INTERVAL_US = 2_000_000;

/**
 * Builds a binary webcam packet `[u8 kind][u64 pts µs BE][Annex-B bytes]`
 * matching `camera.rs` (`b[0]`, `b[9..]`).
 */
export function buildCameraPacket(
  kind: typeof CAMERA_PACKET_CONFIG | typeof CAMERA_PACKET_DELTA | typeof CAMERA_PACKET_KEY,
  ptsUs: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(9 + payload.byteLength);
  const view = new DataView(out.buffer);
  const clampedPts = Math.max(0, Math.floor(ptsUs));
  const hi = Math.floor(clampedPts / 4294967296);
  const lo = clampedPts >>> 0;
  view.setUint8(0, kind);
  view.setUint32(1, hi, false);
  view.setUint32(5, lo, false);
  out.set(payload, 9);
  return out;
}

/** Returns true when outbound socket backlog exceeds 512 KiB and the frame should be dropped. */
export function shouldDropCameraFrame(
  bufferedAmount: number,
  limitBytes: number = CAMERA_BUFFER_LIMIT_BYTES,
): boolean {
  return bufferedAmount > limitBytes;
}

/** Normalizes any degree value into `{0, 90, 180, 270}`. */
export function normalizeRotation(deg: number): CameraRot {
  if (!Number.isFinite(deg)) return 0;
  const norm = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

/**
 * Computes the `meta.rot` value (0/90/180/270) for the PC decoder.
 * When `browserAutoRotates` is true (standard WebRTC `getUserMedia`), the browser already
 * delivers frames upright for the current screen orientation, so `rot` is 0 and `w`/`h`
 * reflect the rotated frame dimensions. When `browserAutoRotates` is false (raw landscape
 * sensor frames), maps `screenAngle` to the counter-rotation needed on the PC.
 */
export function computeCameraRotation(
  screenAngle: number,
  facing: 'user' | 'environment',
  browserAutoRotates = true,
): CameraRot {
  if (browserAutoRotates) return 0;
  const angle = normalizeRotation(screenAngle);
  if (facing === 'user') {
    return normalizeRotation(90 - angle);
  }
  return normalizeRotation(90 + angle);
}

/**
 * Scans an Annex-B H.264 buffer and extracts all SPS (type 7) and PPS (type 8) NAL units
 * with 4-byte start codes (`00 00 00 01`) for `kind 0` codec config packets.
 */
export function extractAnnexBSpsPps(annexB: Uint8Array): Uint8Array | null {
  const len = annexB.byteLength;
  const starts: { nalStart: number; end: number }[] = [];
  let i = 0;
  while (i < len - 3) {
    let scLen = 0;
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      scLen = 3;
    } else if (
      i < len - 4 &&
      annexB[i] === 0 &&
      annexB[i + 1] === 0 &&
      annexB[i + 2] === 0 &&
      annexB[i + 3] === 1
    ) {
      scLen = 4;
    }
    if (scLen > 0) {
      if (starts.length > 0) {
        starts[starts.length - 1]!.end = i;
      }
      starts.push({ nalStart: i + scLen, end: len });
      i += scLen;
    } else {
      i += 1;
    }
  }

  const kept: Uint8Array[] = [];
  let total = 0;
  for (const s of starts) {
    if (s.nalStart >= s.end) continue;
    const nalType = annexB[s.nalStart]! & 0x1f;
    if (nalType === 7 || nalType === 8) {
      const unit = annexB.subarray(s.nalStart, s.end);
      kept.push(unit);
      total += 4 + unit.byteLength;
    }
  }
  if (kept.length === 0) return null;

  const out = new Uint8Array(total);
  let off = 0;
  for (const unit of kept) {
    out[off] = 0;
    out[off + 1] = 0;
    out[off + 2] = 0;
    out[off + 3] = 1;
    out.set(unit, off + 4);
    off += 4 + unit.byteLength;
  }
  return out;
}

/**
 * Extracts Annex-B SPS/PPS from an AVCDecoderConfigurationRecord (`avcC`), used as a
 * fallback if a browser's `VideoEncoder` reports `metadata.decoderConfig.description`.
 */
export function avcCToAnnexBSpsPps(avcC: Uint8Array): Uint8Array | null {
  if (avcC.byteLength < 7 || avcC[0] !== 1) return null;
  const parts: Uint8Array[] = [];
  let total = 0;
  let off = 5;

  const numSps = avcC[off]! & 0x1f;
  off += 1;
  for (let i = 0; i < numSps; i++) {
    if (off + 2 > avcC.byteLength) return null;
    const len = (avcC[off]! << 8) | avcC[off + 1]!;
    off += 2;
    if (off + len > avcC.byteLength) return null;
    parts.push(avcC.subarray(off, off + len));
    total += 4 + len;
    off += len;
  }

  if (off >= avcC.byteLength) return null;
  const numPps = avcC[off]!;
  off += 1;
  for (let i = 0; i < numPps; i++) {
    if (off + 2 > avcC.byteLength) return null;
    const len = (avcC[off]! << 8) | avcC[off + 1]!;
    off += 2;
    if (off + len > avcC.byteLength) return null;
    parts.push(avcC.subarray(off, off + len));
    total += 4 + len;
    off += len;
  }

  if (parts.length === 0) return null;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out[pos] = 0;
    out[pos + 1] = 0;
    out[pos + 2] = 0;
    out[pos + 3] = 1;
    out.set(p, pos + 4);
    pos += 4 + p.byteLength;
  }
  return out;
}

export function qualityDimensions(quality: CameraQuality): { width: number; height: number; bitrate: number } {
  if (quality === '1080p') {
    return { width: 1920, height: 1080, bitrate: 5_000_000 };
  }
  return { width: 1280, height: 720, bitrate: 2_500_000 };
}
