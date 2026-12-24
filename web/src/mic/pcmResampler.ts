export const MIC_TARGET_RATE = 48_000;
export const MIC_CHUNK_SAMPLES = 960; // 20 ms at 48 kHz
export const MIC_CHUNK_BYTES = MIC_CHUNK_SAMPLES * 2; // mono s16le

export interface PcmChunkResult {
  pcm: Uint8Array;
  level: number;
}

/** Converts normalized [-1, 1] mono Float32 samples into signed 16-bit little-endian PCM bytes. */
export function floatToS16Le(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    const s16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, s16)), true);
  }
  return out;
}

/** Computes a perceptually scaled 0..1 level from mono Float32 samples. */
export function computeLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  return Math.max(0, Math.min(1, rms * 3.5));
}

/**
 * Streaming linear resampler + 20 ms chunker from any browser `AudioContext.sampleRate`
 * into 48 kHz mono `s16le` frames (960 samples = 1920 bytes per message).
 */
export class PcmChunker {
  private readonly inputRate: number;
  private readonly targetRate: number;
  private readonly chunkSamples: number;
  private readonly step: number;

  private readonly outBuf: Float32Array;
  private outLen = 0;
  private phase = 0;
  private prevSample = 0;
  private hasPrev = false;
  private muted = false;

  constructor(
    inputRate: number,
    targetRate: number = MIC_TARGET_RATE,
    chunkSamples: number = MIC_CHUNK_SAMPLES,
  ) {
    this.inputRate = Math.max(1, inputRate);
    this.targetRate = Math.max(1, targetRate);
    this.chunkSamples = Math.max(1, chunkSamples);
    this.step = this.inputRate / this.targetRate;
    this.outBuf = new Float32Array(this.chunkSamples);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  reset(): void {
    this.outLen = 0;
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;
  }

  push(input: Float32Array): PcmChunkResult[] {
    if (input.length === 0) return [];
    const chunks: PcmChunkResult[] = [];

    if (this.inputRate === this.targetRate) {
      let i = 0;
      while (i < input.length) {
        const take = Math.min(this.chunkSamples - this.outLen, input.length - i);
        if (this.muted) {
          this.outBuf.fill(0, this.outLen, this.outLen + take);
        } else {
          this.outBuf.set(input.subarray(i, i + take), this.outLen);
        }
        this.outLen += take;
        i += take;
        if (this.outLen === this.chunkSamples) {
          chunks.push(this.emitChunk());
        }
      }
      return chunks;
    }

    // Linear interpolation across consecutive input blocks.
    const len = input.length;
    if (!this.hasPrev) {
      this.prevSample = input[0]!;
      this.hasPrev = true;
    }

    while (this.phase < len) {
      const idx = Math.floor(this.phase);
      const frac = this.phase - idx;
      const s0 = idx === 0 ? this.prevSample : input[idx - 1]!;
      const s1 = input[idx]!;
      const sample = s0 + (s1 - s0) * frac;

      this.outBuf[this.outLen] = this.muted ? 0 : sample;
      this.outLen += 1;
      if (this.outLen === this.chunkSamples) {
        chunks.push(this.emitChunk());
      }
      this.phase += this.step;
    }

    this.phase -= len;
    this.prevSample = input[len - 1]!;
    return chunks;
  }

  private emitChunk(): PcmChunkResult {
    const level = this.muted ? 0 : computeLevel(this.outBuf);
    const pcm = floatToS16Le(this.outBuf);
    this.outLen = 0;
    return { pcm, level };
  }
}
