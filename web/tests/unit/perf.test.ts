import { describe, expect, it } from 'vitest';
import { formatBytes } from '../../src/screens/PerfScreen';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe('formatBytes', () => {
  it('converts bytes strictly, showing MiB below 1 GiB and GiB at or above 1 GiB', () => {
    expect(formatBytes(0)).toBe('0 MiB');
    // Small numbers are bytes, never guessed as GiB or MiB.
    expect(formatBytes(16)).toBe('0 MiB');
    expect(formatBytes(512 * MIB)).toBe('512 MiB');
    expect(formatBytes(Math.round(0.4 * GIB))).toBe('410 MiB');
    expect(formatBytes(GIB)).toBe('1.0 GiB');
    expect(formatBytes(Math.round(5.4 * GIB))).toBe('5.4 GiB');
    expect(formatBytes(Math.round(14.2 * GIB))).toBe('14.2 GiB');
    expect(formatBytes(32 * GIB)).toBe('32.0 GiB');
  });

  it('returns an em-dash for missing, non-finite, or negative values', () => {
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });
});
