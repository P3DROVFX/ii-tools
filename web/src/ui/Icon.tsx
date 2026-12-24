import { useEffect } from 'preact/hooks';
import { linkHub } from '../link/hub';
import { dynamicIconsSig } from '../link/topics';
import { SYMBOLS } from './symbols.gen';

export interface IconProps {
  name: string;
  size?: number;
  label?: string;
  class?: string;
}

/**
 * Renders a Material Symbol Rounded glyph:
 * - bundled paths from scripts/assets.mjs use viewBox "0 -960 960 960";
 * - runtime paths fetched from the PC helper (`icons` message) use viewBox "0 0 960 960".
 */
export function Icon({ name, size = 24, label, class: className }: IconProps) {
  const bundled = SYMBOLS[name];
  const dynamic = bundled ? undefined : dynamicIconsSig.value[name];

  useEffect(() => {
    if (!bundled && !dynamic && name) {
      linkHub.wantIcon(name);
    }
  }, [name, bundled, dynamic]);

  const path = bundled ?? dynamic ?? SYMBOLS.bolt;
  const viewBox = bundled || (!dynamic && SYMBOLS.bolt) ? '0 -960 960 960' : '0 0 960 960';

  if (!path) {
    // Fallback empty box when `npm run assets` has not been run yet and PC has not replied.
    return (
      <span
        class={`icon-placeholder ${className ?? ''}`}
        style={{ width: `${size}px`, height: `${size}px` }}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    );
  }

  return (
    <svg
      class={`icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox={viewBox}
      fill="currentColor"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path d={path} />
    </svg>
  );
}
