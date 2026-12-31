import { MediaSocket, type MediaSocketState } from '../link/mediaSocket';
import {
  avcCToAnnexBSpsPps,
  buildCameraPacket,
  CAMERA_KEYFRAME_INTERVAL_US,
  CAMERA_PACKET_CONFIG,
  CAMERA_PACKET_DELTA,
  CAMERA_PACKET_KEY,
  computeCameraRotation,
  extractAnnexBSpsPps,
  qualityDimensions,
  shouldDropCameraFrame,
  type CameraLens,
  type CameraQuality,
  type CameraRot,
} from './cameraHelpers';

export interface CameraTrackCapabilities {
  hasTorch: boolean;
  zoomMin: number;
  zoomMax: number;
  zoomStep: number;
  width: number;
  height: number;
}

interface TrackCapRange {
  min?: number;
  max?: number;
  step?: number;
}

interface ExtendedTrackCaps {
  torch?: boolean;
  zoom?: TrackCapRange;
}

interface RvfcVideo {
  requestVideoFrameCallback?: (cb: (now: number, metadata: unknown) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
}

interface TrackProcessorCtor {
  new (opts: { track: MediaStreamTrack }): { readable: ReadableStream<VideoFrame> };
}

export interface CameraEngineCallbacks {
  onCaps?: (caps: CameraTrackCapabilities) => void;
  onSocketState?: (state: MediaSocketState) => void;
  onStats?: (kbps: number, fps: number) => void;
  onError?: (code: string) => void;
  onSocketClosed?: (reason: string) => void;
}

/**
 * Manages camera capture (`getUserMedia`), live preview track constraints (torch/zoom),
 * WebCodecs H.264 Annex-B encoding at 30 fps, and streaming over `/web/v1/camera`.
 */
export class CameraEngine {
  private readonly callbacks: CameraEngineCallbacks;
  private stream: MediaStream | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private previewEl: HTMLVideoElement | null = null;
  private socket: MediaSocket | null = null;
  private encoder: VideoEncoder | null = null;

  private lens: CameraLens = 'front';
  private quality: CameraQuality = '720p';
  private mirror = false;
  private encWidth = 0;
  private encHeight = 0;
  private lastRot: CameraRot = 0;
  private lastSpsPps: Uint8Array | null = null;
  private forceKeyNext = true;
  private lastKeyPtsUs = -Infinity;
  private streaming = false;
  private closed = false;

  private trackReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private rvfcId = 0;
  private rafId = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private bytesSentSec = 0;
  private framesSentSec = 0;

  private readonly onOrientationChange = () => {
    this.sendMetaIfStreaming();
  };

  constructor(callbacks: CameraEngineCallbacks) {
    this.callbacks = callbacks;
  }

  getDimensions(): { w: number; h: number; rot: CameraRot } {
    const w = this.encWidth || this.previewEl?.videoWidth || qualityDimensions(this.quality).width;
    const h = this.encHeight || this.previewEl?.videoHeight || qualityDimensions(this.quality).height;
    return { w: w & ~1, h: h & ~1, rot: this.lastRot };
  }

  async openPreview(
    videoEl: HTMLVideoElement,
    lens: CameraLens,
    quality: CameraQuality,
    mirror: boolean,
  ): Promise<CameraTrackCapabilities> {
    this.stopPreviewTracks();
    this.previewEl = videoEl;
    this.lens = lens;
    this.quality = quality;
    this.mirror = mirror;

    const dims = qualityDimensions(quality);
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: lens === 'front' ? 'user' : 'environment' },
        width: { ideal: dims.width },
        height: { ideal: dims.height },
        frameRate: { ideal: 30, max: 30 },
      },
      audio: false,
    });
    if (this.closed) {
      for (const t of stream.getTracks()) t.stop();
      throw new Error('closed');
    }

    this.stream = stream;
    const track = stream.getVideoTracks()[0] ?? null;
    this.videoTrack = track;
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    await videoEl.play().catch(() => {});

    const settings = track?.getSettings?.();
    const width = (settings?.width || videoEl.videoWidth || dims.width) & ~1;
    const height = (settings?.height || videoEl.videoHeight || dims.height) & ~1;
    this.encWidth = width;
    this.encHeight = height;

    const rawCaps = (track?.getCapabilities?.() ?? {}) as ExtendedTrackCaps;
    const zoomMin = typeof rawCaps.zoom?.min === 'number' ? rawCaps.zoom.min : 1;
    const zoomMax = typeof rawCaps.zoom?.max === 'number' ? rawCaps.zoom.max : 1;
    const zoomStep = typeof rawCaps.zoom?.step === 'number' && rawCaps.zoom.step > 0 ? rawCaps.zoom.step : 0.1;
    const caps: CameraTrackCapabilities = {
      hasTorch: rawCaps.torch === true,
      zoomMin,
      zoomMax,
      zoomStep,
      width,
      height,
    };
    this.callbacks.onCaps?.(caps);
    if (this.streaming) {
      await this.configureEncoder(width, height);
      this.startFramePump();
    }
    return caps;
  }

  async applyTorch(on: boolean): Promise<boolean> {
    if (!this.videoTrack) return false;
    try {
      await this.videoTrack.applyConstraints({
        advanced: [{ torch: on } as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }

  async applyZoom(zoom: number): Promise<boolean> {
    if (!this.videoTrack) return false;
    try {
      await this.videoTrack.applyConstraints({
        advanced: [{ zoom } as MediaTrackConstraintSet],
      });
      return true;
    } catch {
      return false;
    }
  }

  setMirror(mirror: boolean): void {
    this.mirror = mirror;
    this.sendMetaIfStreaming();
  }

  /** Connects `/web/v1/camera` with the server token and begins H.264 Annex-B streaming. */
  async startStream(token: string): Promise<void> {
    this.stopStream(false);
    if (!this.videoTrack || !this.previewEl) {
      throw new Error('camera');
    }
    this.streaming = true;
    this.forceKeyNext = true;
    this.lastKeyPtsUs = -Infinity;
    this.lastSpsPps = null;

    if (typeof window !== 'undefined') {
      window.addEventListener('orientationchange', this.onOrientationChange);
      window.screen?.orientation?.addEventListener?.('change', this.onOrientationChange);
    }

    const sock = new MediaSocket({
      kind: 'camera',
      token,
      onState: (st) => this.callbacks.onSocketState?.(st),
      onOpen: () => {
        this.forceKeyNext = true;
        this.sendMetaIfStreaming();
        if (this.lastSpsPps) {
          sock.sendBinary(buildCameraPacket(CAMERA_PACKET_CONFIG, 0, this.lastSpsPps));
        }
      },
      onText: (msg) => {
        if (msg.t === 'key') {
          this.forceKeyNext = true;
        }
      },
      onClose: (reason) => {
        if (this.streaming) {
          this.stopStream(false);
          this.callbacks.onSocketClosed?.(reason);
        }
      },
    });
    this.socket = sock;
    sock.connect();

    this.statsTimer = setInterval(() => {
      const kbps = Math.round((this.bytesSentSec * 8) / 1000);
      const fps = this.framesSentSec;
      this.bytesSentSec = 0;
      this.framesSentSec = 0;
      this.callbacks.onStats?.(kbps, fps);
    }, 1000);

    await this.configureEncoder(this.encWidth || 1280, this.encHeight || 720);
    if (this.streaming) this.startFramePump();
  }

  stopStream(sendBye = true): void {
    this.streaming = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('orientationchange', this.onOrientationChange);
      window.screen?.orientation?.removeEventListener?.('change', this.onOrientationChange);
    }
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.stopFramePump();
    this.closeEncoder();
    if (this.socket) {
      this.socket.close('manual', sendBye);
      this.socket = null;
    }
  }

  close(): void {
    this.closed = true;
    this.stopStream(true);
    this.stopPreviewTracks();
  }

  private stopPreviewTracks(): void {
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
    this.videoTrack = null;
    if (this.previewEl) {
      this.previewEl.srcObject = null;
    }
  }

  private sendMetaIfStreaming(): void {
    if (!this.streaming || !this.socket || this.socket.getState() !== 'open') return;
    const angle =
      typeof window !== 'undefined'
        ? (window.screen?.orientation?.angle ?? 0)
        : 0;
    const facing = this.lens === 'front' ? 'user' : 'environment';
    const rot = computeCameraRotation(angle, facing, true);
    this.lastRot = rot;
    const w = (this.encWidth || this.previewEl?.videoWidth || qualityDimensions(this.quality).width) & ~1;
    const h = (this.encHeight || this.previewEl?.videoHeight || qualityDimensions(this.quality).height) & ~1;
    this.socket.sendText({
      t: 'meta',
      w,
      h,
      rot,
      fps: 30,
      mirror: this.mirror,
    });
  }

  private async configureEncoder(width: number, height: number): Promise<void> {
    this.closeEncoder();
    const w = Math.max(16, width & ~1);
    const h = Math.max(16, height & ~1);
    this.encWidth = w;
    this.encHeight = h;
    const { bitrate } = qualityDimensions(this.quality);

    const enc = new VideoEncoder({
      output: (chunk, metadata) => this.handleEncodedChunk(chunk, metadata),
      error: () => {
        if (this.streaming) {
          this.stopStream(true);
          this.callbacks.onError?.('encoder');
        }
      },
    });

    const codecs = ['avc1.42001f', 'avc1.42e01f', 'avc1.4d0028', 'avc1.640028'];
    let chosen: string | null = null;
    for (const codec of codecs) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: w,
          height: h,
          framerate: 30,
          bitrate,
          latencyMode: 'realtime',
          avc: { format: 'annexb' },
        });
        if (res.supported) {
          chosen = codec;
          break;
        }
      } catch {
        // Try next codec profile.
      }
    }

    // Stopped, or reconfigured again, while the browser was answering.
    if (!this.streaming || this.encWidth !== w || this.encHeight !== h) {
      enc.close();
      return;
    }
    enc.configure({
      codec: chosen ?? 'avc1.42001f',
      width: w,
      height: h,
      framerate: 30,
      bitrate,
      latencyMode: 'realtime',
      avc: { format: 'annexb' },
    });
    this.encoder = enc;
    this.forceKeyNext = true;
    this.sendMetaIfStreaming();
  }

  private closeEncoder(): void {
    if (this.encoder) {
      try {
        if (this.encoder.state !== 'closed') this.encoder.close();
      } catch {
        // Ignore cleanup errors.
      }
      this.encoder = null;
    }
  }

  private handleEncodedChunk(chunk: EncodedVideoChunk, metadata?: EncodedVideoChunkMetadata): void {
    const sock = this.socket;
    if (!this.streaming || !sock || sock.getState() !== 'open') return;

    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);

    if (chunk.type === 'key') {
      let spsPps = extractAnnexBSpsPps(bytes);
      if (!spsPps && metadata?.decoderConfig?.description) {
        const desc = metadata.decoderConfig.description;
        const rawDesc =
          desc instanceof ArrayBuffer
            ? new Uint8Array(desc)
            : new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
        spsPps = avcCToAnnexBSpsPps(rawDesc);
      }
      if (spsPps) {
        this.lastSpsPps = spsPps;
        const cfgPkt = buildCameraPacket(CAMERA_PACKET_CONFIG, chunk.timestamp, spsPps);
        if (sock.sendBinary(cfgPkt)) {
          this.bytesSentSec += cfgPkt.byteLength;
        }
      }
    }

    if (shouldDropCameraFrame(sock.getBufferedAmount())) {
      if (chunk.type !== 'key') return;
    }

    const kind = chunk.type === 'key' ? CAMERA_PACKET_KEY : CAMERA_PACKET_DELTA;
    const pkt = buildCameraPacket(kind, chunk.timestamp, bytes);
    if (sock.sendBinary(pkt)) {
      this.bytesSentSec += pkt.byteLength;
      this.framesSentSec += 1;
    }
  }

  private encodeVideoFrame(frame: VideoFrame): void {
    try {
      if (!this.streaming || !this.encoder || this.encoder.state !== 'configured') return;
      const sock = this.socket;
      if (!sock || sock.getState() !== 'open') return;

      const fw = (frame.displayWidth || frame.codedWidth) & ~1;
      const fh = (frame.displayHeight || frame.codedHeight) & ~1;
      if (fw > 0 && fh > 0 && (fw !== this.encWidth || fh !== this.encHeight)) {
        // Device rotated and swapped dimensions: reconfigure encoder and push fresh meta.
        void this.configureEncoder(fw, fh);
        return;
      }

      if (shouldDropCameraFrame(sock.getBufferedAmount()) || this.encoder.encodeQueueSize > 2) {
        return;
      }

      const ptsUs = frame.timestamp;
      const keyFrame =
        this.forceKeyNext || ptsUs - this.lastKeyPtsUs >= CAMERA_KEYFRAME_INTERVAL_US;
      if (keyFrame) {
        this.forceKeyNext = false;
        this.lastKeyPtsUs = ptsUs;
      }
      this.encoder.encode(frame, { keyFrame });
    } finally {
      frame.close();
    }
  }

  private startFramePump(): void {
    this.stopFramePump();
    const track = this.videoTrack;
    const videoEl = this.previewEl;
    const rvfcEl = videoEl as unknown as RvfcVideo | null;
    const ProcessorCtor = (globalThis as { MediaStreamTrackProcessor?: TrackProcessorCtor })
      .MediaStreamTrackProcessor;

    if (track && typeof ProcessorCtor === 'function') {
      try {
        const processor = new ProcessorCtor({ track });
        const reader = processor.readable.getReader();
        this.trackReader = reader;
        void (async () => {
          try {
            while (this.streaming && this.trackReader === reader) {
              const { value, done } = await reader.read();
              if (done || !value) break;
              this.encodeVideoFrame(value);
            }
          } catch {
            // Reader cancelled on stop.
          }
        })();
        return;
      } catch {
        // Fall through to requestVideoFrameCallback.
      }
    }

    if (videoEl && rvfcEl && typeof rvfcEl.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (!this.streaming || !videoEl) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          try {
            const frame = new VideoFrame(videoEl, { timestamp: Math.round(performance.now() * 1000) });
            this.encodeVideoFrame(frame);
          } catch {
            // Skip frame if video is transitioning.
          }
        }
        this.rvfcId = rvfcEl.requestVideoFrameCallback!(onFrame);
      };
      this.rvfcId = rvfcEl.requestVideoFrameCallback(onFrame);
      return;
    }

    if (videoEl) {
      const onRaf = () => {
        if (!this.streaming || !videoEl) return;
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          try {
            const frame = new VideoFrame(videoEl, { timestamp: Math.round(performance.now() * 1000) });
            this.encodeVideoFrame(frame);
          } catch {
            // Skip frame.
          }
        }
        this.rafId = requestAnimationFrame(onRaf);
      };
      this.rafId = requestAnimationFrame(onRaf);
    }
  }

  private stopFramePump(): void {
    if (this.trackReader) {
      const r = this.trackReader;
      this.trackReader = null;
      void r.cancel().catch(() => {});
    }
    const rvfcEl = this.previewEl as unknown as RvfcVideo | null;
    if (this.rvfcId && rvfcEl?.cancelVideoFrameCallback) {
      rvfcEl.cancelVideoFrameCallback(this.rvfcId);
      this.rvfcId = 0;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }
}
