import audioWorkletUrl from './screenAudioWorklet.ts?worker&url';

/**
 * Decodes kind 8/9 Opus packets from `/web/v1/screen` via WebCodecs `AudioDecoder`
 * and plays them through a same-origin `AudioWorkletNode` with a 40–200 ms buffer.
 * Must be started from a user tap so iOS Safari unlocks `AudioContext`.
 */
export class ScreenAudioPlayer {
  private ctx: AudioContext | null = null;
  private worklet: AudioWorkletNode | null = null;
  private decoder: AudioDecoder | null = null;
  private lastHead: Uint8Array | null = null;
  private stopped = false;
  private ready = false;

  async start(): Promise<void> {
    if (this.stopped) return;
    if (typeof AudioDecoder === 'undefined' || typeof AudioWorkletNode === 'undefined') {
      throw new Error('unsupported');
    }
    const Ctor =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('unsupported');

    const ctx = new Ctor({ sampleRate: 48_000, latencyHint: 'interactive' });
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    await ctx.audioWorklet.addModule(audioWorkletUrl);
    if (this.stopped) {
      void ctx.close().catch(() => {});
      return;
    }
    const node = new AudioWorkletNode(ctx, 'ii-screen-audio', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    node.connect(ctx.destination);
    this.worklet = node;
    this.ready = true;

    if (this.lastHead) {
      this.configureDecoder(this.lastHead);
    }
  }

  onConfig(opusHead: Uint8Array): void {
    if (this.stopped) return;
    this.lastHead = new Uint8Array(opusHead);
    this.worklet?.port.postMessage({ type: 'reset' });
    if (this.ready) {
      this.configureDecoder(this.lastHead);
    }
  }

  onPacket(ptsUs: number, data: Uint8Array): void {
    if (this.stopped || !this.ready) return;
    if (!this.decoder && this.lastHead) {
      this.configureDecoder(this.lastHead);
    }
    const dec = this.decoder;
    if (!dec || dec.state !== 'configured') return;
    try {
      const chunk = new EncodedAudioChunk({
        type: 'key',
        timestamp: ptsUs,
        data,
      });
      dec.decode(chunk);
    } catch {
      this.reopenDecoder();
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.ready = false;
    this.closeDecoder();
    if (this.worklet) {
      try {
        this.worklet.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.worklet = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private configureDecoder(head: Uint8Array): void {
    this.closeDecoder();
    try {
      const dec = new AudioDecoder({
        output: (audioData) => this.handleAudioData(audioData),
        error: () => this.reopenDecoder(),
      });
      dec.configure({
        codec: 'opus',
        sampleRate: 48_000,
        numberOfChannels: 2,
        description: head,
      });
      this.decoder = dec;
    } catch {
      this.decoder = null;
    }
  }

  private reopenDecoder(): void {
    if (this.stopped || !this.lastHead) return;
    this.configureDecoder(this.lastHead);
  }

  private closeDecoder(): void {
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') this.decoder.close();
      } catch {
        // Ignore close errors.
      }
      this.decoder = null;
    }
  }

  private handleAudioData(data: AudioData): void {
    try {
      if (this.stopped || !this.worklet) return;
      const frames = data.numberOfFrames;
      if (frames <= 0) return;
      const channels = data.numberOfChannels;
      const left = new Float32Array(frames);
      const right = new Float32Array(frames);
      const format = data.format ?? 'f32-planar';

      if (format === 'f32-planar') {
        data.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
        if (channels >= 2) {
          data.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
        } else {
          right.set(left);
        }
      } else {
        // Fallback for interleaved formats: request f32 interleaved and deinterleave.
        const interleaved = new Float32Array(frames * Math.max(1, channels));
        data.copyTo(interleaved, { planeIndex: 0, format: 'f32' });
        if (channels >= 2) {
          for (let i = 0; i < frames; i++) {
            left[i] = interleaved[i * channels]!;
            right[i] = interleaved[i * channels + 1]!;
          }
        } else {
          left.set(interleaved);
          right.set(interleaved);
        }
      }
      this.worklet.port.postMessage({ type: 'pcm', left, right }, [left.buffer, right.buffer]);
    } finally {
      data.close();
    }
  }
}
