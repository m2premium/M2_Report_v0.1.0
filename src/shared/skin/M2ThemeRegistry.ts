import type { M2ThemeId, M2ThemeTokens } from '../types/m2Skin.ts';
import {
  DEFAULT_M2_THEME_ID,
  M2_THEME_TOKENS_MAP,
} from './M2ThemeTokens.ts';

export const M2_THEME_IDS: readonly M2ThemeId[] = [
  'midnight_neon',
  'royal_purple',
  'emerald_premium',
  'carbon_orange',
  'arctic_white',
  'black_gold',
  'm2_blue',
  'cosmic_violet',
  'aurora_sapphire',
  'crimson_plasma',
] as const;

export const AUTHORITATIVE_M2_THEMES: readonly M2ThemeTokens[] =
  M2_THEME_IDS.map((id) => M2_THEME_TOKENS_MAP[id]);

export interface M2ThemeRegistryValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export class M2ThemeRegistry {
  public static getDefaultThemeId(): M2ThemeId {
    return DEFAULT_M2_THEME_ID;
  }

  public static isValidThemeId(value: unknown): value is M2ThemeId {
    return (
      typeof value === 'string' &&
      (M2_THEME_IDS as readonly string[]).includes(value)
    );
  }

  public static listThemes(): readonly M2ThemeTokens[] {
    return AUTHORITATIVE_M2_THEMES;
  }

  public static getThemeById(themeId: M2ThemeId): M2ThemeTokens {
    return M2_THEME_TOKENS_MAP[themeId];
  }

  public static resolveThemeOrFallback(
    candidate: unknown,
    fallbackThemeId: unknown = DEFAULT_M2_THEME_ID,
  ): M2ThemeTokens {
    if (this.isValidThemeId(candidate)) {
      return this.getThemeById(candidate);
    }
    if (this.isValidThemeId(fallbackThemeId)) {
      return this.getThemeById(fallbackThemeId);
    }
    return this.getThemeById(DEFAULT_M2_THEME_ID);
  }

  public static validateThemeTokens(
    theme: M2ThemeTokens,
  ): M2ThemeRegistryValidationResult {
    const errors: string[] = [];
    if (!this.isValidThemeId(theme.id)) {
      errors.push(`Unknown theme id: ${String(theme.id)}`);
    }
    if (!theme.name || theme.name.trim().length < 2) {
      errors.push(`Theme ${theme.id} is missing a valid display name.`);
    }
    if (theme.mode !== 'dark' && theme.mode !== 'light') {
      errors.push(`Theme ${theme.id} has invalid mode: ${String(theme.mode)}`);
    }
    if (theme.palette.chartPalette.length < 6) {
      errors.push(`Theme ${theme.id} must define at least 6 chart colors.`);
    }
    const requiredCssKeys = [
      '--m2-bg-app',
      '--m2-bg-surface',
      '--m2-text-primary',
      '--m2-btn-text',
      '--m2-grad-primary',
      '--m2-grad-surface',
      '--m2-border-strong',
      '--m2-accent',
      '--m2-chart-1',
    ];
    for (const key of requiredCssKeys) {
      if (!theme.cssVars[key] || theme.cssVars[key].trim().length === 0) {
        errors.push(`Theme ${theme.id} is missing CSS token ${key}.`);
      }
    }
    return {
      valid: errors.length === 0,
      errors,
    };
  }

  public static validateRegistry(): M2ThemeRegistryValidationResult {
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const theme of AUTHORITATIVE_M2_THEMES) {
      if (seen.has(theme.id)) {
        errors.push(`Duplicate theme id: ${theme.id}`);
      }
      seen.add(theme.id);
      const check = this.validateThemeTokens(theme);
      errors.push(...check.errors);
    }
    if (AUTHORITATIVE_M2_THEMES.length !== M2_THEME_IDS.length) {
      errors.push(
        `Expected exactly ${M2_THEME_IDS.length} built-in themes, found ${AUTHORITATIVE_M2_THEMES.length}.`,
      );
    }
    return {
      valid: errors.length === 0,
      errors,
    };
  }
}
