export type MediaUnsupportedReason =
  | 'webcodecs'
  | 'iosAudio'
  | 'cameraApi'
  | 'videoEncoder'
  | 'micApi'
  | 'audioWorklet';

export interface CapabilityCheck {
  supported: boolean;
  reason?: MediaUnsupportedReason;
}

function getAudioContextCtor(): unknown {
  if (typeof globalThis === 'undefined') return undefined;
  const g = globalThis as Record<string, unknown>;
  return g.AudioContext ?? g.webkitAudioContext;
}

function hasGetUserMedia(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

/** Checks whether the browser can decode the PC's H.264 stream with WebCodecs. */
export function canDecodeScreen(): CapabilityCheck {
  if (typeof VideoDecoder === 'undefined') {
    return { supported: false, reason: 'webcodecs' };
  }
  return { supported: true };
}

/** Checks whether the browser can decode and play the PC's Opus audio stream. */
export function canScreenAudio(): CapabilityCheck {
  if (
    typeof AudioDecoder === 'undefined' ||
    typeof AudioWorkletNode === 'undefined' ||
    typeof getAudioContextCtor() !== 'function'
  ) {
    return { supported: false, reason: 'iosAudio' };
  }
  return { supported: true };
}

/** Checks whether the browser can capture camera video and encode H.264 via WebCodecs. */
export function canWebcam(): CapabilityCheck {
  if (!hasGetUserMedia()) {
    return { supported: false, reason: 'cameraApi' };
  }
  if (typeof VideoEncoder === 'undefined') {
    return { supported: false, reason: 'videoEncoder' };
  }
  return { supported: true };
}

/** Checks whether the browser can capture microphone audio and stream PCM via AudioWorklet. */
export function canMic(): CapabilityCheck {
  if (!hasGetUserMedia()) {
    return { supported: false, reason: 'micApi' };
  }
  if (typeof AudioWorkletNode === 'undefined' || typeof getAudioContextCtor() !== 'function') {
    return { supported: false, reason: 'audioWorklet' };
  }
  return { supported: true };
}

/** Returns the browser-supported media capabilities to announce in `caps`. */
export function getBrowserMediaCaps(): string[] {
  const caps: string[] = [];
  if (canWebcam().supported) caps.push('camera');
  if (canMic().supported) caps.push('mic');
  return caps;
}
