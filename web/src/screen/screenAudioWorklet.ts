// Same-origin AudioWorkletProcessor for PC sound playback (48 kHz stereo, 40–200 ms adaptive cushion).

interface WorkletPort {
  onmessage: ((ev: MessageEvent) => void) | null;
}

declare abstract class AudioWorkletProcessor {
  readonly port: WorkletPort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(name: string, processorCtor: new () => AudioWorkletProcessor): void;

const SAMPLE_RATE = 48_000;
const MIN_TARGET_FRAMES = Math.round(SAMPLE_RATE * 0.04); // 40 ms
const MAX_TARGET_FRAMES = Math.round(SAMPLE_RATE * 0.2); // 200 ms
const SLACK_FRAMES = Math.round(SAMPLE_RATE * 0.07); // 70 ms
const CAPACITY_FRAMES = Math.round(SAMPLE_RATE * 0.5); // 500 ms ring buffer

class ScreenAudioProcessor extends AudioWorkletProcessor {
  private readonly left = new Float32Array(CAPACITY_FRAMES);
  private readonly right = new Float32Array(CAPACITY_FRAMES);
  private readPos = 0;
  private writePos = 0;
  private available = 0;
  private started = false;
  private targetFrames = MIN_TARGET_FRAMES;
  private cleanBlocks = 0;

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'pcm'; left: Float32Array; right: Float32Array }
        | { type: 'reset' };
      if (msg.type === 'reset') {
        this.readPos = 0;
        this.writePos = 0;
        this.available = 0;
        this.started = false;
        this.targetFrames = MIN_TARGET_FRAMES;
        this.cleanBlocks = 0;
        return;
      }
      if (msg.type === 'pcm') {
        this.pushFrames(msg.left, msg.right);
      }
    };
  }

  private pushFrames(l: Float32Array, r: Float32Array): void {
    const n = Math.min(l.length, r.length);
    if (n <= 0) return;

    // If buffer grows far past target + slack, skip oldest samples to keep latency bounded.
    const maxBuffered = this.targetFrames + SLACK_FRAMES;
    if (this.available + n > maxBuffered) {
      const drop = Math.min(this.available, this.available + n - this.targetFrames);
      this.readPos = (this.readPos + drop) % CAPACITY_FRAMES;
      this.available -= drop;
    }

    for (let i = 0; i < n; i++) {
      this.left[this.writePos] = l[i]!;
      this.right[this.writePos] = r[i]!;
      this.writePos = (this.writePos + 1) % CAPACITY_FRAMES;
    }
    this.available = Math.min(CAPACITY_FRAMES, this.available + n);
    if (!this.started && this.available >= this.targetFrames) {
      this.started = true;
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0]!;
    const outR = out[1] ?? outL;
    const frames = outL.length;

    if (!this.started || this.available < frames) {
      if (this.started && this.available < frames) {
        // Underrun: fade out remaining samples and grow cushion within 40–200 ms.
        for (let i = 0; i < frames; i++) {
          if (this.available > 0) {
            const gain = 1 - i / frames;
            outL[i] = this.left[this.readPos]! * gain;
            outR[i] = this.right[this.readPos]! * gain;
            this.readPos = (this.readPos + 1) % CAPACITY_FRAMES;
            this.available -= 1;
          } else {
            outL[i] = 0;
            outR[i] = 0;
          }
        }
        this.started = false;
        this.cleanBlocks = 0;
        this.targetFrames = Math.min(MAX_TARGET_FRAMES, this.targetFrames + Math.round(SAMPLE_RATE * 0.025));
      } else {
        outL.fill(0);
        if (outR !== outL) outR.fill(0);
      }
      return true;
    }

    for (let i = 0; i < frames; i++) {
      outL[i] = this.left[this.readPos]!;
      outR[i] = this.right[this.readPos]!;
      this.readPos = (this.readPos + 1) % CAPACITY_FRAMES;
    }
    this.available -= frames;

    this.cleanBlocks += 1;
    if (this.cleanBlocks >= 375) {
      // ~1 s of clean playback: gently step cushion back down toward 40 ms.
      this.cleanBlocks = 0;
      if (this.targetFrames > MIN_TARGET_FRAMES) {
        this.targetFrames = Math.max(MIN_TARGET_FRAMES, this.targetFrames - Math.round(SAMPLE_RATE * 0.005));
      }
    }
    return true;
  }
}

registerProcessor('ii-screen-audio', ScreenAudioProcessor);
