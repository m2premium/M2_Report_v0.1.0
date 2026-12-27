import { useCallback, useEffect, useState } from 'react';

export type AppLanguage = 'en' | 'ha';

const BASE_STORAGE_KEY = 'm2_report_language_pref_v1';
const LANGUAGE_CHANGE_EVENT = 'm2-language-changed';

function getStorageKey(userId?: string | number | null): string {
  if (userId !== null && userId !== undefined && String(userId).trim() !== '') {
    return `${BASE_STORAGE_KEY}:${String(userId).trim()}`;
  }
  return BASE_STORAGE_KEY;
}

function normalizeLanguage(value: string | null | undefined): AppLanguage {
  return value === 'ha' ? 'ha' : 'en';
}

export function getSavedAppLanguage(
  userId?: string | number | null,
): AppLanguage {
  try {
    if (typeof window === 'undefined') return 'en';
    const userScoped = window.localStorage.getItem(getStorageKey(userId));
    if (userScoped === 'en' || userScoped === 'ha') {
      return userScoped;
    }
    return normalizeLanguage(window.localStorage.getItem(BASE_STORAGE_KEY));
  } catch {
    return 'en';
  }
}

export function setSavedAppLanguage(
  lang: AppLanguage,
  userId?: string | number | null,
): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(BASE_STORAGE_KEY, lang);
      if (
        userId !== null &&
        userId !== undefined &&
        String(userId).trim() !== ''
      ) {
        window.localStorage.setItem(getStorageKey(userId), lang);
      }
      document.documentElement.lang = lang;
      window.dispatchEvent(
        new CustomEvent(LANGUAGE_CHANGE_EVENT, { detail: { lang, userId } }),
      );
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
}

export function useAppLanguage(
  userId?: string | number | null,
): [AppLanguage, (lang: AppLanguage) => void] {
  const [language, setLanguageState] = useState<AppLanguage>(() =>
    getSavedAppLanguage(userId),
  );

  useEffect(() => {
    const next = getSavedAppLanguage(userId);
    setLanguageState(next);
    if (typeof document !== 'undefined') {
      document.documentElement.lang = next;
    }
  }, [userId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ lang?: string; userId?: string | number | null }>).detail;
      if (detail?.lang === 'en' || detail?.lang === 'ha') {
        setLanguageState(detail.lang);
      } else {
        setLanguageState(getSavedAppLanguage(userId));
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === BASE_STORAGE_KEY ||
        event.key === getStorageKey(userId)
      ) {
        setLanguageState(getSavedAppLanguage(userId));
      }
    };

    window.addEventListener(LANGUAGE_CHANGE_EVENT, handleCustomEvent);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(LANGUAGE_CHANGE_EVENT, handleCustomEvent);
      window.removeEventListener('storage', handleStorage);
    };
  }, [userId]);

  const setLanguage = useCallback(
    (lang: AppLanguage) => {
      setLanguageState(lang);
      setSavedAppLanguage(lang, userId);
    },
    [userId],
  );

  return [language, setLanguage];
}
