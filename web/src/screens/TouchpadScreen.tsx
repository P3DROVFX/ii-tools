import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { KBD_SENTINEL, KeyboardInputTranslator, type KbdMod } from '../link/keyboard';
import { hasCap, isOnlineSig, padErrSig } from '../link/topics';
import { TouchpadStreamer, type PadButton } from '../link/touchpad';
import { Icon } from '../ui/Icon';

const MOD_KEYS: readonly { id: KbdMod; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'super', label: 'Super' },
  { id: 'shift', label: 'Shift' },
];

const EXTRA_KEYS: readonly { key: string; label: string }[] = [
  { key: 'Escape', label: 'Esc' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Left', label: '←' },
  { key: 'Down', label: '↓' },
  { key: 'Up', label: '↑' },
  { key: 'Right', label: '→' },
  { key: 'Delete', label: 'Del' },
  { key: 'Home', label: 'Home' },
  { key: 'End', label: 'End' },
];

const F_KEYS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'] as const;

export default function TouchpadScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const supported = hasCap('touchpad');
  const problem = padErrSig.value;
  const ready = online && supported;

  const padRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const startedRef = useRef(false);

  const [kbdOpen, setKbdOpen] = useState(false);
  const [showFn, setShowFn] = useState(false);
  const [activeMods, setActiveMods] = useState<KbdMod[]>([]);
  const [downBtns, setDownBtns] = useState<Record<PadButton, boolean>>({
    left: false,
    middle: false,
    right: false,
  });
  const [viewportH, setViewportH] = useState<number | null>(null);

  const streamerRef = useRef<TouchpadStreamer | null>(null);
  if (!streamerRef.current) {
    streamerRef.current = new TouchpadStreamer({
      onEmit: (ev) => {
        linkHub.sendRaw(ev);
      },
      getBufferedAmount: () => linkHub.getBufferedAmount(),
    });
  }

  const kbdRef = useRef<KeyboardInputTranslator | null>(null);
  if (!kbdRef.current) {
    kbdRef.current = new KeyboardInputTranslator((ev) => {
      linkHub.sendRaw(ev);
    });
  }

  const releaseAllInputs = useCallback(() => {
    streamerRef.current?.releaseAll();
    kbdRef.current?.reset();
    setActiveMods([]);
    setDownBtns({ left: false, middle: false, right: false });
  }, []);

  const startPad = useCallback(() => {
    if (!online || !supported) return;
    const rect = padRef.current?.getBoundingClientRect();
    // Convert CSS px to approximate physical mm (~3.8 px/mm on phones) for libinput resolution.
    const w = rect && rect.width > 0 ? Math.max(40, Math.round(rect.width / 3.8)) : 80;
    const h = rect && rect.height > 0 ? Math.max(40, Math.round(rect.height / 3.8)) : 120;
    padErrSig.value = null;
    linkHub.sendRaw({ t: 'pad', a: 'start', w, h });
    startedRef.current = true;
  }, [online, supported]);

  const stopPad = useCallback(() => {
    releaseAllInputs();
    if (startedRef.current) {
      startedRef.current = false;
      linkHub.sendRaw({ t: 'pad', a: 'stop' });
    }
  }, [releaseAllInputs]);

  useEffect(() => {
    if (!ready) {
      releaseAllInputs();
      inputRef.current?.blur();
      startedRef.current = false;
      return;
    }
    startPad();
    const unsubRelease = linkHub.onReleaseInputs(() => {
      releaseAllInputs();
    });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopPad();
      } else {
        startPad();
      }
    };
    const onPageHide = () => stopPad();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unsubRelease();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stopPad();
    };
  }, [ready, startPad, stopPad, releaseAllInputs]);

  // Keep layout usable above the iOS software keyboard using visualViewport.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const vv = window.visualViewport;
    const update = () => {
      setViewportH(Math.round(vv.height));
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  const toNorm = (ev: PointerEvent) => {
    const el = padRef.current;
    if (!el) return { x: 0.5, y: 0.5 };
    const rect = el.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return {
      x: (ev.clientX - rect.left) / w,
      y: (ev.clientY - rect.top) / h,
    };
  };

  const onPadPointerDown = (ev: PointerEvent) => {
    if (!ready) return;
    ev.preventDefault();
    try {
      (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic pointer events may not have a capturable id.
    }
    const { x, y } = toNorm(ev);
    streamerRef.current?.pointerDown({ id: ev.pointerId, x, y });
  };

  const onPadPointerMove = (ev: PointerEvent) => {
    if (!ready) return;
    ev.preventDefault();
    const { x, y } = toNorm(ev);
    streamerRef.current?.pointerMove({ id: ev.pointerId, x, y });
  };

  const onPadPointerUp = (ev: PointerEvent) => {
    if (!ready) return;
    ev.preventDefault();
    streamerRef.current?.pointerUp(ev.pointerId);
  };

  const onPadPointerCancel = (ev: PointerEvent) => {
    ev.preventDefault();
    streamerRef.current?.pointerCancel(ev.pointerId);
  };

  const handleMouseBtn = (btn: PadButton, down: boolean) => {
    if (!ready && down) return;
    streamerRef.current?.setButton(btn, down);
    setDownBtns((prev) => (prev[btn] === down ? prev : { ...prev, [btn]: down }));
  };

  const keepFocusOnPointerDown = (ev: PointerEvent) => {
    // Prevent tapping modifier/special keys from blurring the iOS keyboard input.
    ev.preventDefault();
  };

  const toggleKeyboard = () => {
    if (!ready) return;
    const el = inputRef.current;
    if (!el) return;
    if (kbdOpen) {
      el.blur();
      setKbdOpen(false);
    } else {
      el.value = KBD_SENTINEL;
      el.focus();
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // Ignore selection errors.
      }
      setKbdOpen(true);
    }
  };

  const handleToggleMod = (mod: KbdMod) => {
    const next = kbdRef.current?.toggleMod(mod) ?? [];
    setActiveMods(next);
  };

  const handleNamedKey = (key: string) => {
    if (!ready) return;
    kbdRef.current?.sendNamedKey(key);
    setActiveMods(kbdRef.current?.getMods() ?? []);
  };

  const resetField = (el: HTMLInputElement | null) => {
    if (!el) return;
    el.value = KBD_SENTINEL;
    try {
      el.setSelectionRange(el.value.length, el.value.length);
    } catch {
      // Ignore selection errors when unfocused.
    }
  };

  const hintText = !online
    ? t('offlineBody')
    : !supported || problem === 'disabled'
      ? t('touchpadDisabled')
      : problem === 'uinput'
        ? t('touchpadErrUinput')
        : problem === 'keyboard'
          ? t('touchpadErrKeyboard')
          : t('touchpadHint');

  return (
    <main
      class="pad-page"
      style={viewportH !== null ? { height: `${viewportH}px` } : undefined}
    >
      <div class="top-bar pad-top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('touchpadTitle')}</h1>
        </div>
        <button
          type="button"
          class={`icon-btn ${kbdOpen ? 'icon-btn-primary' : 'icon-btn-pane'}`}
          aria-label={t('touchpadKeyboard')}
          aria-pressed={kbdOpen}
          disabled={!ready}
          onPointerDown={keepFocusOnPointerDown}
          onClick={toggleKeyboard}
          data-testid="touchpad-kbd-toggle"
        >
          <Icon name={kbdOpen ? 'keyboard_hide' : 'keyboard'} size={22} />
        </button>
      </div>

      <div
        ref={padRef}
        class="pad-surface"
        data-testid="touchpad-surface"
        onPointerDown={onPadPointerDown}
        onPointerMove={onPadPointerMove}
        onPointerUp={onPadPointerUp}
        onPointerCancel={onPadPointerCancel}
        onContextMenu={(ev) => ev.preventDefault()}
      >
        <p class={`pad-hint ${problem === 'uinput' ? 'is-error' : ''}`}>{hintText}</p>
      </div>

      <div class="pad-buttons" role="group" aria-label={t('touchpadTitle')}>
        {(['left', 'middle', 'right'] as const).map((btn) => {
          const label =
            btn === 'left'
              ? t('touchpadLeft')
              : btn === 'middle'
                ? t('touchpadMiddle')
                : t('touchpadRight');
          return (
            <button
              key={btn}
              type="button"
              class={`pad-btn ${downBtns[btn] ? 'is-down' : ''}`}
              disabled={!ready}
              data-testid={`pad-btn-${btn}`}
              onPointerDown={(ev) => {
                ev.preventDefault();
                try {
                  (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
                } catch {
                  // Ignore synthetic pointer capture error.
                }
                handleMouseBtn(btn, true);
              }}
              onPointerUp={(ev) => {
                ev.preventDefault();
                handleMouseBtn(btn, false);
              }}
              onPointerCancel={(ev) => {
                ev.preventDefault();
                handleMouseBtn(btn, false);
              }}
              onLostPointerCapture={() => handleMouseBtn(btn, false)}
            >
              <span class="type-title" style={{ fontSize: '14px' }}>
                {label}
              </span>
            </button>
          );
        })}
      </div>

      <div class="kbd-panel" data-testid="touchpad-kbd-panel">
        <div class="kbd-keys-row">
          {MOD_KEYS.map((m) => {
            const on = activeMods.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                class={`kbd-chip ${on ? 'is-active' : ''}`}
                aria-pressed={on}
                disabled={!ready}
                onPointerDown={keepFocusOnPointerDown}
                onClick={() => handleToggleMod(m.id)}
              >
                {m.label}
              </button>
            );
          })}
          <button
            type="button"
            class={`kbd-chip ${showFn ? 'is-active' : ''}`}
            aria-pressed={showFn}
            disabled={!ready}
            onPointerDown={keepFocusOnPointerDown}
            onClick={() => setShowFn((v) => !v)}
          >
            Fn
          </button>
          {EXTRA_KEYS.map((k) => (
            <button
              key={k.key}
              type="button"
              class="kbd-chip"
              disabled={!ready}
              onPointerDown={keepFocusOnPointerDown}
              onClick={() => handleNamedKey(k.key)}
            >
              {k.label}
            </button>
          ))}
        </div>

        {showFn && (
          <div class="kbd-keys-row">
            {F_KEYS.map((fk) => (
              <button
                key={fk}
                type="button"
                class="kbd-chip"
                disabled={!ready}
                onPointerDown={keepFocusOnPointerDown}
                onClick={() => handleNamedKey(fk)}
              >
                {fk}
              </button>
            ))}
          </div>
        )}

        <div class={`text-field kbd-input-wrap ${kbdOpen ? '' : 'is-hidden'}`}>
          <Icon name="keyboard" size={20} />
          <input
            ref={inputRef}
            type="text"
            defaultValue={KBD_SENTINEL}
            placeholder={t('touchpadTypeHere')}
            aria-label={t('touchpadTypeHere')}
            tabIndex={kbdOpen ? 0 : -1}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellcheck={false}
            enterKeyHint="send"
            data-testid="touchpad-kbd-input"
            onFocus={() => setKbdOpen(true)}
            onBlur={() => setKbdOpen(false)}
            onCompositionStart={() => {
              kbdRef.current?.compositionStart();
            }}
            onCompositionEnd={(ev) => {
              kbdRef.current?.compositionEnd(ev.data);
              setActiveMods(kbdRef.current?.getMods() ?? []);
              resetField(ev.currentTarget);
            }}
            onBeforeInput={(ev) => {
              const handled = kbdRef.current?.beforeInput({
                inputType: ev.inputType,
                data: ev.data,
              });
              if (handled) {
                ev.preventDefault();
                setActiveMods(kbdRef.current?.getMods() ?? []);
                resetField(ev.currentTarget);
              }
            }}
            onInput={(ev) => {
              const res = kbdRef.current?.input({
                inputType: ev.inputType,
                data: ev.data,
                value: ev.currentTarget.value,
                isComposing: ev.isComposing,
              });
              setActiveMods(kbdRef.current?.getMods() ?? []);
              if (res && res.resetValue !== null) {
                resetField(ev.currentTarget);
              }
            }}
          />
        </div>
      </div>
    </main>
  );
}
