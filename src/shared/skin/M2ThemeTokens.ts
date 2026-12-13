import type {
  M2ThemeId,
  M2ThemeMode,
  M2ThemePalette,
  M2ThemeTokens,
} from '../types/m2Skin.ts';

export const DEFAULT_M2_THEME_ID: M2ThemeId = 'arctic_white';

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
    previewSwatches: ['#060D1F', '#1D4ED8', '#22D3EE'],
    palette: {
      bgApp: '#060D1F',
      bgSurface: '#0B1733',
      bgElevated: '#102045',
      bgSubtle: '#0E1C3D',
      bgInput: '#081129',
      bgHover: '#152A59',
      bgModal: '#0D1B3B',
      bgTooltip: '#0F234D',
      textPrimary: '#F0F7FF',
      textSecondary: '#CBD5E1',
      textMuted: '#94A3B8',
      textOnButton: '#FFFFFF',
      textAccent: '#22D3EE',
      borderSubtle: '#1E3A6E',
      borderStrong: '#22D3EE',
      borderInput: '#264B8C',
      borderFocus: '#22D3EE',
      accent: '#06B6D4',
      accentHover: '#0EA5E9',
      accentActive: '#2563EB',
      accentSoft: 'rgba(6, 182, 212, 0.16)',
      accentGlow: 'rgba(34, 211, 238, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #1E3A8A 0%, #1D4ED8 50%, #0369A1 100%)',
      gradHover:
        'linear-gradient(90deg, #1D4ED8 0%, #1E40AF 50%, #0E7490 100%)',
      gradActive:
        'linear-gradient(90deg, #172554 0%, #1E3A8A 52%, #075985 100%)',
      gradSelected:
        'linear-gradient(90deg, #1D4ED8 0%, #0369A1 55%, #0E7490 100%)',
      gradSurface:
        'linear-gradient(90deg, #07122B 0%, #0C1C40 52%, #112A5C 100%)',
      gradSection:
        'linear-gradient(90deg, #0A1738 0%, #102454 55%, #15316E 100%)',
      headerText: '#F0F9FF',
      headerMuted: '#7DD3FC',
      headerBadgeBg: '#06B6D4',
      headerBadgeBorder: '#22D3EE',
      headerBadgeText: '#041224',
      shadowCard:
        '0 10px 26px -8px rgba(2, 6, 23, 0.65), 0 0 0 1px rgba(34, 211, 238, 0.12)',
      shadowButton:
        '0 6px 16px -4px rgba(6, 182, 212, 0.42), 0 1px 3px rgba(2, 6, 23, 0.5)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(34, 211, 238, 0.52), 0 2px 6px rgba(2, 6, 23, 0.55)',
      shadowHeader: '0 10px 26px -6px rgba(2, 8, 28, 0.72)',
      shadowSidebar: '6px 0 26px -6px rgba(2, 8, 28, 0.75)',
      shadowModal: '0 22px 48px -12px rgba(2, 6, 23, 0.85)',
      focusRing: 'rgba(34, 211, 238, 0.34)',
      chartPalette: [
        '#22D3EE',
        '#3B82F6',
        '#38BDF8',
        '#818CF8',
        '#2DD4BF',
        '#F472B6',
      ],
      chartGrid: '#1E3A6E',
      chartAxis: '#385B9E',
      chartText: '#CBD5E1',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#38BDF8',
    },
  }),

  royal_purple: createThemeTokens({
    id: 'royal_purple',
    name: 'Royal Purple',
    subtitle: 'Deep Black · Purple · Violet',
    tagline:
      'Regal obsidian backdrop paired with rich royal purple gradients and luminous violet accents.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#07050D', '#7C3AED', '#C084FC'],
    palette: {
      bgApp: '#07050D',
      bgSurface: '#110B1E',
      bgElevated: '#1A1230',
      bgSubtle: '#150E26',
      bgInput: '#0C0816',
      bgHover: '#241842',
      bgModal: '#140D24',
      bgTooltip: '#1E1436',
      textPrimary: '#F5F3FF',
      textSecondary: '#DDD6FE',
      textMuted: '#B79FFB',
      textOnButton: '#FFFFFF',
      textAccent: '#C084FC',
      borderSubtle: '#311F57',
      borderStrong: '#A855F7',
      borderInput: '#462C7A',
      borderFocus: '#C084FC',
      accent: '#8B5CF6',
      accentHover: '#7C3AED',
      accentActive: '#6D28D9',
      accentSoft: 'rgba(139, 92, 246, 0.18)',
      accentGlow: 'rgba(168, 85, 247, 0.30)',
      gradPrimary:
        'linear-gradient(90deg, #5B21B6 0%, #6D28D9 48%, #7C3AED 100%)',
      gradHover:
        'linear-gradient(90deg, #6D28D9 0%, #7C3AED 48%, #7E22CE 100%)',
      gradActive:
        'linear-gradient(90deg, #4C1D95 0%, #5B21B6 52%, #6D28D9 100%)',
      gradSelected:
        'linear-gradient(90deg, #5B21B6 0%, #6D28D9 50%, #7E22CE 100%)',
      gradSurface:
        'linear-gradient(90deg, #0D0718 0%, #190E30 55%, #261547 100%)',
      gradSection:
        'linear-gradient(90deg, #130A24 0%, #20123D 55%, #2D1954 100%)',
      headerText: '#FAF5FF',
      headerMuted: '#C4B5FD',
      headerBadgeBg: '#9333EA',
      headerBadgeBorder: '#C084FC',
      headerBadgeText: '#FFFFFF',
      shadowCard:
        '0 10px 28px -8px rgba(4, 2, 12, 0.72), 0 0 0 1px rgba(168, 85, 247, 0.14)',
      shadowButton:
        '0 6px 16px -4px rgba(139, 92, 246, 0.42), 0 1px 3px rgba(4, 2, 12, 0.5)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(168, 85, 247, 0.52), 0 2px 6px rgba(4, 2, 12, 0.55)',
      shadowHeader: '0 10px 26px -6px rgba(4, 2, 12, 0.78)',
      shadowSidebar: '6px 0 26px -6px rgba(4, 2, 12, 0.8)',
      shadowModal: '0 22px 48px -12px rgba(4, 2, 12, 0.88)',
      focusRing: 'rgba(192, 132, 252, 0.35)',
      chartPalette: [
        '#A855F7',
        '#C084FC',
        '#818CF8',
        '#E879F9',
        '#38BDF8',
        '#34D399',
      ],
      chartGrid: '#311F57',
      chartAxis: '#563996',
      chartText: '#DDD6FE',
      statusSuccess: '#34D399',
      statusWarning: '#FBBF24',
      statusDanger: '#FB7185',
      statusInfo: '#C084FC',
    },
  }),

  emerald_premium: createThemeTokens({
    id: 'emerald_premium',
    name: 'Emerald Premium',
    subtitle: 'Charcoal · Emerald Green',
    tagline:
      'Refined charcoal surfaces balanced with rich emerald green controls and mint highlights.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#09110E', '#059669', '#34D399'],
    palette: {
      bgApp: '#09110E',
      bgSurface: '#101C17',
      bgElevated: '#162720',
      bgSubtle: '#13221B',
      bgInput: '#0C1712',
      bgHover: '#1B3127',
      bgModal: '#11201A',
      bgTooltip: '#172C24',
      textPrimary: '#ECFDF5',
      textSecondary: '#D1FAE5',
      textMuted: '#6EE7B7',
      textOnButton: '#FFFFFF',
      textAccent: '#34D399',
      borderSubtle: '#1F3D30',
      borderStrong: '#10B981',
      borderInput: '#295240',
      borderFocus: '#34D399',
      accent: '#10B981',
      accentHover: '#059669',
      accentActive: '#047857',
      accentSoft: 'rgba(16, 185, 129, 0.16)',
      accentGlow: 'rgba(52, 211, 153, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #064E3B 0%, #065F46 50%, #047857 100%)',
      gradHover:
        'linear-gradient(90deg, #065F46 0%, #047857 50%, #0F766E 100%)',
      gradActive:
        'linear-gradient(90deg, #022C22 0%, #064E3B 52%, #065F46 100%)',
      gradSelected:
        'linear-gradient(90deg, #065F46 0%, #047857 52%, #0F766E 100%)',
      gradSurface:
        'linear-gradient(90deg, #0B1612 0%, #11241C 55%, #173327 100%)',
      gradSection:
        'linear-gradient(90deg, #0F2019 0%, #152D23 55%, #1C3D30 100%)',
      headerText: '#ECFDF5',
      headerMuted: '#6EE7B7',
      headerBadgeBg: '#10B981',
      headerBadgeBorder: '#34D399',
      headerBadgeText: '#052E16',
      shadowCard:
        '0 10px 26px -8px rgba(3, 12, 8, 0.68), 0 0 0 1px rgba(16, 185, 129, 0.14)',
      shadowButton:
        '0 6px 16px -4px rgba(16, 185, 129, 0.36), 0 1px 3px rgba(3, 12, 8, 0.5)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(52, 211, 153, 0.45), 0 2px 6px rgba(3, 12, 8, 0.55)',
      shadowHeader: '0 10px 26px -6px rgba(3, 12, 8, 0.72)',
      shadowSidebar: '6px 0 26px -6px rgba(3, 12, 8, 0.75)',
      shadowModal: '0 22px 48px -12px rgba(3, 12, 8, 0.85)',
      focusRing: 'rgba(52, 211, 153, 0.34)',
      chartPalette: [
        '#10B981',
        '#34D399',
        '#2DD4BF',
        '#A3E635',
        '#38BDF8',
        '#FBBF24',
      ],
      chartGrid: '#1F3D30',
      chartAxis: '#2F614C',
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
    previewSwatches: ['#101114', '#F97316', '#FBBF24'],
    palette: {
      bgApp: '#101114',
      bgSurface: '#181A1F',
      bgElevated: '#21242B',
      bgSubtle: '#1C1E24',
      bgInput: '#13151A',
      bgHover: '#2A2E37',
      bgModal: '#1A1C22',
      bgTooltip: '#252830',
      textPrimary: '#FFF7ED',
      textSecondary: '#E5E7EB',
      textMuted: '#9CA3AF',
      textOnButton: '#140A02',
      textAccent: '#FB923C',
      borderSubtle: '#333742',
      borderStrong: '#F97316',
      borderInput: '#464B59',
      borderFocus: '#FB923C',
      accent: '#F97316',
      accentHover: '#FB923C',
      accentActive: '#EA580C',
      accentSoft: 'rgba(249, 115, 22, 0.18)',
      accentGlow: 'rgba(251, 146, 60, 0.28)',
      gradPrimary:
        'linear-gradient(90deg, #F97316 0%, #FB923C 52%, #FBBF24 100%)',
      gradHover:
        'linear-gradient(90deg, #EA580C 0%, #F97316 52%, #F59E0B 100%)',
      gradActive:
        'linear-gradient(90deg, #EA580C 0%, #FB923C 52%, #F59E0B 100%)',
      gradSelected:
        'linear-gradient(90deg, #FB923C 0%, #FBBF24 55%, #FDE047 100%)',
      gradSurface:
        'linear-gradient(90deg, #14161A 0%, #1F2229 55%, #2C231B 100%)',
      gradSection:
        'linear-gradient(90deg, #1A1C22 0%, #242730 55%, #34281E 100%)',
      headerText: '#FFF7ED',
      headerMuted: '#FDBA74',
      headerBadgeBg: '#F97316',
      headerBadgeBorder: '#FBBF24',
      headerBadgeText: '#140A02',
      shadowCard:
        '0 10px 26px -8px rgba(5, 6, 8, 0.72), 0 0 0 1px rgba(249, 115, 22, 0.14)',
      shadowButton:
        '0 6px 16px -4px rgba(249, 115, 22, 0.36), 0 1px 3px rgba(5, 6, 8, 0.45)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(251, 146, 60, 0.46), 0 2px 6px rgba(5, 6, 8, 0.5)',
      shadowHeader: '0 10px 26px -6px rgba(5, 6, 8, 0.76)',
      shadowSidebar: '6px 0 26px -6px rgba(5, 6, 8, 0.78)',
      shadowModal: '0 22px 48px -12px rgba(5, 6, 8, 0.88)',
      focusRing: 'rgba(251, 146, 60, 0.36)',
      chartPalette: [
        '#F97316',
        '#FBBF24',
        '#FB7185',
        '#38BDF8',
        '#34D399',
        '#A78BFA',
      ],
      chartGrid: '#333742',
      chartAxis: '#525866',
      chartText: '#E5E7EB',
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
      textOnButton: '#071B36',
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
        'linear-gradient(90deg, #93C5FD 0%, #BFDBFE 32%, #E2EEFE 68%, #FFFFFF 100%)',
      gradHover:
        'linear-gradient(90deg, #60A5FA 0%, #93C5FD 34%, #CFE4FD 70%, #F8FBFF 100%)',
      gradActive:
        'linear-gradient(90deg, #60A5FA 0%, #8BBDFC 36%, #C7E0FE 72%, #EFF6FF 100%)',
      gradSelected:
        'linear-gradient(90deg, #60A5FA 0%, #93C5FD 36%, #DBEAFE 72%, #F8FBFF 100%)',
      gradSurface:
        'linear-gradient(90deg, #7FB5F8 0%, #ACD0FC 26%, #D7E9FE 56%, #F2F7FE 82%, #FFFFFF 100%)',
      gradSection:
        'linear-gradient(90deg, #93C5FD 0%, #C2DEFD 32%, #E5F0FE 68%, #FFFFFF 100%)',
      headerText: '#071B36',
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
    subtitle: 'Luxury Black · Metallic Gold',
    tagline:
      'Executive obsidian palette crafted with brushed metallic gold controls and champagne highlights.',
    mode: 'dark',
    isDefault: false,
    previewSwatches: ['#070706', '#D4AF37', '#FDE68A'],
    palette: {
      bgApp: '#070706',
      bgSurface: '#11100D',
      bgElevated: '#1A1812',
      bgSubtle: '#15130E',
      bgInput: '#0C0B08',
      bgHover: '#242016',
      bgModal: '#14120E',
      bgTooltip: '#201D14',
      textPrimary: '#FAF6E8',
      textSecondary: '#E5DEC9',
      textMuted: '#B5A888',
      textOnButton: '#120E02',
      textAccent: '#FACC15',
      borderSubtle: '#3B321A',
      borderStrong: '#D4AF37',
      borderInput: '#544724',
      borderFocus: '#FACC15',
      accent: '#D4AF37',
      accentHover: '#EAB308',
      accentActive: '#B48811',
      accentSoft: 'rgba(212, 175, 55, 0.16)',
      accentGlow: 'rgba(234, 179, 8, 0.30)',
      gradPrimary:
        'linear-gradient(90deg, #B88D1E 0%, #D4AF37 52%, #F1D06B 100%)',
      gradHover:
        'linear-gradient(90deg, #CA9E23 0%, #E5C148 52%, #FDE047 100%)',
      gradActive:
        'linear-gradient(90deg, #A37B16 0%, #C59B27 52%, #E5C158 100%)',
      gradSelected:
        'linear-gradient(90deg, #C99E28 0%, #E5C158 54%, #FDE68A 100%)',
      gradSurface:
        'linear-gradient(90deg, #0B0A08 0%, #17140D 55%, #252013 100%)',
      gradSection:
        'linear-gradient(90deg, #12100B 0%, #1F1B11 55%, #2E2716 100%)',
      headerText: '#FEF9E7',
      headerMuted: '#E5C158',
      headerBadgeBg: '#D4AF37',
      headerBadgeBorder: '#FDE68A',
      headerBadgeText: '#0B0A08',
      shadowCard:
        '0 10px 28px -8px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(212, 175, 55, 0.16)',
      shadowButton:
        '0 6px 16px -4px rgba(212, 175, 55, 0.34), 0 1px 3px rgba(0, 0, 0, 0.55)',
      shadowButtonHover:
        '0 10px 22px -4px rgba(234, 179, 8, 0.45), 0 2px 6px rgba(0, 0, 0, 0.6)',
      shadowHeader: '0 10px 26px -6px rgba(0, 0, 0, 0.82)',
      shadowSidebar: '6px 0 26px -6px rgba(0, 0, 0, 0.84)',
      shadowModal: '0 22px 48px -12px rgba(0, 0, 0, 0.92)',
      focusRing: 'rgba(212, 175, 55, 0.36)',
      chartPalette: [
        '#EAB308',
        '#FDE047',
        '#D97706',
        '#38BDF8',
        '#34D399',
        '#F87171',
      ],
      chartGrid: '#3B321A',
      chartAxis: '#61522B',
      chartText: '#E5DEC9',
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
      textOnButton: '#071B36',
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
        'linear-gradient(90deg, #60A5FA 0%, #93C5FD 32%, #CFE5FE 68%, #F8FBFF 100%)',
      gradHover:
        'linear-gradient(90deg, #569AF8 0%, #82BCFC 34%, #BDDCFC 70%, #EFF6FF 100%)',
      gradActive:
        'linear-gradient(90deg, #4B8FF5 0%, #73B2FC 36%, #A3CDFE 72%, #E5F0FE 100%)',
      gradSelected:
        'linear-gradient(90deg, #569AF8 0%, #82BCFC 36%, #BFDBFE 72%, #EFF6FF 100%)',
      gradSurface:
        'linear-gradient(90deg, #5298EB 0%, #83B8F4 24%, #BDDCFC 52%, #E8F3FE 80%, #FFFFFF 100%)',
      gradSection:
        'linear-gradient(90deg, #66A5EF 0%, #96C4F7 28%, #C9E2FD 60%, #F2F8FF 100%)',
      headerText: '#071B36',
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
};
