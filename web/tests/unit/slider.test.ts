import { afterEach, describe, expect, it, vi } from 'vitest';
import { SliderController } from '../../src/link/slider';

describe('SliderController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('throttles drag sends to ~20/s and always sends the last value on release', () => {
    vi.useFakeTimers();
    let now = 1_000;
    const advance = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    const sent: number[] = [];

    const ctrl = new SliderController({
      initial: 0.5,
      throttleMs: 50,
      echoIgnoreMs: 300,
      now: () => now,
      onSend: (v) => sent.push(v),
    });

    ctrl.drag(0.6);
    expect(sent).toEqual([0.6]);

    advance(10);
    ctrl.drag(0.65);
    advance(10);
    ctrl.drag(0.7);
    expect(sent).toEqual([0.6]);

    advance(30);
    expect(sent).toEqual([0.6, 0.7]);

    advance(10);
    ctrl.drag(0.75);
    expect(sent).toEqual([0.6, 0.7]);

    // Final release always flushes the latest value even inside the throttle window.
    advance(5);
    ctrl.end(0.78);
    expect(sent).toEqual([0.6, 0.7, 0.78]);
    expect(ctrl.getValue()).toBe(0.78);
    ctrl.dispose();
  });

  it('ignores server echoes while held and for 300 ms after release, then applies the latest deferred value', () => {
    vi.useFakeTimers();
    let now = 2_000;
    const advance = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    const changes: number[] = [];

    const ctrl = new SliderController({
      initial: 0.5,
      throttleMs: 50,
      echoIgnoreMs: 300,
      now: () => now,
      onSend: () => {},
      onChange: (v) => changes.push(v),
    });

    ctrl.drag(0.8);
    // Server value while held is deferred, not dropped.
    expect(ctrl.receiveServer(0.5)).toBe(0.8);

    ctrl.end(0.85);
    // 200 ms after release -> still ignored, but latest server value is kept.
    advance(200);
    expect(ctrl.receiveServer(0.72)).toBe(0.85);
    expect(ctrl.receiveServer(0.76)).toBe(0.85);

    // 300 ms after release -> guard expires and latest deferred server value is applied automatically.
    advance(100);
    expect(ctrl.getValue()).toBe(0.76);
    expect(changes.at(-1)).toBe(0.76);

    // Subsequent server updates apply immediately.
    expect(ctrl.receiveServer(0.84)).toBe(0.84);
    ctrl.dispose();
  });

  it('sends only once on release when sendOnReleaseOnly is set and holds until acceptServerNow or guard end', () => {
    vi.useFakeTimers();
    let now = 5_000;
    const advance = (ms: number) => {
      now += ms;
      vi.advanceTimersByTime(ms);
    };
    const sent: number[] = [];

    const ctrl = new SliderController({
      initial: 0.1,
      echoIgnoreMs: 1_500,
      sendOnReleaseOnly: true,
      now: () => now,
      onSend: (v) => sent.push(v),
    });

    ctrl.drag(0.2);
    advance(100);
    ctrl.drag(0.45);
    advance(100);
    ctrl.drag(0.6);
    expect(sent).toEqual([]);
    expect(ctrl.getValue()).toBe(0.6);

    // Release sends exactly one seek command and keeps the dragged position locally.
    ctrl.end(0.62);
    expect(sent).toEqual([0.62]);
    expect(ctrl.getValue()).toBe(0.62);

    // Local clock ticks during the 1.5 s guard do not snap back.
    advance(250);
    expect(ctrl.receiveServer(0.12)).toBe(0.62);
    advance(500);
    expect(ctrl.receiveServer(0.14)).toBe(0.62);

    // When 1.5 s passes without a new pcMedia, the deferred value applies.
    advance(750);
    expect(ctrl.getValue()).toBe(0.14);

    // A second seek accepted immediately when a new pcMedia arrives via acceptServerNow.
    ctrl.drag(0.8);
    ctrl.end(0.8);
    expect(sent).toEqual([0.62, 0.8]);
    advance(200);
    expect(ctrl.acceptServerNow(0.81)).toBe(0.81);
    expect(ctrl.getValue()).toBe(0.81);

    ctrl.dispose();
  });
});
