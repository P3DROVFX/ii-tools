/** The system the browser runs on: how the app is installed and what the device is called. */
export type Platform = 'iphone' | 'ipad' | 'android' | 'desktop';

export function detectPlatform(
  ua = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  touchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
): Platform {
  if (/iPhone|iPod/i.test(ua)) return 'iphone';
  // An iPad says it is a Mac; no Mac has a touch screen.
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'ipad';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}
