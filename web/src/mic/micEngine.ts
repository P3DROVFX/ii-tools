import { MediaSocket, type MediaSocketState } from '../link/mediaSocket';
import { MIC_TARGET_RATE } from './pcmResampler';
import micWorkletUrl from './micWorklet.ts?worker&url';

export interface MicAudioPrefs {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export const MIC_PREFS_KEY = 'ii.mic.prefs.v1';

export const DEFAULT_MIC_PREFS: MicAudioPrefs = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export function loadMicPrefs(): MicAudioPrefs {
  try {
    const raw = localStorage.getItem(MIC_PREFS_KEY);
    if (!raw) return { ...DEFAULT_MIC_PREFS };
    const p = JSON.parse(raw) as Partial<MicAudioPrefs> | null;
    if (!p || typeof p !== 'object') return { ...DEFAULT_MIC_PREFS };
    return {
      echoCancellation:
        typeof p.echoCancellation === 'boolean' ? p.echoCancellation : DEFAULT_MIC_PREFS.echoCancellation,
      noiseSuppression:
        typeof p.noiseSuppression === 'boolean' ? p.noiseSuppression : DEFAULT_MIC_PREFS.noiseSuppression,
      autoGainControl:
        typeof p.autoGainControl === 'boolean' ? p.autoGainControl : DEFAULT_MIC_PREFS.autoGainControl,
    };
  } catch {
    return { ...DEFAULT_MIC_PREFS };
  }
}

export function saveMicPrefs(prefs: MicAudioPrefs): void {
  try {
    localStorage.setItem(MIC_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors.
  }
}

const MIC_BUFFER_LIMIT_BYTES = 64 * 1024;

export interface MicEngineCallbacks {
  onSocketState?: (state: MediaSocketState) => void;
  onLevel?: (level: number) => void;
  onStats?: (kbps: number) => void;
  onSocketClosed?: (reason: string) => void;
}

/**
 * Captures microphone audio via `getUserMedia` + `AudioWorklet` (48 kHz mono s16le, 20 ms chunks)
 * and streams it over `/web/v1/mic`.
 */
export class MicEngine {
  private readonly callbacks: MicEngineCallbacks;
  private stream: MediaStream | null = null;
  private track: MediaStreamTrack | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private silentGain: GainNode | null = null;
  private socket: MediaSocket | null = null;
  private muted = false;
  private running = false;
  private bytesSentSec = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  constructor(callbacks: MicEngineCallbacks) {
    this.callbacks = callbacks;
  }

  /** Requests microphone permission and opens the audio track before asking the PC to arm. */
  async prepare(prefs: MicAudioPrefs): Promise<void> {
    this.releaseAudio();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: prefs.echoCancellation,
        noiseSuppression: prefs.noiseSuppression,
        autoGainControl: prefs.autoGainControl,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: MIC_TARGET_RATE },
      },
      video: false,
    });
    this.stream = stream;
    this.track = stream.getAudioTracks()[0] ?? null;
  }

  async applyProcessing(prefs: MicAudioPrefs): Promise<void> {
    if (!this.track) return;
    try {
      await this.track.applyConstraints({
        echoCancellation: prefs.echoCancellation,
        noiseSuppression: prefs.noiseSuppression,
        autoGainControl: prefs.autoGainControl,
      });
    } catch {
      // Some browsers ignore live constraint updates on active audio tracks.
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.worklet?.port.postMessage({ type: 'mute', muted });
    if (muted) this.callbacks.onLevel?.(0);
  }

  /** Starts the AudioWorklet graph and streams 20 ms s16le chunks over `/web/v1/mic`. */
  async startStream(token: string, muted: boolean): Promise<void> {
    this.stopStream(false);
    if (!this.stream) throw new Error('mic');
    this.muted = muted;
    this.running = true;

    const Ctor =
      typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor || typeof AudioWorkletNode === 'undefined') {
      throw new Error('mic');
    }

    let ctx: AudioContext;
    try {
      ctx = new Ctor({ sampleRate: MIC_TARGET_RATE, latencyHint: 'interactive' });
    } catch {
      ctx = new Ctor({ latencyHint: 'interactive' });
    }
    this.ctx = ctx;

    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    await ctx.audioWorklet.addModule(micWorkletUrl);
    if (!this.running) {
      this.releaseGraph();
      return;
    }

    const source = ctx.createMediaStreamSource(this.stream);
    const worklet = new AudioWorkletNode(ctx, 'ii-mic-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
    });
    // Zero-gain sink keeps WebKit's AudioWorklet pulling frames without playing feedback.
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    source.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.source = source;
    this.worklet = worklet;
    this.silentGain = silentGain;

    worklet.port.postMessage({ type: 'mute', muted: this.muted });
    worklet.port.onmessage = (ev: MessageEvent) => {
      if (!this.running) return;
      const msg = ev.data as { type: 'chunk'; pcm: Uint8Array; level: number };
      if (msg.type !== 'chunk') return;
      this.callbacks.onLevel?.(this.muted ? 0 : msg.level);
      const sock = this.socket;
      if (!sock || sock.getState() !== 'open') return;
      if (sock.getBufferedAmount() > MIC_BUFFER_LIMIT_BYTES) return;
      if (sock.sendBinary(msg.pcm)) {
        this.bytesSentSec += msg.pcm.byteLength;
      }
    };

    const sock = new MediaSocket({
      kind: 'mic',
      token,
      onState: (st) => this.callbacks.onSocketState?.(st),
      onOpen: () => {
        sock.sendText({ t: 'meta', rate: MIC_TARGET_RATE });
      },
      onClose: (reason) => {
        if (this.running) {
          this.stopStream(false);
          this.callbacks.onSocketClosed?.(reason);
        }
      },
    });
    this.socket = sock;
    sock.connect();

    this.statsTimer = setInterval(() => {
      const kbps = Math.round((this.bytesSentSec * 8) / 1000);
      this.bytesSentSec = 0;
      this.callbacks.onStats?.(kbps);
    }, 1000);
  }

  stopStream(sendBye = true): void {
    this.running = false;
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.releaseGraph();
    if (this.socket) {
      this.socket.close('manual', sendBye);
      this.socket = null;
    }
    this.callbacks.onLevel?.(0);
  }

  close(sendBye = true): void {
    this.stopStream(sendBye);
    this.releaseAudio();
  }

  private releaseGraph(): void {
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      try {
        this.worklet.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.worklet = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.source = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      this.silentGain = null;
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  private releaseAudio(): void {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
      this.stream = null;
    }
    this.track = null;
  }
}
