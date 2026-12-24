export type KbdMod = 'ctrl' | 'alt' | 'super' | 'shift';

export type KbdOutEvent =
  | { t: 'kbd'; text: string }
  | { t: 'kbd'; key: string; mods: KbdMod[] };

export interface BeforeInputLike {
  inputType: string;
  data?: string | null;
}

export interface InputLike {
  inputType?: string;
  data?: string | null;
  value: string;
  isComposing?: boolean;
}

/** Sentinel character kept in the focus field so iOS always allows Backspace. */
export const KBD_SENTINEL = ' ';

/**
 * Pure keyboard input translator for iOS Safari & desktop browsers.
 * Handles `beforeinput`, `input`, and IME composition (accents, dictation) in both
 * Safari and Chrome event orders without duplicating text or sending spurious BackSpace.
 */
export class KeyboardInputTranslator {
  private readonly onEmit: (ev: KbdOutEvent) => void;
  private mods = new Set<KbdMod>();
  private composing = false;
  // Prevents a trailing `input` event from duplicating what `beforeinput` or `compositionend` already emitted.
  private suppressNextInput = false;
  // Set when Safari commits composition via `beforeinput(insertFromComposition)` before `compositionend`.
  private committedFromComposition = false;

  constructor(onEmit: (ev: KbdOutEvent) => void) {
    this.onEmit = onEmit;
  }

  getMods(): KbdMod[] {
    return Array.from(this.mods);
  }

  isComposing(): boolean {
    return this.composing;
  }

  toggleMod(mod: KbdMod): KbdMod[] {
    if (this.mods.has(mod)) this.mods.delete(mod);
    else this.mods.add(mod);
    return this.getMods();
  }

  clearMods(): void {
    this.mods.clear();
  }

  /** Emits a named key (e.g. Escape, Tab, Left, F1) with any active sticky modifiers. */
  sendNamedKey(key: string): void {
    const activeMods = this.consumeMods();
    this.onEmit({ t: 'kbd', key, mods: activeMods });
  }

  compositionStart(): void {
    this.composing = true;
    this.suppressNextInput = false;
    this.committedFromComposition = false;
  }

  compositionEnd(data: string | null | undefined): void {
    this.composing = false;
    if (this.committedFromComposition) {
      this.committedFromComposition = false;
      this.suppressNextInput = false;
      return;
    }
    if (data && data.length > 0) {
      this.emitTextOrShortcut(data);
      this.suppressNextInput = true;
    }
  }

  /**
   * Handles `beforeinput`. Returns `true` when the event was translated and emitted
   * (so the caller may preventDefault, and a trailing `input` will not duplicate it).
   */
  beforeInput(ev: BeforeInputLike): boolean {
    // Always clear stale suppression from a previous prevented beforeinput or Safari compositionEnd.
    this.suppressNextInput = false;

    if (ev.inputType === 'insertCompositionText' || ev.inputType === 'deleteCompositionText') {
      return false;
    }

    if (ev.inputType === 'insertFromComposition') {
      if (ev.data && ev.data.length > 0) {
        this.emitTextOrShortcut(ev.data);
        this.suppressNextInput = true;
        if (this.composing) {
          this.committedFromComposition = true;
          return false;
        }
        return true;
      }
      return false;
    }

    if (this.composing) return false;

    switch (ev.inputType) {
      case 'insertText':
      case 'insertReplacementText':
      case 'insertFromPaste':
      case 'insertFromDictation': {
        if (ev.data && ev.data.length > 0) {
          this.emitTextOrShortcut(ev.data);
          this.suppressNextInput = true;
          return true;
        }
        return false;
      }
      case 'deleteContentBackward':
      case 'deleteWordBackward':
      case 'deleteSoftLineBackward':
      case 'deleteHardLineBackward': {
        this.sendNamedKey('BackSpace');
        this.suppressNextInput = true;
        return true;
      }
      case 'deleteContentForward':
      case 'deleteWordForward': {
        this.sendNamedKey('Delete');
        this.suppressNextInput = true;
        return true;
      }
      case 'insertLineBreak':
      case 'insertParagraph': {
        this.sendNamedKey('Return');
        this.suppressNextInput = true;
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * Fallback handler for `input` events when `beforeinput` did not carry data
   * (some iOS dictation and autocorrect paths). Always returns the sentinel value
   * the input element should be reset to (unless composing).
   */
  input(ev: InputLike): { resetValue: string | null } {
    if (ev.inputType === 'deleteCompositionText') {
      return { resetValue: this.composing ? null : KBD_SENTINEL };
    }
    if (this.composing || ev.isComposing) {
      if (this.committedFromComposition && ev.inputType === 'insertFromComposition') {
        this.suppressNextInput = false;
      }
      return { resetValue: null };
    }
    if (this.suppressNextInput) {
      this.suppressNextInput = false;
      return { resetValue: KBD_SENTINEL };
    }

    if (ev.inputType === 'deleteContentBackward' || ev.value.length === 0) {
      this.sendNamedKey('BackSpace');
      return { resetValue: KBD_SENTINEL };
    }

    if (ev.inputType === 'insertLineBreak' || ev.inputType === 'insertParagraph') {
      this.sendNamedKey('Return');
      return { resetValue: KBD_SENTINEL };
    }

    // Diff against the leading sentinel space.
    const raw = ev.value.startsWith(KBD_SENTINEL) ? ev.value.slice(KBD_SENTINEL.length) : ev.value;
    if (raw.length > 0) {
      this.emitTextOrShortcut(raw);
    }
    return { resetValue: KBD_SENTINEL };
  }

  /** Resets composition and sticky modifiers (e.g. on page hide, exit, or socket loss). */
  reset(): void {
    this.composing = false;
    this.suppressNextInput = false;
    this.committedFromComposition = false;
    this.mods.clear();
  }

  private emitTextOrShortcut(text: string): void {
    if (this.mods.size > 0 && text.length === 1) {
      const activeMods = this.consumeMods();
      this.onEmit({ t: 'kbd', key: text, mods: activeMods });
      return;
    }
    // Any multi-char text clears sticky modifiers and sends as UTF-8 text.
    this.mods.clear();
    this.onEmit({ t: 'kbd', text });
  }

  private consumeMods(): KbdMod[] {
    const active = Array.from(this.mods);
    this.mods.clear();
    return active;
  }
}
