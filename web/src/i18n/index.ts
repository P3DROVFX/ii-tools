import { computed, signal } from '@preact/signals';
import { en, type I18nKey } from './en';
import { pt } from './pt';

export type { I18nKey };

export type LangPref = 'auto' | 'en' | 'pt';
export type LangCode = 'en' | 'pt';

const STORAGE_KEY = 'ii.lang';

function readStoredPref(): LangPref {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'en' || raw === 'pt' || raw === 'auto') return raw;
  } catch {
    // Ignore storage unavailability.
  }
  return 'auto';
}

function detectBrowserLang(): LangCode {
  if (typeof navigator === 'undefined') return 'en';
  const list = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const item of list) {
    if (item && item.toLowerCase().startsWith('pt')) return 'pt';
    if (item && item.toLowerCase().startsWith('en')) return 'en';
  }
  return 'en';
}

export const langPrefSig = signal<LangPref>(readStoredPref());

export const activeLangSig = computed<LangCode>(() => {
  const pref = langPrefSig.value;
  return pref === 'auto' ? detectBrowserLang() : pref;
});

export function setLangPref(pref: LangPref): void {
  langPrefSig.value = pref;
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage write errors.
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = activeLangSig.value === 'pt' ? 'pt-BR' : 'en';
  }
}

export function t(key: I18nKey, vars?: Record<string, string | number>): string {
  const dict = activeLangSig.value === 'pt' ? pt : en;
  let text = dict[key];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}
