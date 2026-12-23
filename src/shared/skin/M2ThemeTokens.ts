import type {
  M2RoleHeaderTokenSpec,
  M2ThemeId,
  M2ThemeMode,
  M2ThemePalette,
  M2ThemeTokens,
} from '../types/m2Skin.ts';
import type { PlatformRole } from '../types/tenant.ts';

export const DEFAULT_M2_THEME_ID: M2ThemeId = 'arctic_white';

/**
 * PROTECTED PERMANENT ROLE HEADER COLOR LAYER (M2R-SKIN-ROLE-COLORS-022)
 * These role-specific header tokens are strictly independent of the Global Skin
 * palette layer and must never be overridden by theme switching.
 */
export const PERMANENT_ROLE_HEADER_COLORS: Readonly<
  Record<PlatformRole, M2RoleHeaderTokenSpec>
> = {
  super_admin: {
    role: 'super_admin',
    roleCode: 'SUPER_ADMIN',
    label: 'SUPER ADMIN',
    colorName: 'Permanent Yellow',
    bg: '#FACC15',
    text: '#111827',
    icon: '#111827',
    border: '#CA8A04',
    badgeBg: 'rgba(17, 24, 39, 0.12)',
    badgeBorder: 'rgba(17, 24, 39, 0.30)',
  },
  org_admin: {
    role: 'org_admin',
    roleCode: 'TEAM_ADMIN',
    label: 'TEAM ADMIN',
    colorName: 'Permanent Dark Blue',
    bg: '#0B2E59',
    text: '#FFFFFF',
    icon: '#FFFFFF',
    border: '#071F3D',
    badgeBg: 'rgba(255, 255, 255, 0.16)',
    badgeBorder: 'rgba(255, 255, 255, 0.35)',
  },
  org_user: {
    role: 'org_user',
    roleCode: 'ORGANIZATION_USER',
    label: 'ORGANIZATION USER',
    colorName: 'Permanent Dark Green',
    bg: '#14532D',
    text: '#FFFFFF',
    icon: '#FFFFFF',
    border: '#0D3B20',
    badgeBg: 'rgba(255, 255, 255, 0.16)',
    badgeBorder: 'rgba(255, 255, 255, 0.35)',
  },
};

export const ROLE_HEADER_CSS_VAR_NAMES = [
  '--m2-role-header-bg',
  '--m2-role-header-text',
  '--m2-role-header-icon',
  '--m2-role-header-border',
  '--m2-role-header-badge-bg',
  '--m2-role-header-badge-border',
] as const;

export function resolvePermanentRoleHeader(
  role: PlatformRole | string | null | undefined,
): M2RoleHeaderTokenSpec {
  if (role === 'super_admin') {
    return PERMANENT_ROLE_HEADER_COLORS.super_admin;
  }
  if (role === 'org_admin') {
    return PERMANENT_ROLE_HEADER_COLORS.org_admin;
  }
  return PERMANENT_ROLE_HEADER_COLORS.org_user;
}

export function buildRoleHeaderCssVars(
  role: PlatformRole,
): Readonly<Record<string, string>> {
  const spec = resolvePermanentRoleHeader(role);
  return {
    '--m2-role-header-bg': spec.bg,
    '--m2-role-header-text': spec.text,
    '--m2-role-header-icon': spec.icon,
    '--m2-role-header-border': spec.border,
    '--m2-role-header-badge-bg': spec.badgeBg,
    '--m2-role-header-badge-border': spec.badgeBorder,
  };
}

export function parseHexRgb(hex: string): readonly [number, number, number] | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return null;
  }
  const expanded =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((ch) => `${ch}${ch}`)
          .join('')
      : cleaned;
  return [
    parseInt(expanded.slice(0, 2), 16),
    parseInt(expanded.slice(2, 4), 16),
    parseInt(expanded.slice(4, 6), 16),
  ];
}

export function getRelativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = getRelativeLuminance(fgHex);
  const l2 = getRelativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function extractGradientHexStops(gradientOrColor: string): string[] {
  const matches = gradientOrColor.match(/#[0-9a-fA-F]{3,6}\b/g);
  return matches ? [...matches] : [];
}

export function getMinimumContrastAcrossBackground(
  textHex: string,
  bgOrGradient: string,
): number {
  const stops = extractGradientHexStops(bgOrGradient);
  if (stops.length === 0) {
    return getContrastRatio(textHex, bgOrGradient);
  }
  return Math.min(...stops.map((stop) => getContrastRatio(textHex, stop)));
}

export function resolveAccessibleTextColor(
  bgOrGradient: string,
  preferredDark = '#071B36',
  preferredLight = '#FFFFFF',
  minRatio = 4.5,
): string {
  const darkScore = getMinimumContrastAcrossBackground(
    preferredDark,
    bgOrGradient,
  );
  const lightScore = getMinimumContrastAcrossBackground(
    preferredLight,
    bgOrGradient,
  );
  if (darkScore >= minRatio && darkScore >= lightScore) {
    return preferredDark;
  }
  if (lightScore >= minRatio) {
    return preferredLight;
  }
  return darkScore >= lightScore ? '#030712' : '#FFFFFF';
}

export function buildCssVarsFromPalette(
  palette: M2ThemePalette,
  mode: M2ThemeMode,
): Readonly<Record<string, string>> {
  const isDark = mode === 'dark';
  const resolvedButtonText = resolveAccessibleTextColor(
    palette.gradPrimary,
    palette.textOnButton,
    '#FFFFFF',
  );
  const buttonTextIsLight = getRelativeLuminance(resolvedButtonText) > 0.5;
  const resolvedHeaderText = resolveAccessibleTextColor(
    palette.gradSurface,
    palette.headerText,
    '#FFFFFF',
  );

  return {
    '--m2-mode': mode,
    '--m2-bg-app': palette.bgApp,
    '--m2-bg-surface': palette.bgSurface,
    '--m2-bg-elevated': palette.bgElevated,
    '--m2-bg-subtle': palette.bgSubtle,
    '--m2-bg-input': palette.bgInput,
    '--m2-bg-hover': palette.bgHover,
    '--m2-bg-modal': palette.bgModal,
    '--m2-bg-tooltip': palette.bgTooltip,
    '--m2-text-primary': palette.textPrimary,
    '--m2-text-secondary': palette.textSecondary,
    '--m2-text-muted': palette.textMuted,
    '--m2-btn-text': resolvedButtonText,
    '--m2-btn-text-shadow': buttonTextIsLight
      ? '0 1px 2px rgba(2, 6, 23, 0.45)'
      : '0 1px 0 rgba(255, 255, 255, 0.35)',
    '--m2-navy-text': resolvedHeaderText,
    '--m2-navy-muted': palette.headerMuted,
    '--m2-text-accent': palette.textAccent,
    '--m2-border-subtle': palette.borderSubtle,
    '--m2-border-strong': palette.borderStrong,
    '--m2-border-input': palette.borderInput,
    '--m2-border-focus': palette.borderFocus,
    '--m2-blue-border': palette.borderStrong,
    '--m2-blue-border-strong': palette.accentActive,
    '--m2-blue-border-card': palette.borderSubtle,
    '--m2-accent': palette.accent,
    '--m2-accent-hover': palette.accentHover,
    '--m2-accent-active': palette.accentActive,
    '--m2-accent-soft': palette.accentSoft,
    '--m2-accent-glow': palette.accentGlow,
    '--m2-grad-primary': palette.gradPrimary,
    '--m2-grad-hover': palette.gradHover,
    '--m2-grad-active': palette.gradActive,
    '--m2-grad-selected': palette.gradSelected,
    '--m2-grad-surface': palette.gradSurface,
    '--m2-grad-section': palette.gradSection,
    '--m2-header-badge-bg': palette.headerBadgeBg,
    '--m2-header-badge-border': palette.headerBadgeBorder,
    '--m2-header-badge-text': palette.headerBadgeText,
    '--m2-surface-info-bg': isDark ? palette.accentSoft : '#EFF6FF',
    '--m2-surface-info-border': isDark ? palette.borderStrong : '#BFDBFE',
    '--m2-surface-success-bg': isDark ? 'rgba(16, 185, 129, 0.16)' : '#ECFDF5',
    '--m2-surface-success-border': isDark ? 'rgba(52, 211, 153, 0.45)' : '#A7F3D0',
    '--m2-surface-warning-bg': isDark ? 'rgba(245, 158, 11, 0.16)' : '#FFFBEB',
    '--m2-surface-warning-border': isDark ? 'rgba(251, 191, 36, 0.45)' : '#FDE68A',
    '--m2-surface-danger-bg': isDark ? 'rgba(244, 63, 94, 0.16)' : '#FEF2F2',
    '--m2-surface-danger-border': isDark ? 'rgba(251, 113, 133, 0.48)' : '#FECACA',
    '--m2-shadow-card': palette.shadowCard,
    '--m2-shadow-btn': palette.shadowButton,
    '--m2-shadow-btn-hover': palette.shadowButtonHover,
    '--m2-shadow-header': palette.shadowHeader,
    '--m2-shadow-sidebar': palette.shadowSidebar,
    '--m2-shadow-modal': palette.shadowModal,
    '--m2-focus-ring': palette.focusRing,
    '--m2-chart-1': palette.chartPalette[0],
    '--m2-chart-2': palette.chartPalette[1],
    '--m2-chart-3': palette.chartPalette[2],
    '--m2-chart-4': palette.chartPalette[3],
    '--m2-chart-5': palette.chartPalette[4],
    '--m2-chart-6': palette.chartPalette[5],
    '--m2-chart-grid': palette.chartGrid,
    '--m2-chart-axis': palette.chartAxis,
    '--m2-chart-text': palette.chartText,
    '--m2-status-success': palette.statusSuccess,
    '--m2-status-warning': palette.statusWarning,
    '--m2-status-danger': palette.statusDanger,
    '--m2-status-info': palette.statusInfo,
    '--role-accent': palette.accent,
    '--role-accent-hover': palette.accentHover,
    '--role-soft-bg': palette.accentSoft,
    '--role-soft-text': palette.textAccent,
    '--role-ring': palette.borderFocus,
  };
}

function createThemeTokens(
  spec: Omit<M2ThemeTokens, 'cssVars'>,
): M2ThemeTokens {
  return {
    ...spec,
    cssVars: buildCssVarsFromPalette(spec.palette, spec.mode),
  };
}

export const M2_THEME_TOKENS_MAP: Readonly<Record<M2ThemeId, M2ThemeTokens>> = {
  midnight_neon: createThemeTokens({
    id: 'midnight_neon',
    name: 'Midnight Neon',
    subtitle: 'Navy · Electric Blue · Cyan',
    tagline:
      'High-contrast deep navy workspace illuminated with electric blue gradients and crisp cyan edges.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#0F1D3D', '#2563EB', '#22D3EE'],
    palette: {
      bgApp: '#0F1D3D',
      bgSurface: '#15274F',
      bgElevated: '#1B3161',
      bgSubtle: '#182C57',
      bgInput: '#112145',
      bgHover: '#223D75',
      bgModal: '#172B56',
      bgTooltip: '#1D3568',
      textPrimary: '#F8FAFF',
      textSecondary: '#E2E8F0',
      textMuted: '#A5B8D0',
      textOnButton: '#FFFFFF',
      textAccent: '#22D3EE',
      borderSubtle: '#294A8A',
      borderStrong: '#22D3EE',
      borderInput: '#335AA3',
      borderFocus: '#22D3EE',
      accent: '#06B6D4',
      accentHover: '#0EA5E9',
      accentActive: '#2563EB',
      accentSoft: 'rgba(6, 182, 212, 0.18)',
      accentGlow: 'rgba(34, 211, 238, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #1E3A8A 0%, #1E40AF 50%, #075985 100%)',
      gradHover:
        'linear-gradient(90deg, #1D4ED8 0%, #1E40AF 50%, #0369A1 100%)',
      gradActive:
        'linear-gradient(90deg, #172554 0%, #1E3A8A 52%, #0C4A6E 100%)',
      gradSelected:
        'linear-gradient(90deg, #1E40AF 0%, #0369A1 55%, #075985 100%)',
      gradSurface:
        'linear-gradient(90deg, #102046 0%, #162B5C 52%, #1D3B7A 100%)',
      gradSection:
        'linear-gradient(90deg, #142652 0%, #1B346E 55%, #23448C 100%)',
      headerText: '#F0F9FF',
      headerMuted: '#7DD3FC',
      headerBadgeBg: '#06B6D4',
      headerBadgeBorder: '#22D3EE',
      headerBadgeText: '#041224',
      shadowCard:
        '0 10px 26px -8px rgba(6, 14, 38, 0.55), 0 0 0 1px rgba(34, 211, 238, 0.16)',
      shadowButton:
        '0 6px 16px -4px rgba(6, 182, 212, 0.42), 0 1px 3px rgba(6, 14, 38, 0.45)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(34, 211, 238, 0.52), 0 2px 6px rgba(6, 14, 38, 0.5)',
      shadowHeader: '0 10px 26px -6px rgba(6, 14, 38, 0.62)',
      shadowSidebar: '6px 0 26px -6px rgba(6, 14, 38, 0.65)',
      shadowModal: '0 22px 48px -12px rgba(4, 10, 28, 0.78)',
      focusRing: 'rgba(34, 211, 238, 0.34)',
      chartPalette: [
        '#22D3EE',
        '#3B82F6',
        '#38BDF8',
        '#818CF8',
        '#2DD4BF',
        '#F472B6',
      ],
      chartGrid: '#294A8A',
      chartAxis: '#466DB8',
      chartText: '#E2E8F0',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#38BDF8',
    },
  }),

  royal_purple: createThemeTokens({
    id: 'royal_purple',
    name: 'Royal Purple',
    subtitle: 'Deep Plum · Purple · Violet',
    tagline:
      'Regal indigo-plum backdrop paired with rich royal purple gradients and luminous violet accents.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#130D24', '#7C3AED', '#C084FC'],
    palette: {
      bgApp: '#130D24',
      bgSurface: '#1B1333',
      bgElevated: '#241A42',
      bgSubtle: '#1F163A',
      bgInput: '#150F29',
      bgHover: '#2D2152',
      bgModal: '#1E1538',
      bgTooltip: '#271C47',
      textPrimary: '#FAF8FF',
      textSecondary: '#E9E2FF',
      textMuted: '#C4B5FD',
      textOnButton: '#FFFFFF',
      textAccent: '#C084FC',
      borderSubtle: '#3C2869',
      borderStrong: '#A855F7',
      borderInput: '#50358C',
      borderFocus: '#C084FC',
      accent: '#8B5CF6',
      accentHover: '#7C3AED',
      accentActive: '#6D28D9',
      accentSoft: 'rgba(139, 92, 246, 0.20)',
      accentGlow: 'rgba(168, 85, 247, 0.30)',
      gradPrimary:
        'linear-gradient(90deg, #4C1D95 0%, #5B21B6 50%, #6D28D9 100%)',
      gradHover:
        'linear-gradient(90deg, #5B21B6 0%, #6D28D9 50%, #7E22CE 100%)',
      gradActive:
        'linear-gradient(90deg, #3B0764 0%, #4C1D95 52%, #5B21B6 100%)',
      gradSelected:
        'linear-gradient(90deg, #4C1D95 0%, #6D28D9 52%, #7E22CE 100%)',
      gradSurface:
        'linear-gradient(90deg, #160F29 0%, #221740 55%, #302059 100%)',
      gradSection:
        'linear-gradient(90deg, #1B1333 0%, #291B4C 55%, #382566 100%)',
      headerText: '#FAF5FF',
      headerMuted: '#DDD6FE',
      headerBadgeBg: '#9333EA',
      headerBadgeBorder: '#C084FC',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 10px 28px -8px rgba(8, 4, 20, 0.60), 0 0 0 1px rgba(168, 85, 247, 0.18)',
      shadowButton:
        '0 6px 16px -4px rgba(139, 92, 246, 0.42), 0 1px 3px rgba(8, 4, 20, 0.45)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(168, 85, 247, 0.52), 0 2px 6px rgba(8, 4, 20, 0.50)',
      shadowHeader: '0 10px 26px -6px rgba(8, 4, 20, 0.65)',
      shadowSidebar: '6px 0 26px -6px rgba(8, 4, 20, 0.68)',
      shadowModal: '0 22px 48px -12px rgba(6, 3, 16, 0.80)',
      focusRing: 'rgba(192, 132, 252, 0.35)',
      chartPalette: [
        '#A855F7',
        '#C084FC',
        '#818CF8',
        '#E879F9',
        '#38BDF8',
        '#34D399',
      ],
      chartGrid: '#3C2869',
      chartAxis: '#6142A6',
      chartText: '#E9E2FF',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#C084FC',
    },
  }),

  emerald_premium: createThemeTokens({
    id: 'emerald_premium',
    name: 'Emerald Premium',
    subtitle: 'Slate Forest · Emerald Green',
    tagline:
      'Refined forest-slate surfaces balanced with rich emerald green controls and mint highlights.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#10201A', '#059669', '#34D399'],
    palette: {
      bgApp: '#10201A',
      bgSurface: '#162B23',
      bgElevated: '#1D372D',
      bgSubtle: '#1A3128',
      bgInput: '#12231C',
      bgHover: '#244538',
      bgModal: '#193027',
      bgTooltip: '#203D32',
      textPrimary: '#F0FDF7',
      textSecondary: '#D1FAE5',
      textMuted: '#86EFAC',
      textOnButton: '#FFFFFF',
      textAccent: '#34D399',
      borderSubtle: '#2A5241',
      borderStrong: '#10B981',
      borderInput: '#356651',
      borderFocus: '#34D399',
      accent: '#10B981',
      accentHover: '#059669',
      accentActive: '#047857',
      accentSoft: 'rgba(16, 185, 129, 0.18)',
      accentGlow: 'rgba(52, 211, 153, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #064E3B 0%, #065F46 52%, #115E59 100%)',
      gradHover:
        'linear-gradient(90deg, #065F46 0%, #047857 52%, #0F766E 100%)',
      gradActive:
        'linear-gradient(90deg, #022C22 0%, #064E3B 52%, #065F46 100%)',
      gradSelected:
        'linear-gradient(90deg, #064E3B 0%, #065F46 52%, #0F766E 100%)',
      gradSurface:
        'linear-gradient(90deg, #11221B 0%, #183227 55%, #214536 100%)',
      gradSection:
        'linear-gradient(90deg, #152B22 0%, #1E3B2F 55%, #274D3E 100%)',
      headerText: '#ECFDF5',
      headerMuted: '#86EFAC',
      headerBadgeBg: '#10B981',
      headerBadgeBorder: '#34D399',
      headerBadgeText: '#052E16',
      shadowCard:
        '0 10px 26px -8px rgba(4, 16, 11, 0.56), 0 0 0 1px rgba(16, 185, 129, 0.18)',
      shadowButton:
        '0 6px 16px -4px rgba(16, 185, 129, 0.36), 0 1px 3px rgba(4, 16, 11, 0.45)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(52, 211, 153, 0.45), 0 2px 6px rgba(4, 16, 11, 0.50)',
      shadowHeader: '0 10px 26px -6px rgba(4, 16, 11, 0.62)',
      shadowSidebar: '6px 0 26px -6px rgba(4, 16, 11, 0.65)',
      shadowModal: '0 22px 48px -12px rgba(3, 12, 8, 0.78)',
      focusRing: 'rgba(52, 211, 153, 0.34)',
      chartPalette: [
        '#10B981',
        '#34D399',
        '#2DD4BF',
        '#A3E635',
        '#38BDF8',
        '#FBBF24',
      ],
      chartGrid: '#2A5241',
      chartAxis: '#3D735C',
      chartText: '#D1FAE5',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#2DD4BF',
    },
  }),

  carbon_orange: createThemeTokens({
    id: 'carbon_orange',
    name: 'Carbon Orange',
    subtitle: 'Graphite · Orange · Amber',
    tagline:
      'Industrial graphite finish energized by high-visibility amber and burnt-orange accents.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#191B21', '#F97316', '#FBBF24'],
    palette: {
      bgApp: '#191B21',
      bgSurface: '#22252D',
      bgElevated: '#2B2F39',
      bgSubtle: '#262A33',
      bgInput: '#1C1E25',
      bgHover: '#343945',
      bgModal: '#242730',
      bgTooltip: '#2F333E',
      textPrimary: '#FFF9F2',
      textSecondary: '#EDF0F5',
      textMuted: '#B8C0CC',
      textOnButton: '#0B0602',
      textAccent: '#FB923C',
      borderSubtle: '#3F4552',
      borderStrong: '#F97316',
      borderInput: '#525969',
      borderFocus: '#FB923C',
      accent: '#F97316',
      accentHover: '#FB923C',
      accentActive: '#EA580C',
      accentSoft: 'rgba(249, 115, 22, 0.20)',
      accentGlow: 'rgba(251, 146, 60, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #FB923C 0%, #F59E0B 52%, #FCD34D 100%)',
      gradHover:
        'linear-gradient(90deg, #F59E0B 0%, #FBBF24 52%, #FDE047 100%)',
      gradActive:
        'linear-gradient(90deg, #FB923C 0%, #FBBF24 52%, #F59E0B 100%)',
      gradSelected:
        'linear-gradient(90deg, #FBBF24 0%, #FCD34D 55%, #FEF08A 100%)',
      gradSurface:
        'linear-gradient(90deg, #1D2027 0%, #272B34 55%, #382E26 100%)',
      gradSection:
        'linear-gradient(90deg, #22252E 0%, #2D313B 55%, #403429 100%)',
      headerText: '#FFF7ED',
      headerMuted: '#FDBA74',
      headerBadgeBg: '#F97316',
      headerBadgeBorder: '#FBBF24',
      headerBadgeText: '#0B0602',
      shadowCard:
        '0 10px 26px -8px rgba(8, 10, 14, 0.58), 0 0 0 1px rgba(249, 115, 22, 0.18)',
      shadowButton:
        '0 6px 16px -4px rgba(249, 115, 22, 0.36), 0 1px 3px rgba(8, 10, 14, 0.42)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(251, 146, 60, 0.46), 0 2px 6px rgba(8, 10, 14, 0.48)',
      shadowHeader: '0 10px 26px -6px rgba(8, 10, 14, 0.64)',
      shadowSidebar: '6px 0 26px -6px rgba(8, 10, 14, 0.66)',
      shadowModal: '0 22px 48px -12px rgba(6, 7, 10, 0.80)',
      focusRing: 'rgba(251, 146, 60, 0.36)',
      chartPalette: [
        '#F97316',
        '#FBBF24',
        '#FB7185',
        '#38BDF8',
        '#34D399',
        '#A78BFA',
      ],
      chartGrid: '#3F4552',
      chartAxis: '#61697A',
      chartText: '#EDF0F5',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#FB923C',
    },
  }),

  arctic_white: createThemeTokens({
    id: 'arctic_white',
    name: 'Arctic White',
    subtitle: 'White · Balanced Royal Blue',
    tagline:
      'Clean white workspace with gentle sky-blue-to-white gradients and crisp blue accents.',
    mode: 'light',
    isDefault: true,
    previewSwatches: ['#F6F9FE', '#60A5FA', '#FFFFFF'],
    palette: {
      bgApp: '#F6F9FE',
      bgSurface: '#FFFFFF',
      bgElevated: '#F8FBFF',
      bgSubtle: '#EFF6FF',
      bgInput: '#FFFFFF',
      bgHover: '#EFF6FF',
      bgModal: '#FFFFFF',
      bgTooltip: '#F8FBFF',
      textPrimary: '#0F172A',
      textSecondary: '#334155',
      textMuted: '#475569',
      textOnButton: '#030E1E',
      textAccent: '#1D4ED8',
      borderSubtle: '#BFDBFE',
      borderStrong: '#60A5FA',
      borderInput: '#93C5FD',
      borderFocus: '#2563EB',
      accent: '#2563EB',
      accentHover: '#1D4ED8',
      accentActive: '#1E40AF',
      accentSoft: '#EFF6FF',
      accentGlow: 'rgba(37, 99, 235, 0.18)',
      gradPrimary:
        'linear-gradient(90deg, #A3CDFE 0%, #C7E0FE 34%, #E8F2FE 70%, #FFFFFF 100%)',
      gradHover:
        'linear-gradient(90deg, #8ABDFD 0%, #B3D4FE 36%, #DCEBFE 72%, #F8FBFF 100%)',
      gradActive:
        'linear-gradient(90deg, #7CB3FC 0%, #A3CDFE 38%, #CFE3FE 74%, #EFF6FF 100%)',
      gradSelected:
        'linear-gradient(90deg, #8ABDFD 0%, #B3D4FE 36%, #DBEAFE 72%, #F8FBFF 100%)',
      gradSurface:
        'linear-gradient(90deg, #8EC0FA 0%, #B9D8FD 26%, #DFEEFE 56%, #F5F9FF 82%, #FFFFFF 100%)',
      gradSection:
        'linear-gradient(90deg, #A3CDFE 0%, #CBE2FE 32%, #E8F2FE 68%, #FFFFFF 100%)',
      headerText: '#030E1E',
      headerMuted: '#133259',
      headerBadgeBg: '#2563EB',
      headerBadgeBorder: '#1D4ED8',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 5px 15px -4px rgba(37, 99, 235, 0.13), 0 1px 3px rgba(15, 23, 42, 0.05)',
      shadowButton:
        '0 4px 10px -2px rgba(37, 99, 235, 0.20), 0 1px 2px rgba(15, 23, 42, 0.07)',
      shadowButtonHover:
        '0 6px 16px -3px rgba(37, 99, 235, 0.28), 0 2px 4px rgba(15, 23, 42, 0.09)',
      shadowHeader:
        '0 6px 18px -5px rgba(37, 99, 235, 0.16), 0 2px 5px -1px rgba(37, 99, 235, 0.08)',
      shadowSidebar: '4px 0 18px -5px rgba(37, 99, 235, 0.15)',
      shadowModal: '0 18px 40px -10px rgba(15, 23, 42, 0.20)',
      focusRing: 'rgba(37, 99, 235, 0.24)',
      chartPalette: [
        '#1D4ED8',
        '#0284C7',
        '#0F766E',
        '#7C3AED',
        '#D97706',
        '#DC2626',
      ],
      chartGrid: '#E2E8F0',
      chartAxis: '#CBD5E1',
      chartText: '#475569',
      statusSuccess: '#047857',
      statusWarning: '#B45309',
      statusDanger: '#B91C1C',
      statusInfo: '#1D4ED8',
    },
  }),

  black_gold: createThemeTokens({
    id: 'black_gold',
    name: 'Black & Gold',
    subtitle: 'Warm Charcoal · Metallic Gold',
    tagline:
      'Executive warm obsidian palette crafted with brushed metallic gold controls and champagne highlights.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#15130E', '#D4AF37', '#FDE68A'],
    palette: {
      bgApp: '#15130E',
      bgSurface: '#1E1B13',
      bgElevated: '#272318',
      bgSubtle: '#221F15',
      bgInput: '#17150F',
      bgHover: '#312C1E',
      bgModal: '#211D14',
      bgTooltip: '#2B261A',
      textPrimary: '#FCF9EE',
      textSecondary: '#EFE9D6',
      textMuted: '#C7BA99',
      textOnButton: '#090701',
      textAccent: '#FACC15',
      borderSubtle: '#4A3F22',
      borderStrong: '#D4AF37',
      borderInput: '#63542D',
      borderFocus: '#FACC15',
      accent: '#D4AF37',
      accentHover: '#EAB308',
      accentActive: '#B48811',
      accentSoft: 'rgba(212, 175, 55, 0.18)',
      accentGlow: 'rgba(234, 179, 8, 0.30)',
      gradPrimary:
        'linear-gradient(90deg, #D4AF37 0%, #E5C148 52%, #F9DC6D 100%)',
      gradHover:
        'linear-gradient(90deg, #E5C148 0%, #F5D061 52%, #FEF08A 100%)',
      gradActive:
        'linear-gradient(90deg, #C59B27 0%, #D4AF37 52%, #E5C158 100%)',
      gradSelected:
        'linear-gradient(90deg, #D4AF37 0%, #F1D06B 54%, #FEF08A 100%)',
      gradSurface:
        'linear-gradient(90deg, #18150F 0%, #242016 55%, #332B1B 100%)',
      gradSection:
        'linear-gradient(90deg, #1E1A12 0%, #2B2519 55%, #3C3220 100%)',
      headerText: '#FEF9E7',
      headerMuted: '#EAD07A',
      headerBadgeBg: '#D4AF37',
      headerBadgeBorder: '#FDE68A',
      headerBadgeText: '#090701',
      shadowCard:
        '0 10px 28px -8px rgba(8, 7, 4, 0.60), 0 0 0 1px rgba(212, 175, 55, 0.20)',
      shadowButton:
        '0 6px 16px -4px rgba(212, 175, 55, 0.36), 0 1px 3px rgba(8, 7, 4, 0.45)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(234, 179, 8, 0.45), 0 2px 6px rgba(8, 7, 4, 0.50)',
      shadowHeader: '0 10px 26px -6px rgba(8, 7, 4, 0.66)',
      shadowSidebar: '6px 0 26px -6px rgba(8, 7, 4, 0.68)',
      shadowModal: '0 22px 48px -12px rgba(5, 4, 2, 0.82)',
      focusRing: 'rgba(212, 175, 55, 0.36)',
      chartPalette: [
        '#EAB308',
        '#FDE047',
        '#D97706',
        '#38BDF8',
        '#34D399',
        '#F87171',
      ],
      chartGrid: '#4A3F22',
      chartAxis: '#736133',
      chartText: '#EFE9D6',
      statusSuccess: '#34D399',
      statusWarning: '#FACC15',
      statusDanger: '#FB7185',
      statusInfo: '#FDE047',
    },
  }),

  m2_blue: createThemeTokens({
    id: 'm2_blue',
    name: 'M2 Classic Blue',
    subtitle: 'Balanced Blue · White Gradient',
    tagline:
      'Signature M2 Report blue-to-white horizontal gradients balanced with clear blue presence and comfortable contrast.',
    mode: 'light',
    isDefault: false,
    previewSwatches: ['#F3F8FE', '#3B82F6', '#DBEAFE'],
    palette: {
      bgApp: '#F3F8FE',
      bgSurface: '#FFFFFF',
      bgElevated: '#F8FBFF',
      bgSubtle: '#EFF6FF',
      bgInput: '#FFFFFF',
      bgHover: '#EFF6FF',
      bgModal: '#FFFFFF',
      bgTooltip: '#F8FBFF',
      textPrimary: '#0F172A',
      textSecondary: '#334155',
      textMuted: '#475569',
      textOnButton: '#030E1E',
      textAccent: '#1D4ED8',
      borderSubtle: '#93C5FD',
      borderStrong: '#3B82F6',
      borderInput: '#93C5FD',
      borderFocus: '#1D63C9',
      accent: '#1D63C9',
      accentHover: '#1652AD',
      accentActive: '#124491',
      accentSoft: '#EFF6FF',
      accentGlow: 'rgba(29, 99, 201, 0.20)',
      gradPrimary:
        'linear-gradient(90deg, #7DB5FD 0%, #A8CEFE 34%, #D7E9FE 68%, #F8FBFF 100%)',
      gradHover:
        'linear-gradient(90deg, #6EA8FC 0%, #96C4FD 36%, #C7E0FE 72%, #EFF6FF 100%)',
      gradActive:
        'linear-gradient(90deg, #60A5FA 0%, #86BCFD 36%, #B8D8FE 72%, #E5F0FE 100%)',
      gradSelected:
        'linear-gradient(90deg, #6EA8FC 0%, #96C4FD 36%, #BFDBFE 72%, #EFF6FF 100%)',
      gradSurface:
        'linear-gradient(90deg, #69A7F0 0%, #96C4F8 24%, #C7E1FD 52%, #ECF5FE 80%, #FFFFFF 100%)',
      gradSection:
        'linear-gradient(90deg, #7DB5F5 0%, #A7CEFA 28%, #D2E7FE 60%, #F4F9FF 100%)',
      headerText: '#030E1E',
      headerMuted: '#0F2E54',
      headerBadgeBg: '#1D63C9',
      headerBadgeBorder: '#124491',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 5px 16px -4px rgba(29, 99, 201, 0.14), 0 1px 4px rgba(15, 23, 42, 0.05)',
      shadowButton:
        '0 4px 12px -2px rgba(29, 99, 201, 0.24), 0 1px 3px rgba(15, 23, 42, 0.08)',
      shadowButtonHover:
        '0 6px 18px -3px rgba(29, 99, 201, 0.34), 0 2px 5px rgba(15, 23, 42, 0.10)',
      shadowHeader:
        '0 8px 22px -6px rgba(29, 99, 201, 0.22), 0 2px 5px -1px rgba(29, 99, 201, 0.10)',
      shadowSidebar: '5px 0 20px -6px rgba(29, 99, 201, 0.20)',
      shadowModal: '0 18px 40px -10px rgba(15, 23, 42, 0.22)',
      focusRing: 'rgba(29, 99, 201, 0.24)',
      chartPalette: [
        '#1D63C9',
        '#0284C7',
        '#0F766E',
        '#7C3AED',
        '#D97706',
        '#DC2626',
      ],
      chartGrid: '#E2E8F0',
      chartAxis: '#CBD5E1',
      chartText: '#475569',
      statusSuccess: '#047857',
      statusWarning: '#B45309',
      statusDanger: '#B91C1C',
      statusInfo: '#1D4ED8',
    },
  }),

  cosmic_violet: createThemeTokens({
    id: 'cosmic_violet',
    name: 'Cosmic Violet Neon',
    subtitle: 'Deep Nebula · Neon Magenta · Violet',
    tagline:
      'Luminous deep-cosmos violet workspace illuminated by glowing magenta horizon waves, glass borders, and crisp white typography.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#0F0622', '#9333EA', '#E879F9'],
    palette: {
      bgApp: '#0F0622',
      bgSurface: '#190C36',
      bgElevated: '#221147',
      bgSubtle: '#1D0E3D',
      bgInput: '#130829',
      bgHover: '#2C1759',
      bgModal: '#1B0D39',
      bgTooltip: '#26144D',
      textPrimary: '#FFFFFF',
      textSecondary: '#F5E8FF',
      textMuted: '#E2C6FF',
      textOnButton: '#FFFFFF',
      textAccent: '#F0ABFC',
      borderSubtle: '#6B21A8',
      borderStrong: '#E879F9',
      borderInput: '#86198F',
      borderFocus: '#F472B6',
      accent: '#C026D3',
      accentHover: '#D946EF',
      accentActive: '#9333EA',
      accentSoft: 'rgba(217, 70, 239, 0.22)',
      accentGlow: 'rgba(232, 121, 249, 0.44)',
      gradPrimary:
        'linear-gradient(90deg, #581C87 0%, #7E22CE 48%, #A21CAF 100%)',
      gradHover:
        'linear-gradient(90deg, #6B21A8 0%, #9333EA 50%, #A21CAF 100%)',
      gradActive:
        'linear-gradient(90deg, #4C1D95 0%, #6D28D9 52%, #86198F 100%)',
      gradSelected:
        'linear-gradient(90deg, #6B21A8 0%, #7E22CE 52%, #A21CAF 100%)',
      gradSurface:
        'linear-gradient(90deg, #160931 0%, #271054 50%, #441573 100%)',
      gradSection:
        'linear-gradient(90deg, #1D0B40 0%, #321469 52%, #501985 100%)',
      headerText: '#FFFFFF',
      headerMuted: '#F5D0FE',
      headerBadgeBg: '#9333EA',
      headerBadgeBorder: '#F0ABFC',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 14px 34px -10px rgba(8, 2, 24, 0.72), 0 0 22px -6px rgba(217, 70, 239, 0.26), 0 0 0 1px rgba(232, 121, 249, 0.24)',
      shadowButton:
        '0 6px 20px -4px rgba(217, 70, 239, 0.48), 0 0 0 1px rgba(240, 171, 252, 0.22)',
      shadowButtonHover:
        '0 10px 26px -4px rgba(232, 121, 249, 0.62), 0 0 14px rgba(217, 70, 239, 0.36)',
      shadowHeader:
        '0 12px 30px -8px rgba(8, 2, 24, 0.72), 0 0 24px -8px rgba(217, 70, 239, 0.32)',
      shadowSidebar: '6px 0 28px -6px rgba(8, 2, 24, 0.72)',
      shadowModal:
        '0 24px 54px -12px rgba(6, 2, 18, 0.86), 0 0 28px -8px rgba(217, 70, 239, 0.28)',
      focusRing: 'rgba(240, 171, 252, 0.40)',
      chartPalette: [
        '#E879F9',
        '#A855F7',
        '#F472B6',
        '#38BDF8',
        '#C084FC',
        '#34D399',
      ],
      chartGrid: '#4A1D7A',
      chartAxis: '#7E22CE',
      chartText: '#F5E8FF',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#F0ABFC',
    },
  }),

  aurora_sapphire: createThemeTokens({
    id: 'aurora_sapphire',
    name: 'Aurora Sapphire Neon',
    subtitle: 'Deep Space · Electric Sapphire · Cyan',
    tagline:
      'Cosmic deep-space sapphire workspace glowing with electric azure-cyan horizon waves and radiant glass borders.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#071128', '#2563EB', '#38BDF8'],
    palette: {
      bgApp: '#071128',
      bgSurface: '#0D1C3D',
      bgElevated: '#132652',
      bgSubtle: '#102147',
      bgInput: '#091530',
      bgHover: '#1A326B',
      bgModal: '#0F2046',
      bgTooltip: '#162C5E',
      textPrimary: '#F8FBFF',
      textSecondary: '#E0F2FE',
      textMuted: '#BAE6FD',
      textOnButton: '#FFFFFF',
      textAccent: '#38BDF8',
      borderSubtle: '#1D4ED8',
      borderStrong: '#38BDF8',
      borderInput: '#2563EB',
      borderFocus: '#22D3EE',
      accent: '#0EA5E9',
      accentHover: '#38BDF8',
      accentActive: '#2563EB',
      accentSoft: 'rgba(14, 165, 233, 0.22)',
      accentGlow: 'rgba(56, 189, 248, 0.42)',
      gradPrimary:
        'linear-gradient(90deg, #1E3A8A 0%, #1D4ED8 50%, #0369A1 100%)',
      gradHover:
        'linear-gradient(90deg, #1E40AF 0%, #2563EB 50%, #0E7490 100%)',
      gradActive:
        'linear-gradient(90deg, #172554 0%, #1E3A8A 52%, #075985 100%)',
      gradSelected:
        'linear-gradient(90deg, #1D4ED8 0%, #2563EB 52%, #0369A1 100%)',
      gradSurface:
        'linear-gradient(90deg, #091636 0%, #102657 52%, #133A78 100%)',
      gradSection:
        'linear-gradient(90deg, #0D1E47 0%, #14306B 52%, #16448A 100%)',
      headerText: '#FFFFFF',
      headerMuted: '#BAE6FD',
      headerBadgeBg: '#0369A1',
      headerBadgeBorder: '#38BDF8',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 14px 34px -10px rgba(4, 10, 28, 0.70), 0 0 22px -6px rgba(56, 189, 248, 0.24), 0 0 0 1px rgba(56, 189, 248, 0.22)',
      shadowButton:
        '0 6px 20px -4px rgba(37, 99, 235, 0.48), 0 0 0 1px rgba(56, 189, 248, 0.24)',
      shadowButtonHover:
        '0 10px 26px -4px rgba(56, 189, 248, 0.56), 0 0 14px rgba(37, 99, 235, 0.36)',
      shadowHeader:
        '0 12px 30px -8px rgba(4, 10, 28, 0.72), 0 0 24px -8px rgba(56, 189, 248, 0.28)',
      shadowSidebar: '6px 0 28px -6px rgba(4, 10, 28, 0.72)',
      shadowModal:
        '0 24px 54px -12px rgba(2, 6, 18, 0.85), 0 0 28px -8px rgba(56, 189, 248, 0.26)',
      focusRing: 'rgba(56, 189, 248, 0.38)',
      chartPalette: [
        '#38BDF8',
        '#60A5FA',
        '#22D3EE',
        '#818CF8',
        '#2DD4BF',
        '#A855F7',
      ],
      chartGrid: '#1E3A8A',
      chartAxis: '#2563EB',
      chartText: '#E0F2FE',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#38BDF8',
    },
  }),

  crimson_plasma: createThemeTokens({
    id: 'crimson_plasma',
    name: 'Crimson Plasma Neon',
    subtitle: 'Velvet Obsidian · Ruby · Rose Glow',
    tagline:
      'Dramatic velvet-obsidian palette energized by radiant ruby-rose plasma gradients and luminous crimson neon edges.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#1A0814', '#BE123C', '#FB7185'],
    palette: {
      bgApp: '#1A0814',
      bgSurface: '#260D1E',
      bgElevated: '#321228',
      bgSubtle: '#2C0F23',
      bgInput: '#1E0917',
      bgHover: '#3F1733',
      bgModal: '#290E21',
      bgTooltip: '#38142D',
      textPrimary: '#FFF8FB',
      textSecondary: '#FFE4EE',
      textMuted: '#FBCFE8',
      textOnButton: '#FFFFFF',
      textAccent: '#FDA4AF',
      borderSubtle: '#881337',
      borderStrong: '#FB7185',
      borderInput: '#9F1239',
      borderFocus: '#F472B6',
      accent: '#E11D48',
      accentHover: '#F43F5E',
      accentActive: '#BE123C',
      accentSoft: 'rgba(244, 63, 94, 0.22)',
      accentGlow: 'rgba(251, 113, 133, 0.42)',
      gradPrimary:
        'linear-gradient(90deg, #881337 0%, #9F1239 50%, #BE123C 100%)',
      gradHover:
        'linear-gradient(90deg, #9F1239 0%, #BE123C 50%, #9D174D 100%)',
      gradActive:
        'linear-gradient(90deg, #4C0519 0%, #881337 52%, #9F1239 100%)',
      gradSelected:
        'linear-gradient(90deg, #9D174D 0%, #BE123C 52%, #881337 100%)',
      gradSurface:
        'linear-gradient(90deg, #210919 0%, #360F28 52%, #521336 100%)',
      gradSection:
        'linear-gradient(90deg, #290C20 0%, #421231 52%, #61153F 100%)',
      headerText: '#FFFFFF',
      headerMuted: '#FECDD3',
      headerBadgeBg: '#BE123C',
      headerBadgeBorder: '#FDA4AF',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 14px 34px -10px rgba(16, 3, 10, 0.72), 0 0 22px -6px rgba(244, 63, 94, 0.25), 0 0 0 1px rgba(251, 113, 133, 0.22)',
      shadowButton:
        '0 6px 20px -4px rgba(225, 29, 72, 0.46), 0 0 0 1px rgba(253, 164, 175, 0.22)',
      shadowButtonHover:
        '0 10px 26px -4px rgba(251, 113, 133, 0.56), 0 0 14px rgba(225, 29, 72, 0.36)',
      shadowHeader:
        '0 12px 30px -8px rgba(16, 3, 10, 0.72), 0 0 24px -8px rgba(244, 63, 94, 0.30)',
      shadowSidebar: '6px 0 28px -6px rgba(16, 3, 10, 0.72)',
      shadowModal:
        '0 24px 54px -12px rgba(12, 2, 8, 0.85), 0 0 28px -8px rgba(244, 63, 94, 0.28)',
      focusRing: 'rgba(251, 113, 133, 0.38)',
      chartPalette: [
        '#FB7185',
        '#F472B6',
        '#E11D48',
        '#FBBF24',
        '#C084FC',
        '#38BDF8',
      ],
      chartGrid: '#6B1330',
      chartAxis: '#9F1239',
      chartText: '#FFE4EE',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FDA4AF',
      statusInfo: '#F472B6',
    },
  }),
};
