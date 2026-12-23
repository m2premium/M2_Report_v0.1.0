import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { M2ThemeRegistry } from '../src/shared/skin/M2ThemeRegistry.ts';
import {
  PERMANENT_ROLE_HEADER_COLORS,
  ROLE_HEADER_CSS_VAR_NAMES,
  buildCssVarsFromPalette,
  buildRoleHeaderCssVars,
  getContrastRatio,
  resolvePermanentRoleHeader,
} from '../src/shared/skin/M2ThemeTokens.ts';
import type { PlatformRole } from '../src/shared/types/tenant.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

describe('M2R-SKIN-ROLE-COLORS-022: Permanent Role Header Colors & Global Skin Independence', () => {
  const EXPECTED_SPECS: Readonly<
    Record<
      PlatformRole,
      { bg: string; text: string; icon: string; label: string; colorName: string }
    >
  > = {
    super_admin: {
      bg: '#FACC15',
      text: '#111827',
      icon: '#111827',
      label: 'SUPER ADMIN',
      colorName: 'Permanent Yellow',
    },
    org_admin: {
      bg: '#0B2E59',
      text: '#FFFFFF',
      icon: '#FFFFFF',
      label: 'TEAM ADMIN',
      colorName: 'Permanent Dark Blue',
    },
    org_user: {
      bg: '#14532D',
      text: '#FFFFFF',
      icon: '#FFFFFF',
      label: 'ORGANIZATION USER',
      colorName: 'Permanent Dark Green',
    },
  };

  it('A/B/C. defines exact official permanent role header colors, labels, and white text/icons', () => {
    for (const [role, expected] of Object.entries(EXPECTED_SPECS) as Array<
      [PlatformRole, (typeof EXPECTED_SPECS)[PlatformRole]]
    >) {
      const spec = resolvePermanentRoleHeader(role);
      expect(spec.role).toBe(role);
      expect(spec.bg).toBe(expected.bg);
      expect(spec.text).toBe(expected.text);
      expect(spec.icon).toBe(expected.icon);
      expect(spec.label).toBe(expected.label);
      expect(spec.colorName).toBe(expected.colorName);
      expect(PERMANENT_ROLE_HEADER_COLORS[role].bg).toBe(expected.bg);
    }
  });

  it('verifies WCAG AA (>= 4.5:1) contrast for pure white #FFFFFF text & icons on all three permanent role colors', () => {
    const ratios = {
      super_admin: getContrastRatio('#111827', '#FACC15'),
      org_admin: getContrastRatio('#FFFFFF', '#0B2E59'),
      org_user: getContrastRatio('#FFFFFF', '#14532D'),
    };
    expect(ratios.super_admin).toBeGreaterThanOrEqual(4.5);
    expect(ratios.org_admin).toBeGreaterThanOrEqual(4.5);
    expect(ratios.org_user).toBeGreaterThanOrEqual(4.5);
  });

  it('guarantees zero Global Skin theme (Blue Neon, Purple Neon, Amber Orange Neon, and all 10 presets) defines or overrides role header tokens', () => {
    const allThemes = M2ThemeRegistry.listThemes();
    expect(allThemes.length).toBeGreaterThanOrEqual(10);

    // Ensure key neon themes requested in CMD-022 exist in registry
    const themeIds = new Set(allThemes.map((t) => t.id));
    expect(themeIds.has('aurora_sapphire')).toBe(true); // Blue Neon
    expect(themeIds.has('midnight_neon')).toBe(true); // Blue Neon
    expect(themeIds.has('cosmic_violet')).toBe(true); // Purple Neon
    expect(themeIds.has('royal_purple')).toBe(true); // Purple Neon
    expect(themeIds.has('carbon_orange')).toBe(true); // Amber Orange Neon

    for (const theme of allThemes) {
      const skinVars = buildCssVarsFromPalette(theme.palette, theme.mode);
      for (const protectedVar of ROLE_HEADER_CSS_VAR_NAMES) {
        expect(skinVars[protectedVar]).toBeUndefined();
      }
      // Verify role header tokens remain completely unchanged across every skin
      for (const role of ['super_admin', 'org_admin', 'org_user'] as const) {
        const roleVars = buildRoleHeaderCssVars(role);
        expect(roleVars['--m2-role-header-bg']).toBe(EXPECTED_SPECS[role].bg);
        expect(roleVars['--m2-role-header-text']).toBe(EXPECTED_SPECS[role].text);
        expect(roleVars['--m2-role-header-icon']).toBe(EXPECTED_SPECS[role].icon);
      }
    }
  });

  it('D. protects CSS layer for [data-role-header] across dark/light themes and isolates status indicators', () => {
    const css = readProjectFile('src/index.css');
    expect(css).toContain('PROTECTED PERMANENT ROLE HEADER LAYER');
    expect(css).toContain('[data-role-header="super_admin"]');
    expect(css).toContain('--m2-role-header-bg: #FACC15;');
    expect(css).toContain('--m2-role-header-text: #111827;');
    expect(css).toContain('[data-role-header="org_admin"]');
    expect(css).toContain('--m2-role-header-bg: #0B2E59;');
    expect(css).toContain('[data-role-header="org_user"]');
    expect(css).toContain('--m2-role-header-bg: #14532D;');
    expect(css).toContain('[data-m2-mode="dark"] [data-role-header]');
    expect(css).toContain('[data-m2-mode="light"] [data-role-header]');
    expect(css).toContain('[data-role-header] [data-m2-status="restricted"]');
    expect(css).toContain('background-color: var(--m2-role-header-bg) !important;');
  });

  it('D/E. verifies shared header, recovery portal, terms gate, and provider reuse canonical auth role and clear on logout', () => {
    const providerSrc = readProjectFile('src/client/context/M2GlobalThemeProvider.tsx');
    expect(providerSrc).toContain('export function applyRoleHeaderTokensToDocument');
    expect(providerSrc).toContain("root.removeAttribute('data-m2-role-header')");
    expect(providerSrc).toContain('root.style.removeProperty(varName)');
    expect(providerSrc).toContain('resolvePermanentRoleHeader(effectiveRole)');

    const appShellSrc = readProjectFile('src/client/components/AppShell.tsx');
    expect(appShellSrc).toContain('data-role-header={effectiveRole}');
    expect(appShellSrc).toContain('resolvePermanentRoleHeader(effectiveRole).label');
    expect(appShellSrc).toContain('M2 Report');

    const recoverySrc = readProjectFile('src/client/components/SubscriptionRecoveryPortal.tsx');
    expect(recoverySrc).toContain('data-role-theme="org_admin"');
    expect(recoverySrc).toContain('data-role-header="org_admin"');
    expect(recoverySrc).toContain('data-m2-status="restricted"');
    expect(recoverySrc).toContain('ACCESS RESTRICTED');

    const termsSrc = readProjectFile('src/client/components/TermsAcceptanceGate.tsx');
    expect(termsSrc).toContain('data-role-header="org_admin"');
    expect(termsSrc).toContain('TEAM ADMIN');
  });

  it('verifies M2SkinView displays the read-only protected role header colors panel without allowing override', () => {
    const skinViewSrc = readProjectFile('src/client/views/M2SkinView.tsx');
    expect(skinViewSrc).toContain('Permanent Role Header Colors (Protected Layer)');
    expect(skinViewSrc).toContain('PERMANENT_ROLE_HEADER_COLORS.super_admin');
    expect(skinViewSrc).toContain('PERMANENT_ROLE_HEADER_COLORS.org_admin');
    expect(skinViewSrc).toContain('PERMANENT_ROLE_HEADER_COLORS.org_user');
  });
});
