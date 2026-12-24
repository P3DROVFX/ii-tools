import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { Icon } from './Icon';
import { morphShapePath, shapePath, type ShapeKind } from './shapes';

export type SurfaceTone = 'pane' | 'primary' | 'primary-container' | 'secondary-container' | 'tertiary-container' | 'error-container';
export type BadgeTint = 'primary' | 'secondary' | 'tertiary' | 'error';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Shape is state: morphs smoothly from `off` (circle) to `on` (scalloped polygon)
 * when `active` changes, keeping a constant footprint.
 */
export function StateShape({
  active,
  size = 44,
  on = 'cookie9',
  off = 'circle',
  color,
  fg,
  children,
  class: className,
}: {
  active: boolean;
  size?: number;
  on?: ShapeKind;
  off?: ShapeKind;
  color: string;
  fg?: string;
  children?: ComponentChildren;
  class?: string;
}) {
  const [progress, setProgress] = useState(active ? 1 : 0);
  const progressRef = useRef(progress);

  useEffect(() => {
    const target = active ? 1 : 0;
    if (prefersReducedMotion()) {
      progressRef.current = target;
      setProgress(target);
      return;
    }
    const start = progressRef.current;
    if (start === target) return;
    const duration = 260;
    const t0 = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const u = Math.min(1, (now - t0) / duration);
      // Expressive ease-out cubic
      const eased = 1 - Math.pow(1 - u, 3);
      const next = start + (target - start) * eased;
      progressRef.current = next;
      setProgress(next);
      if (u < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  const d = morphShapePath(off, on, progress);

  return (
    <span
      class={`state-shape ${className ?? ''}`}
      style={{ width: `${size}px`, height: `${size}px`, color: fg }}
    >
      <svg class="state-shape-bg" viewBox="0 0 100 100" aria-hidden="true" style={{ color }}>
        <path d={d} fill="currentColor" />
      </svg>
      <span class="state-shape-content">{children}</span>
    </span>
  );
}

/** Fixed Material shape filled with `color`, content centred. */
export function ShapeBox({
  shape = 'cookie9',
  size = 48,
  color,
  fg,
  children,
  class: className,
}: {
  shape?: ShapeKind;
  size?: number;
  color: string;
  fg?: string;
  children?: ComponentChildren;
  class?: string;
}) {
  return (
    <span
      class={`state-shape ${className ?? ''}`}
      style={{ width: `${size}px`, height: `${size}px`, color: fg }}
    >
      <svg class="state-shape-bg" viewBox="0 0 100 100" aria-hidden="true" style={{ color }}>
        <path d={shapePath(shape)} fill="currentColor" />
      </svg>
      <span class="state-shape-content">{children}</span>
    </span>
  );
}

/** Big clipped scalloped shape parked off a card's corner at low opacity. */
export function Ornament({
  shape = 'cookie12',
  size = 280,
  color = 'currentColor',
  top,
  right,
  bottom,
  left,
  opacity = 0.12,
}: {
  shape?: ShapeKind;
  size?: number;
  color?: string;
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
  opacity?: number;
}) {
  return (
    <svg
      class="card-ornament"
      viewBox="0 0 100 100"
      aria-hidden="true"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        color,
        opacity,
        top: top !== undefined ? `${top}px` : undefined,
        right: right !== undefined ? `${right}px` : undefined,
        bottom: bottom !== undefined ? `${bottom}px` : undefined,
        left: left !== undefined ? `${left}px` : undefined,
      }}
    >
      <path d={shapePath(shape)} fill="currentColor" />
    </svg>
  );
}

/** Expressive card: one surface, 32 px radius, one hue family, no border. */
export function Card({
  tone = 'pane',
  radius = 'card',
  onClick,
  disabled,
  class: className,
  'data-testid': testId,
  children,
}: {
  tone?: SurfaceTone;
  radius?: 'card' | 'row';
  onClick?: () => void;
  disabled?: boolean;
  class?: string;
  'data-testid'?: string;
  children?: ComponentChildren;
}) {
  const cls = `card card-${tone} radius-${radius} ${onClick ? 'card-clickable' : ''} ${disabled ? 'is-disabled' : ''} ${className ?? ''}`;
  if (onClick) {
    return (
      <button type="button" class={cls} onClick={onClick} disabled={disabled} data-testid={testId}>
        {children}
      </button>
    );
  }
  return (
    <section class={cls} data-testid={testId}>
      {children}
    </section>
  );
}

/** Grouped rows: 24 px outer corners, 6 px inner joins, 3 px seams. */
export function RowGroup({ children, class: className }: { children?: ComponentChildren; class?: string }) {
  return <div class={`row-group ${className ?? ''}`}>{children}</div>;
}

export function IconBadge({ icon, tint = 'secondary', size = 40 }: { icon: string; tint?: BadgeTint; size?: number }) {
  const map: Record<BadgeTint, { bg: string; fg: string; active: boolean }> = {
    primary: { bg: 'var(--m3-primary-container)', fg: 'var(--m3-on-primary-container)', active: true },
    secondary: { bg: 'var(--m3-surface-container-highest)', fg: 'var(--m3-on-surface)', active: false },
    tertiary: { bg: 'var(--m3-tertiary-container)', fg: 'var(--m3-on-tertiary-container)', active: false },
    error: { bg: 'var(--m3-error-container)', fg: 'var(--m3-on-error-container)', active: false },
  };
  const cfg = map[tint];
  return (
    <StateShape active={cfg.active} size={size} color={cfg.bg} fg={cfg.fg}>
      <Icon name={icon} size={Math.round(size * 0.55)} />
    </StateShape>
  );
}

export function ToolRow({
  title,
  summary,
  icon,
  tint = 'secondary',
  trailing,
  onClick,
  disabled,
  active,
}: {
  title: string;
  summary?: string;
  icon?: string;
  tint?: BadgeTint;
  trailing?: ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  const cls = `tool-row ${active ? 'tool-row-active' : ''} ${disabled ? 'is-disabled' : ''}`;
  const inner = (
    <>
      {icon && <IconBadge icon={icon} tint={active ? 'primary' : tint} />}
      <span class="tool-row-text">
        <span class="type-title tool-row-title">{title}</span>
        {summary && <span class="tool-row-summary">{summary}</span>}
      </span>
      {trailing && <span class="tool-row-trailing">{trailing}</span>}
    </>
  );

  if (onClick) {
    return (
      <button type="button" class={cls} onClick={onClick} disabled={disabled}>
        {inner}
      </button>
    );
  }
  return <div class={cls}>{inner}</div>;
}

export function SwitchRow({
  title,
  summary,
  icon,
  checked,
  onChange,
  disabled,
}: {
  title: string;
  summary?: string;
  icon?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const on = checked && !disabled;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      class={`switch-row ${on ? 'is-on' : ''} ${disabled ? 'is-disabled' : ''}`}
      onClick={() => onChange(!checked)}
    >
      {icon && (
        <StateShape
          active={on}
          size={40}
          color={on ? 'var(--m3-tertiary-container)' : 'var(--m3-surface-container-highest)'}
          fg={on ? 'var(--m3-on-tertiary-container)' : 'var(--m3-on-surface)'}
        >
          <Icon name={icon} size={22} />
        </StateShape>
      )}
      <span class="tool-row-text">
        <span class="type-title tool-row-title">{title}</span>
        {summary && <span class="tool-row-summary">{summary}</span>}
      </span>
      <span class={`m3-switch ${on ? 'is-on' : ''}`} aria-hidden="true">
        <span class="m3-switch-thumb" />
      </span>
    </button>
  );
}

/** Expressive thick slider with a standing thin handle, full pointer & keyboard accessibility. */
export function BigSlider({
  value,
  onDrag,
  onEnd,
  label,
  valueText,
  height = 56,
  icon,
  tone = 'default',
  disabled = false,
}: {
  value: number;
  onDrag: (v: number) => void;
  onEnd: (v: number) => void;
  label: string;
  valueText?: string;
  height?: number;
  icon?: string;
  tone?: 'default' | 'on-primary-container';
  disabled?: boolean;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const clamped = Math.max(0, Math.min(1, value));
  const pct = Math.round(clamped * 100);

  const readRatio = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return clamped;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return clamped;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (disabled) return;
    ev.preventDefault();
    draggingRef.current = true;
    try {
      (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic pointer events in tests may not have an active pointer id.
    }
    onDrag(readRatio(ev.clientX));
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!draggingRef.current || disabled) return;
    onDrag(readRatio(ev.clientX));
  };

  const onPointerUp = (ev: PointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    onEnd(readRatio(ev.clientX));
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (disabled) return;
    let next: number | null = null;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = Math.min(1, clamped + 0.05);
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = Math.max(0, clamped - 0.05);
    else if (ev.key === 'PageUp') next = Math.min(1, clamped + 0.1);
    else if (ev.key === 'PageDown') next = Math.max(0, clamped - 0.1);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = 1;
    if (next !== null) {
      ev.preventDefault();
      onDrag(next);
      onEnd(next);
    }
  };

  // Clamp handle centre by half its 4 px width so it stays inside the slider bounds.
  const sliderX = `clamp(2px, ${clamped * 100}%, calc(100% - 2px))`;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-valuetext={valueText ?? `${pct}%`}
      aria-disabled={disabled}
      class={`big-slider big-slider-${tone} ${disabled ? 'is-disabled' : ''}`}
      style={{ height: `${height + 12}px`, '--slider-x': sliderX }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    >
      <div class="big-slider-fill" style={{ height: `${height}px` }}>
        {icon && clamped > 0.18 && (
          <span class="big-slider-icon">
            <Icon name={icon} size={22} />
          </span>
        )}
      </div>
      <div class="big-slider-handle" data-testid="big-slider-handle" />
      <div class="big-slider-track" style={{ height: `${height}px` }} />
    </div>
  );
}

export function RoundAction({
  label,
  icon,
  active,
  onClick,
  shape = 'cookie9',
  note,
  disabled,
}: {
  label: string;
  icon: string;
  active: boolean;
  onClick: () => void;
  shape?: ShapeKind;
  note?: string;
  disabled?: boolean;
}) {
  const color = note
    ? 'var(--m3-error-container)'
    : active
      ? 'var(--m3-primary-container)'
      : 'var(--m3-surface-container)';
  const fg = note
    ? 'var(--m3-on-error-container)'
    : active
      ? 'var(--m3-on-primary-container)'
      : 'var(--m3-on-surface)';
  return (
    <button
      type="button"
      class={`round-action ${disabled ? 'is-disabled' : ''}`}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
    >
      <StateShape active={active} size={66} color={color} fg={fg} on={shape}>
        <Icon name={icon} size={26} />
      </StateShape>
      <span class="type-title round-action-label">{note ?? label}</span>
    </button>
  );
}

export function FilledPill({
  text,
  icon,
  onClick,
  disabled,
  tone = 'primary',
  type = 'button',
  class: className,
}: {
  text: string;
  icon?: string;
  onClick?: () => void;
  disabled?: boolean;
  tone?: 'primary' | 'error' | 'tertiary';
  type?: 'button' | 'submit';
  class?: string;
}) {
  return (
    <button
      type={type}
      class={`pill pill-filled pill-${tone} ${className ?? ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      {icon && <Icon name={icon} size={20} />}
      <span>{text}</span>
    </button>
  );
}

export function TonalPill({
  text,
  icon,
  trailingIcon,
  onClick,
  disabled,
  class: className,
}: {
  text: string;
  icon?: string;
  trailingIcon?: string;
  onClick?: () => void;
  disabled?: boolean;
  class?: string;
}) {
  return (
    <button type="button" class={`pill pill-tonal ${className ?? ''}`} onClick={onClick} disabled={disabled}>
      {icon && <Icon name={icon} size={18} />}
      <span>{text}</span>
      {trailingIcon && <Icon name={trailingIcon} size={18} />}
    </button>
  );
}

export function DashedPill({
  text,
  icon,
  onClick,
  disabled,
  class: className,
}: {
  text: string;
  icon?: string;
  onClick?: () => void;
  disabled?: boolean;
  class?: string;
}) {
  return (
    <button type="button" class={`pill pill-dashed ${className ?? ''}`} onClick={onClick} disabled={disabled}>
      {icon && <Icon name={icon} size={18} />}
      <span>{text}</span>
    </button>
  );
}

export function GroupHeader({ text }: { text: string }) {
  return <h2 class="type-wide group-header">{text}</h2>;
}

export function SectionHeader({
  title,
  action,
  onAction,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div class="section-header">
      <h2 class="type-wide section-header-title">{title}</h2>
      {action && onAction && <TonalPill text={action} trailingIcon="arrow_forward" onClick={onAction} />}
    </div>
  );
}

export function Caption({ text, class: className }: { text: string; class?: string }) {
  return <span class={`type-caption ${className ?? ''}`}>{text}</span>;
}

export function Hint({ text }: { text: string }) {
  return <p class="hint">{text}</p>;
}

/** Expressive progress bar with gentle wave when playing, flat when paused. */
export function WavyProgress({ fraction, playing }: { fraction: number; playing: boolean }) {
  const clamped = Math.max(0, Math.min(1, fraction));
  return (
    <div class="wavy-progress" aria-hidden="true">
      <div class="wavy-progress-track">
        <div
          class={`wavy-progress-fill ${playing ? 'is-playing' : ''}`}
          style={{ width: `${clamped * 100}%` }}
        />
      </div>
    </div>
  );
}

let sheetHistorySeq = 0;

function readHistoryState(): Record<string, unknown> {
  if (typeof window === 'undefined') return {};
  const st = window.history.state;
  return st && typeof st === 'object' ? (st as Record<string, unknown>) : {};
}

export function BottomSheet({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: ComponentChildren;
}) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const pushedIdRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [viewportMaxHeight, setViewportMaxHeight] = useState<number | null>(null);

  const requestClose = () => {
    const id = pushedIdRef.current;
    if (id !== null && typeof window !== 'undefined' && readHistoryState().iiSheet === id) {
      window.history.back();
      return;
    }
    onCloseRef.current();
  };

  // Push a history entry so iOS edge swipe and Android back dismiss the sheet first.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const id = ++sheetHistorySeq;
    pushedIdRef.current = id;
    const prev = readHistoryState();
    window.history.pushState({ ...prev, iiSheet: id }, '');

    const onPopState = () => {
      if (pushedIdRef.current === id && readHistoryState().iiSheet !== id) {
        pushedIdRef.current = null;
        onCloseRef.current();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      if (pushedIdRef.current === id) {
        pushedIdRef.current = null;
        if (readHistoryState().iiSheet === id) {
          window.history.back();
        }
      }
    };
  }, [open]);

  // Move focus into the sheet on open and restore it on close.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const raf = requestAnimationFrame(() => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      const preferred = sheet.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled])',
      );
      const fallback = sheet.querySelector<HTMLElement>(
        'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      );
      (preferred ?? fallback ?? sheet).focus();
    });

    return () => {
      cancelAnimationFrame(raf);
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  // Keep the sheet above the iOS software keyboard using visualViewport.
  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      setKeyboardOffset(0);
      setViewportMaxHeight(null);
      return;
    }
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const offset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      setKeyboardOffset(offset);
      setViewportMaxHeight(Math.max(240, Math.round(vv.height * 0.9)));
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      setKeyboardOffset(0);
      setViewportMaxHeight(null);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div
      class="sheet-backdrop"
      style={keyboardOffset > 0 ? { paddingBottom: `${keyboardOffset}px` } : undefined}
      onClick={(ev) => ev.target === ev.currentTarget && requestClose()}
    >
      <div
        ref={sheetRef}
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={viewportMaxHeight !== null ? { maxHeight: `${viewportMaxHeight}px` } : undefined}
      >
        <div class="sheet-handle" aria-hidden="true" />
        <div class="sheet-header">
          <h2 class="type-wide sheet-title">{title}</h2>
          <button type="button" class="icon-btn icon-btn-field" onClick={requestClose} aria-label={t('close')}>
            <Icon name="close" size={20} />
          </button>
        </div>
        <div class="sheet-body">{children}</div>
      </div>
    </div>
  );
}
