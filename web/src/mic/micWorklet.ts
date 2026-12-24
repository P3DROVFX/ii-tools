import { MIC_CHUNK_SAMPLES, MIC_TARGET_RATE, PcmChunker } from './pcmResampler';

// Same-origin AudioWorkletProcessor that resamples microphone input to 48 kHz mono s16le (20 ms chunks).

interface WorkletPort {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(msg: unknown, transfer?: Transferable[]): void;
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
declare const sampleRate: number;

class MicCaptureProcessor extends AudioWorkletProcessor {
  private readonly chunker: PcmChunker;
  private mixBuf = new Float32Array(0);

  constructor() {
    super();
    const rate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : MIC_TARGET_RATE;
    this.chunker = new PcmChunker(rate, MIC_TARGET_RATE, MIC_CHUNK_SAMPLES);
    this.port.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type: 'mute'; muted: boolean } | { type: 'reset' };
      if (msg.type === 'mute') {
        this.chunker.setMuted(Boolean(msg.muted));
      } else if (msg.type === 'reset') {
        this.chunker.reset();
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;

    let mono: Float32Array;
    if (input.length === 1) {
      mono = ch0;
    } else {
      const len = ch0.length;
      if (this.mixBuf.length !== len) {
        this.mixBuf = new Float32Array(len);
      }
      const chCount = input.length;
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let c = 0; c < chCount; c++) {
          sum += input[c]![i] ?? 0;
        }
        this.mixBuf[i] = sum / chCount;
      }
      mono = this.mixBuf;
    }

    const chunks = this.chunker.push(mono);
    for (const chunk of chunks) {
      this.port.postMessage(
        { type: 'chunk', pcm: chunk.pcm, level: chunk.level },
        [chunk.pcm.buffer],
      );
    }
    return true;
  }
}

registerProcessor('ii-mic-capture', MicCaptureProcessor);
