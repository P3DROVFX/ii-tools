import { DecodeQueuePolicy } from './protocol';

type WorkerInMsg =
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number }
  | { type: 'packet'; kind: number; ptsUs: number; data: ArrayBuffer }
  | { type: 'resize'; width: number; height: number }
  | { type: 'reset' }
  | { type: 'close' };

type WorkerOutMsg =
  | { type: 'firstFrame'; width: number; height: number }
  | { type: 'idr'; force: true }
  | { type: 'fatal'; reason: string }
  | { type: 'stats'; fps: number };

interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerInMsg>) => void) | null;
  postMessage(msg: WorkerOutMsg): void;
}

const workerSelf = self as unknown as WorkerScope;

const policy = new DecodeQueuePolicy();
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let decoder: VideoDecoder | null = null;
let configuredCodec: string | null = null;
let firstFrameSent = false;
let closed = false;

let latestFrame: VideoFrame | null = null;
let drawScheduled = false;
let framesThisSecond = 0;
let fpsTimer: ReturnType<typeof setInterval> | null = null;

function post(msg: WorkerOutMsg): void {
  workerSelf.postMessage(msg);
}

function drawLatest(): void {
  drawScheduled = false;
  const frame = latestFrame;
  latestFrame = null;
  if (!frame) return;
  try {
    if (canvas && ctx) {
      const w = frame.displayWidth || frame.codedWidth;
      const h = frame.displayHeight || frame.codedHeight;
      if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
      if (!firstFrameSent) {
        firstFrameSent = true;
        post({ type: 'firstFrame', width: w, height: h });
      }
    }
  } finally {
    frame.close();
  }
}

function handleDecodedFrame(frame: VideoFrame): void {
  framesThisSecond += 1;
  if (latestFrame) {
    latestFrame.close();
  }
  latestFrame = frame;
  if (!drawScheduled) {
    drawScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(drawLatest);
    } else {
      drawLatest();
    }
  }
}

function destroyDecoder(): void {
  if (decoder) {
    try {
      if (decoder.state !== 'closed') decoder.close();
    } catch {
      // Ignore cleanup errors.
    }
    decoder = null;
  }
  configuredCodec = null;
}

function handleDecoderError(): void {
  if (closed) return;
  destroyDecoder();
  const res = policy.onDecoderError(performance.now());
  if (res.fatal) {
    post({ type: 'fatal', reason: 'decoder' });
    return;
  }
  if (res.requestIdr) {
    post({ type: 'idr', force: true });
  }
}

function ensureConfigured(codec: string): boolean {
  if (decoder && decoder.state === 'configured' && configuredCodec === codec) {
    return true;
  }
  destroyDecoder();
  try {
    const dec = new VideoDecoder({
      output: handleDecodedFrame,
      error: () => handleDecoderError(),
    });
    // Annex-B H.264 stream without `description` so SPS/PPS rides inline with key frames.
    dec.configure({
      codec,
      optimizeForLatency: true,
    });
    decoder = dec;
    configuredCodec = codec;
    return true;
  } catch {
    handleDecoderError();
    return false;
  }
}

function handlePacket(kind: number, ptsUs: number, data: ArrayBuffer): void {
  if (closed) return;
  const bytes = new Uint8Array(data);
  const queueSize = decoder ? decoder.decodeQueueSize : 0;
  const decision = policy.onPacket(kind, ptsUs, bytes, queueSize, performance.now());

  if (decision.action === 'config') {
    if (decision.codec) {
      ensureConfigured(decision.codec);
    }
    return;
  }

  if (decision.action === 'drop') {
    if (decision.requestIdr) {
      post({ type: 'idr', force: true });
    }
    return;
  }

  const codec = configuredCodec ?? 'avc1.42e01f';
  if (!ensureConfigured(codec) || !decoder || decoder.state !== 'configured') return;

  try {
    const chunk = new EncodedVideoChunk({
      type: decision.key ? 'key' : 'delta',
      timestamp: decision.ptsUs,
      data: decision.data,
    });
    decoder.decode(chunk);
  } catch {
    handleDecoderError();
  }
}

workerSelf.onmessage = (ev: MessageEvent<WorkerInMsg>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'init':
      closed = false;
      firstFrameSent = false;
      canvas = msg.canvas;
      canvas.width = Math.max(1, msg.width);
      canvas.height = Math.max(1, msg.height);
      ctx = canvas.getContext('2d', { alpha: false });
      if (fpsTimer !== null) clearInterval(fpsTimer);
      fpsTimer = setInterval(() => {
        post({ type: 'stats', fps: framesThisSecond });
        framesThisSecond = 0;
      }, 1000);
      break;
    case 'packet':
      handlePacket(msg.kind, msg.ptsUs, msg.data);
      break;
    case 'resize':
      if (canvas && msg.width > 0 && msg.height > 0) {
        canvas.width = msg.width;
        canvas.height = msg.height;
      }
      break;
    case 'reset':
      destroyDecoder();
      policy.resetForReconnect();
      break;
    case 'close':
      closed = true;
      if (fpsTimer !== null) {
        clearInterval(fpsTimer);
        fpsTimer = null;
      }
      if (latestFrame) {
        latestFrame.close();
        latestFrame = null;
      }
      destroyDecoder();
      ctx = null;
      canvas = null;
      break;
  }
};
