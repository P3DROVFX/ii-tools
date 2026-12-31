interface WakeLockSentinelLike {
  released?: boolean;
  release(): Promise<void>;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

/**
 * Holds a Screen Wake Lock while a media session is active and releases it cleanly
 * on stop, hide, or unmount. Silently no-ops on browsers without the Wake Lock API.
 */
export class ScreenWakeLock {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;

  async acquire(): Promise<void> {
    this.wanted = true;
    if (this.sentinel && !this.sentinel.released) return;
    if (typeof navigator === 'undefined') return;
    const nav = navigator as unknown as NavigatorWithWakeLock;
    if (!nav.wakeLock?.request) return;
    try {
      const s = await nav.wakeLock.request('screen');
      if (!this.wanted) {
        await s.release().catch(() => {});
        return;
      }
      this.sentinel = s;
    } catch {
      // Wake lock can be rejected on low battery or unsupported contexts.
    }
  }

  release(): void {
    this.wanted = false;
    const s = this.sentinel;
    this.sentinel = null;
    if (s && !s.released) {
      void s.release().catch(() => {});
    }
  }
}
