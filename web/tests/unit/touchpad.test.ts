import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BACKLOG_BYTES,
  MOVE_INTERVAL_MS,
  TouchpadStreamer,
  type PadOutEvent,
} from '../../src/link/touchpad';

describe('TouchpadStreamer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams immediately from the first pointerdown with no slop or synthetic taps, and lifts with []', () => {
    let clock = 100;
    const out: PadOutEvent[] = [];
    const pad = new TouchpadStreamer({
      onEmit: (e) => out.push(e),
      now: () => clock,
    });

    pad.pointerDown({ id: 42, x: 0.1234567, y: 0.9876543 });
    expect(out).toEqual([{ t: 'pad', f: [[0, 0.12346, 0.98765]], ts: 100 }]);

    clock = 130;
    pad.pointerUp(42);
    expect(out).toEqual([
      { t: 'pad', f: [[0, 0.12346, 0.98765]], ts: 100 },
      { t: 'pad', f: [], ts: 130 },
    ]);
  });

  it('coalesces pure moves (newest wins) to one per 8 ms and holds while bufferedAmount > 2048', () => {
    vi.useFakeTimers();
    let clock = 1000;
    let buffered = 0;
    const out: PadOutEvent[] = [];
    const pad = new TouchpadStreamer({
      onEmit: (e) => out.push(e),
      getBufferedAmount: () => buffered,
      now: () => clock,
    });

    pad.pointerDown({ id: 7, x: 0.1, y: 0.2 });
    expect(out).toHaveLength(1);

    // Three rapid moves within 8 ms: none sent immediately, newest wins on flush.
    clock = 1002;
    pad.pointerMove({ id: 7, x: 0.2, y: 0.2 });
    clock = 1004;
    pad.pointerMove({ id: 7, x: 0.3, y: 0.2 });
    clock = 1006;
    pad.pointerMove({ id: 7, x: 0.4, y: 0.25 });
    expect(out).toHaveLength(1);

    // Advance timer to 8 ms: flush sends the newest position.
    clock = 1008;
    vi.advanceTimersByTime(MOVE_INTERVAL_MS);
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({ t: 'pad', f: [[0, 0.4, 0.25]], ts: 1008 });

    // Backlog above 2048 bytes holds moves until buffer drains.
    buffered = BACKLOG_BYTES + 1;
    clock = 1020;
    pad.pointerMove({ id: 7, x: 0.5, y: 0.3 });
    expect(out).toHaveLength(2);

    clock = 1028;
    vi.advanceTimersByTime(MOVE_INTERVAL_MS);
    expect(out).toHaveLength(2);

    // Newer move while held replaces the pending move.
    clock = 1030;
    pad.pointerMove({ id: 7, x: 0.65, y: 0.35 });
    buffered = 0;
    clock = 1036;
    vi.advanceTimersByTime(MOVE_INTERVAL_MS);
    expect(out).toHaveLength(3);
    expect(out[2]).toEqual({ t: 'pad', f: [[0, 0.65, 0.35]], ts: 1036 });
  });

  it('maps raw pointerIds to stable 0..4 ids, caps at 5 fingers, and sends finger-set changes at once', () => {
    let clock = 50;
    const out: PadOutEvent[] = [];
    const pad = new TouchpadStreamer({
      onEmit: (e) => out.push(e),
      now: () => clock,
    });

    // 5 fingers with large arbitrary pointerIds -> slots 0..4.
    pad.pointerDown({ id: 101, x: 0.1, y: 0.1 });
    clock = 51;
    pad.pointerDown({ id: 202, x: 0.2, y: 0.2 });
    clock = 52;
    pad.pointerDown({ id: 303, x: 0.3, y: 0.3 });
    clock = 53;
    pad.pointerDown({ id: 404, x: 0.4, y: 0.4 });
    clock = 54;
    pad.pointerDown({ id: 505, x: 0.5, y: 0.5 });
    expect(pad.getActiveCount()).toBe(5);
    expect(out).toHaveLength(5);
    expect(out[4]).toEqual({
      t: 'pad',
      f: [
        [0, 0.1, 0.1],
        [1, 0.2, 0.2],
        [2, 0.3, 0.3],
        [3, 0.4, 0.4],
        [4, 0.5, 0.5],
      ],
      ts: 54,
    });

    // 6th finger is ignored.
    clock = 55;
    pad.pointerDown({ id: 606, x: 0.6, y: 0.6 });
    pad.pointerMove({ id: 606, x: 0.7, y: 0.7 });
    expect(pad.getActiveCount()).toBe(5);
    expect(out).toHaveLength(5);

    // Cancelling one finger lifts only that finger and frees its slot (slot 1).
    clock = 60;
    pad.pointerCancel(202);
    expect(pad.getActiveCount()).toBe(4);
    expect(out[5]).toEqual({
      t: 'pad',
      f: [
        [0, 0.1, 0.1],
        [2, 0.3, 0.3],
        [3, 0.4, 0.4],
        [4, 0.5, 0.5],
      ],
      ts: 60,
    });

    // Next finger reuses the freed slot 1.
    clock = 65;
    pad.pointerDown({ id: 707, x: 0.8, y: 0.8 });
    expect(out[6]).toEqual({
      t: 'pad',
      f: [
        [0, 0.1, 0.1],
        [1, 0.8, 0.8],
        [2, 0.3, 0.3],
        [3, 0.4, 0.4],
        [4, 0.5, 0.5],
      ],
      ts: 65,
    });
  });

  it('keeps ts monotonic even if the clock steps backward', () => {
    let clock = 500;
    const out: PadOutEvent[] = [];
    const pad = new TouchpadStreamer({
      onEmit: (e) => out.push(e),
      now: () => clock,
    });

    pad.pointerDown({ id: 1, x: 0.5, y: 0.5 });
    clock = 450; // backward step
    pad.pointerUp(1);

    expect(out).toEqual([
      { t: 'pad', f: [[0, 0.5, 0.5]], ts: 500 },
      { t: 'pad', f: [], ts: 500 },
    ]);
  });

  it('releases all fingers and held on-screen buttons on releaseAll', () => {
    let clock = 100;
    const out: PadOutEvent[] = [];
    const pad = new TouchpadStreamer({
      onEmit: (e) => out.push(e),
      now: () => clock,
    });

    pad.setButton('left', true);
    pad.setButton('right', true);
    pad.pointerDown({ id: 10, x: 0.2, y: 0.2 });

    out.length = 0;
    clock = 150;
    pad.releaseAll();

    expect(out).toEqual([
      { t: 'pad', f: [], ts: 150 },
      { t: 'pad', btn: 'left', down: false },
      { t: 'pad', btn: 'right', down: false },
    ]);
    expect(pad.getActiveCount()).toBe(0);
  });
});
