import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Language } from '@likapcs/shared';
import { en, type Dictionary } from './en';
import { sq } from './sq';
import { storage } from '../lib/storage';

/**
 * Flat dot-path → string maps, built once at module load (the dictionaries are static). Before,
 * every `t()` call split the key and walked the dictionary object — on a board ticking once a
 * second that is hundreds of walks per second per screen.
 */
function flattenDictionary(dict: Dictionary): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (node: unknown, prefix: string) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'string') out.set(path, value);
      else walk(value, path);
    }
  };
  walk(dict, '');
  return out;
}
const FLAT: Record<Language, Map<string, string>> = {
  en: flattenDictionary(en),
  sq: flattenDictionary(sq),
};

/** Dot-path keys of the dictionary, e.g. "stations.status.available". */
type PathKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : PathKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type TranslationKey = PathKeys<Dictionary>;

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? `{${name}}`));
}

interface I18nContextValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  /** Translates dynamic keys (e.g. status codes) with a fallback. */
  td: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  children,
  initialLanguage,
}: {
  children: ReactNode;
  initialLanguage?: Language;
}) {
  const [language, setLanguageState] = useState<Language>(
    () => (storage.get('language') as Language | null) ?? initialLanguage ?? 'en',
  );
  const setLanguage = useCallback((next: Language) => {
    storage.set('language', next);
    setLanguageState(next);
    document.documentElement.lang = next;
  }, []);
  const value = useMemo<I18nContextValue>(() => {
    const dict = FLAT[language];
    return {
      language,
      setLanguage,
      t: (key, params) => interpolate(dict.get(key) ?? FLAT.en.get(key) ?? key, params),
      td: (key, fallback) => dict.get(key) ?? FLAT.en.get(key) ?? fallback ?? key,
    };
  }, [language, setLanguage]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
