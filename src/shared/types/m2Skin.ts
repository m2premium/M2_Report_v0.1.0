export type M2ThemeId =
  | 'midnight_neon'
  | 'royal_purple'
  | 'emerald_premium'
  | 'carbon_orange'
  | 'arctic_white'
  | 'black_gold'
  | 'm2_blue'
  | 'cosmic_violet'
  | 'aurora_sapphire'
  | 'crimson_plasma';

export type M2ThemeMode = 'dark' | 'light';

export interface M2ThemePalette {
  readonly bgApp: string;
  readonly bgSurface: string;
  readonly bgElevated: string;
  readonly bgSubtle: string;
  readonly bgInput: string;
  readonly bgHover: string;
  readonly bgModal: string;
  readonly bgTooltip: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly textOnButton: string;
  readonly textAccent: string;
  readonly borderSubtle: string;
  readonly borderStrong: string;
  readonly borderInput: string;
  readonly borderFocus: string;
  readonly accent: string;
  readonly accentHover: string;
  readonly accentActive: string;
  readonly accentSoft: string;
  readonly accentGlow: string;
  readonly gradPrimary: string;
  readonly gradHover: string;
  readonly gradActive: string;
  readonly gradSelected: string;
  readonly gradSurface: string;
  readonly gradSection: string;
  readonly headerText: string;
  readonly headerMuted: string;
  readonly headerBadgeBg: string;
  readonly headerBadgeBorder: string;
  readonly headerBadgeText: string;
  readonly shadowCard: string;
  readonly shadowButton: string;
  readonly shadowButtonHover: string;
  readonly shadowHeader: string;
  readonly shadowSidebar: string;
  readonly shadowModal: string;
  readonly focusRing: string;
  readonly chartPalette: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  readonly chartGrid: string;
  readonly chartAxis: string;
  readonly chartText: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
  readonly statusInfo: string;
}

export interface M2ThemeTokens {
  readonly id: M2ThemeId;
  readonly name: string;
  readonly subtitle: string;
  readonly tagline: string;
  readonly mode: M2ThemeMode;
  readonly isDefault: boolean;
  readonly previewSwatches: readonly [string, string, string];
  readonly palette: M2ThemePalette;
  readonly cssVars: Readonly<Record<string, string>>;
}

export type M2GlobalThemeStatus = 'ACTIVE' | 'DEFAULT' | 'ROLLED_BACK';

export interface M2GlobalThemeState {
  readonly activeThemeId: M2ThemeId;
  readonly previousThemeId: M2ThemeId | null;
  readonly revision: number;
  readonly status: M2GlobalThemeStatus;
  readonly updatedByUserId: string | null;
  readonly updatedByEmail: string | null;
  readonly updatedByRole: string | null;
  readonly updatedAt: string;
  readonly lastValidThemeId: M2ThemeId;
  readonly activeTheme: M2ThemeTokens;
}

export type M2ThemeHistoryAction =
  | 'PUBLISHED'
  | 'RESET_TO_DEFAULT'
  | 'ROLLED_BACK';

export interface M2ThemeHistoryRecord {
  readonly id: string;
  readonly themeId: M2ThemeId;
  readonly themeName: string;
  readonly previousThemeId: M2ThemeId | null;
  readonly action: M2ThemeHistoryAction;
  readonly revision: number;
  readonly actorUserId: string | null;
  readonly actorEmail: string | null;
  readonly actorRole: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface M2SkinOverviewPayload {
  readonly state: M2GlobalThemeState;
  readonly presets: readonly M2ThemeTokens[];
  readonly permissions: {
    readonly canView: boolean;
    readonly canManageGlobalTheme: boolean;
  };
}

export interface M2ThemeSyncEvent {
  readonly type: 'theme:sync' | 'theme:updated';
  readonly state: M2GlobalThemeState;
  readonly timestamp: string;
}

export interface M2RoleHeaderTokenSpec {
  readonly role: 'super_admin' | 'org_admin' | 'org_user';
  readonly roleCode: 'SUPER_ADMIN' | 'TEAM_ADMIN' | 'ORGANIZATION_USER';
  readonly label: 'SUPER ADMIN' | 'TEAM ADMIN' | 'ORGANIZATION USER';
  readonly colorName: string;
  readonly bg: string;
  readonly text: string;
  readonly icon: string;
  readonly border: string;
  readonly badgeBg: string;
  readonly badgeBorder: string;
}

