import { describe, expect, it } from 'vitest';
import { KBD_SENTINEL, KeyboardInputTranslator, type KbdOutEvent } from '../../src/link/keyboard';

describe('KeyboardInputTranslator', () => {
  it('translates insertText, deleteContentBackward, deleteContentForward and insertLineBreak without duplicating on trailing input', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    expect(kbd.beforeInput({ inputType: 'insertText', data: 'a' })).toBe(true);
    expect(kbd.input({ inputType: 'insertText', data: 'a', value: `${KBD_SENTINEL}a` })).toEqual({
      resetValue: KBD_SENTINEL,
    });

    expect(kbd.beforeInput({ inputType: 'deleteContentBackward' })).toBe(true);
    expect(kbd.input({ inputType: 'deleteContentBackward', value: '' })).toEqual({
      resetValue: KBD_SENTINEL,
    });

    expect(kbd.beforeInput({ inputType: 'deleteContentForward' })).toBe(true);
    expect(kbd.beforeInput({ inputType: 'insertLineBreak' })).toBe(true);

    expect(out).toEqual([
      { t: 'kbd', text: 'a' },
      { t: 'kbd', key: 'BackSpace', mods: [] },
      { t: 'kbd', key: 'Delete', mods: [] },
      { t: 'kbd', key: 'Return', mods: [] },
    ]);
  });

  it('handles Chrome composition order for an accent ("ã") without duplicating', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    kbd.compositionStart();
    expect(kbd.beforeInput({ inputType: 'insertCompositionText', data: '˜' })).toBe(false);
    expect(kbd.input({ inputType: 'insertCompositionText', data: '˜', value: `${KBD_SENTINEL}˜`, isComposing: true })).toEqual({
      resetValue: null,
    });
    expect(kbd.beforeInput({ inputType: 'insertCompositionText', data: 'ã' })).toBe(false);
    expect(kbd.input({ inputType: 'insertCompositionText', data: 'ã', value: `${KBD_SENTINEL}ã`, isComposing: true })).toEqual({
      resetValue: null,
    });
    expect(out).toHaveLength(0);

    kbd.compositionEnd('ã');
    // Trailing input event after compositionend must be suppressed.
    expect(kbd.input({ value: `${KBD_SENTINEL}ã`, isComposing: false })).toEqual({
      resetValue: KBD_SENTINEL,
    });

    expect(out).toEqual([{ t: 'kbd', text: 'ã' }]);
  });

  it('handles Safari composition order (insertCompositionText, input, deleteCompositionText, insertFromComposition, compositionend) for "ã"', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    kbd.compositionStart();
    expect(kbd.beforeInput({ inputType: 'insertCompositionText', data: '˜' })).toBe(false);
    expect(kbd.input({ inputType: 'insertCompositionText', data: '˜', value: `${KBD_SENTINEL}˜`, isComposing: true })).toEqual({
      resetValue: null,
    });
    // deleteCompositionText must NEVER send BackSpace (neither in beforeinput nor in input).
    expect(kbd.beforeInput({ inputType: 'deleteCompositionText', data: null })).toBe(false);
    expect(kbd.input({ inputType: 'deleteCompositionText', data: null, value: '', isComposing: false })).toEqual({
      resetValue: null,
    });
    expect(kbd.beforeInput({ inputType: 'insertFromComposition', data: 'ã' })).toBe(false);
    expect(kbd.input({ inputType: 'insertFromComposition', data: 'ã', value: `${KBD_SENTINEL}ã`, isComposing: false })).toEqual({
      resetValue: null,
    });
    kbd.compositionEnd('ã');

    // A subsequent fallback input (no beforeinput) must NOT be swallowed.
    expect(kbd.input({ value: `${KBD_SENTINEL}ok` })).toEqual({ resetValue: KBD_SENTINEL });

    expect(out).toEqual([
      { t: 'kbd', text: 'ã' },
      { t: 'kbd', text: 'ok' },
    ]);
  });

  it('never sends BackSpace on deleteCompositionText even outside active composition', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    expect(kbd.beforeInput({ inputType: 'deleteCompositionText', data: null })).toBe(false);
    expect(kbd.input({ inputType: 'deleteCompositionText', data: null, value: '' })).toEqual({
      resetValue: KBD_SENTINEL,
    });
    expect(out).toEqual([]);
  });

  it('does not swallow dictation without data after a prevented beforeinput', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    // Prevented beforeinput: no input event follows, leaving suppressNextInput set.
    expect(kbd.beforeInput({ inputType: 'insertText', data: 'x' })).toBe(true);

    // Dictation fires beforeinput with no data, followed by input with the dictated text.
    expect(kbd.beforeInput({ inputType: 'insertFromDictation', data: null })).toBe(false);
    expect(
      kbd.input({ inputType: 'insertFromDictation', data: null, value: `${KBD_SENTINEL}hello world` }),
    ).toEqual({ resetValue: KBD_SENTINEL });

    expect(out).toEqual([
      { t: 'kbd', text: 'x' },
      { t: 'kbd', text: 'hello world' },
    ]);
  });

  it('applies sticky modifiers to the next single character or named key and clears them', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    kbd.toggleMod('ctrl');
    kbd.toggleMod('shift');
    expect(kbd.getMods()).toEqual(['ctrl', 'shift']);

    kbd.beforeInput({ inputType: 'insertText', data: 'c' });
    expect(kbd.getMods()).toEqual([]);

    kbd.toggleMod('alt');
    kbd.sendNamedKey('Tab');
    expect(kbd.getMods()).toEqual([]);

    expect(out).toEqual([
      { t: 'kbd', key: 'c', mods: ['ctrl', 'shift'] },
      { t: 'kbd', key: 'Tab', mods: ['alt'] },
    ]);
  });

  it('falls back to input diffing when beforeinput did not fire', () => {
    const out: KbdOutEvent[] = [];
    const kbd = new KeyboardInputTranslator((e) => out.push(e));

    expect(kbd.input({ value: `${KBD_SENTINEL}hello world` })).toEqual({
      resetValue: KBD_SENTINEL,
    });
    expect(kbd.input({ value: '' })).toEqual({ resetValue: KBD_SENTINEL });

    expect(out).toEqual([
      { t: 'kbd', text: 'hello world' },
      { t: 'kbd', key: 'BackSpace', mods: [] },
    ]);
  });
});
