import { afterEach, describe, expect, it } from 'vitest';
import {
  audioSig,
  clearAllTopics,
  handleIncomingMessage,
  isLockedSig,
  modesSig,
  pcMediaSig,
  presetsSig,
  workspacesSig,
} from '../../src/link/topics';

describe('topics lock behaviour', () => {
  afterEach(() => {
    clearAllTopics();
  });

  it('keeps topics intact across lock/unlock and stores topics pushed while locked', () => {
    handleIncomingMessage({ t: 'workspaces', active: 2, list: [{ id: 1, windows: 1 }, { id: 2, windows: 3 }] });
    handleIncomingMessage({ t: 'modes', active: 'focus', list: [{ id: 'focus', name: 'Focus', icon: 'tune' }] });
    handleIncomingMessage({ t: 'presets', active: 'Midnight', list: ['Midnight', 'Dawn'] });
    handleIncomingMessage({
      t: 'audio',
      out: 101,
      in: 201,
      outputs: [{ id: 101, name: 'Headphones', vol: 0.7, mute: false }],
      inputs: [],
      apps: [],
      ee: null,
    });
    handleIncomingMessage({
      t: 'pcMedia',
      on: true,
      id: 'p1',
      app: 'Music',
      title: 'Track',
      artist: 'Artist',
      playing: true,
      position: 10_000,
      length: 200_000,
      rate: 1,
      canPlay: true,
      canPause: true,
      canNext: true,
      canPrevious: true,
      canSeek: true,
    });

    // Lock the PC: signals must NOT be wiped because shell only sends `state` on unlock.
    handleIncomingMessage({ t: 'state', on: ['lock'] });
    expect(isLockedSig.value).toBe(true);
    expect(workspacesSig.value?.active).toBe(2);
    expect(modesSig.value?.active).toBe('focus');
    expect(presetsSig.value?.active).toBe('Midnight');
    expect(audioSig.value?.out).toBe(101);
    expect(pcMediaSig.value?.title).toBe('Track');

    // Topics pushed while locked are still stored.
    handleIncomingMessage({ t: 'workspaces', active: 4, list: [{ id: 4, windows: 2 }] });
    expect(workspacesSig.value?.active).toBe(4);

    // Unlocking makes the stored topics immediately available again.
    handleIncomingMessage({ t: 'state', on: [] });
    expect(isLockedSig.value).toBe(false);
    expect(workspacesSig.value?.active).toBe(4);
    expect(audioSig.value?.out).toBe(101);

    // clearAllTopics (forget/revoke) wipes everything.
    clearAllTopics();
    expect(workspacesSig.value).toBeNull();
    expect(modesSig.value).toBeNull();
    expect(presetsSig.value).toBeNull();
    expect(audioSig.value).toBeNull();
    expect(pcMediaSig.value).toBeNull();
  });
});
