import {
  Check,
  Eye,
  Globe,
  History,
  Lock,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react';
import { PERMANENT_ROLE_HEADER_COLORS } from '../../shared/skin/M2ThemeTokens.ts';
import type { M2ThemeTokens } from '../../shared/types/m2Skin.ts';
import { useM2GlobalTheme } from '../context/M2GlobalThemeProvider.tsx';

function formatSyncStatusLabel(
  syncStatus: 'synced' | 'syncing' | 'previewing' | 'reconnecting' | 'error',
): string {
  if (syncStatus === 'previewing') return 'Live Preview Active';
  if (syncStatus === 'syncing') return 'Synchronizing';
  if (syncStatus === 'reconnecting') return 'Reconnecting Live Stream';
  if (syncStatus === 'error') return 'Sync Attention Needed';
  return 'Synchronized Across Sessions';
}

function formatHistoryActionLabel(
  action: 'PUBLISHED' | 'RESET_TO_DEFAULT' | 'ROLLED_BACK',
): string {
  if (action === 'RESET_TO_DEFAULT') return 'Reset to Default';
  if (action === 'ROLLED_BACK') return 'Rolled Back';
  return 'Published Globally';
}

function ThemeMiniPreview({ preset }: { preset: M2ThemeTokens }) {
  const p = preset.palette;
  return (
    <div
      data-skin-preview-card="true"
      className="rounded-xl overflow-hidden border"
      style={{
        backgroundColor: p.bgApp,
        borderColor: p.borderSubtle,
        color: p.textPrimary,
      }}
      aria-hidden="true"
    >
      {/* Mini Global Header */}
      <div
        className="px-3 py-2 flex items-center justify-between border-b"
        style={{
          backgroundImage: p.gradSurface,
          borderColor: p.borderStrong,
          color: p.headerText,
        }}
      >
        <div className="flex items-center gap-1.5">
          <span
            data-skin-preview-elem="true"
            className="w-4 h-4 rounded text-[8px] font-bold flex items-center justify-center border"
            style={{
              backgroundColor: p.headerBadgeBg,
              borderColor: p.headerBadgeBorder,
              color: p.headerBadgeText,
            }}
          >
            M2
          </span>
          <span className="text-[10px] font-bold tracking-tight">
            M2 Report
          </span>
        </div>
        <div className="flex items-center gap-1">
          {preset.previewSwatches.map((hex) => (
            <span
              key={hex}
              className="w-2.5 h-2.5 rounded-full border border-black/15"
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      </div>

      {/* Mini Sidebar + Content Body */}
      <div className="grid grid-cols-12 gap-2 p-2.5">
        <div
          className="col-span-4 rounded-lg p-1.5 space-y-1 border"
          style={{
            backgroundImage: p.gradSurface,
            borderColor: p.borderSubtle,
          }}
        >
          <div
            className="h-2.5 rounded px-1 flex items-center"
            style={{
              backgroundImage: p.gradSelected,
              color: p.textOnButton,
            }}
          >
            <span className="w-6 h-1 rounded-full bg-current opacity-85" />
          </div>
          <div
            className="h-2 rounded px-1 flex items-center opacity-70"
            style={{ backgroundColor: p.accentSoft }}
          >
            <span
              className="w-8 h-1 rounded-full"
              style={{ backgroundColor: p.headerMuted }}
            />
          </div>
          <div
            className="h-2 rounded px-1 flex items-center opacity-55"
            style={{ backgroundColor: p.accentSoft }}
          >
            <span
              className="w-5 h-1 rounded-full"
              style={{ backgroundColor: p.headerMuted }}
            />
          </div>
        </div>

        <div className="col-span-8 space-y-2">
          {/* Mini KPI / Chart Surface */}
          <div
            className="rounded-lg p-2 border space-y-1.5"
            style={{
              backgroundColor: p.bgSurface,
              borderColor: p.borderSubtle,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="w-12 h-1.5 rounded-full"
                style={{ backgroundColor: p.textPrimary, opacity: 0.85 }}
              />
              <span
                className="w-6 h-1.5 rounded-full"
                style={{ backgroundColor: p.textAccent }}
              />
            </div>
            {/* Mini Bar Chart */}
            <div className="flex items-end gap-1 h-7 pt-1">
              {[0.55, 0.9, 0.72, 1, 0.64, 0.82].map((ratio, idx) => (
                <div
                  key={idx}
                  className="flex-1 rounded-t-xs"
                  style={{
                    height: `${Math.round(ratio * 100)}%`,
                    backgroundColor: p.chartPalette[idx % p.chartPalette.length],
                  }}
                />
              ))}
            </div>
          </div>

          {/* Mini Input + Gradient Action Button */}
          <div className="flex items-center gap-1.5">
            <div
              className="flex-1 h-5 rounded border px-1.5 flex items-center"
              style={{
                backgroundColor: p.bgInput,
                borderColor: p.borderInput,
              }}
            >
              <span
                className="w-10 h-1 rounded-full"
                style={{ backgroundColor: p.textMuted, opacity: 0.6 }}
              />
            </div>
            <span
              data-skin-preview-elem="true"
              className="h-5 px-2 rounded text-[9px] font-bold flex items-center justify-center border"
              style={{
                backgroundImage: p.gradPrimary,
                borderColor: p.borderStrong,
                color: p.textOnButton,
              }}
            >
              Apply
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function M2SkinView() {
  const {
    activeState,
    activeTheme,
    displayedTheme,
    isPreviewing,
    presets,
    canManageGlobalTheme,
    syncStatus,
    statusMessage,
    errorMessage,
    history,
    loadingHistory,
    mutating,
    selectPreviewTheme,
    clearPreview,
    applyGlobalTheme,
    resetToDefaultTheme,
    rollbackPreviousTheme,
    refreshThemeState,
    clearMessages,
  } = useM2GlobalTheme();

  const handlePublish = async (themeId: M2ThemeTokens['id']) => {
    try {
      await applyGlobalTheme(themeId);
    } catch {
      // Error surfaced cleanly via context errorMessage
    }
  };

  const handleReset = async () => {
    try {
      await resetToDefaultTheme();
    } catch {
      // Error surfaced cleanly via context errorMessage
    }
  };

  const handleRollback = async () => {
    try {
      await rollbackPreviousTheme();
    } catch {
      // Error surfaced cleanly via context errorMessage
    }
  };

  const canRollback =
    canManageGlobalTheme &&
    Boolean(activeState.previousThemeId) &&
    activeState.previousThemeId !== activeTheme.id;
  const isDefaultActive = activeTheme.isDefault;

  return (
    <div className="space-y-6">
      {/* Header */}
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Palette className="w-5 h-5 shrink-0" aria-hidden="true" />
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              M2 Skin
            </h1>
          </div>
          <p className="text-xs sm:text-sm">
            Centralized Global Application Theme Engine controlling headers, navigation, buttons, cards, forms, tables, modals, and charts across all accounts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void refreshThemeState()}
            disabled={mutating}
            className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sync State</span>
          </button>

          {canManageGlobalTheme ? (
            <>
              <button
                type="button"
                onClick={() => void handleRollback()}
                disabled={mutating || !canRollback}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Rollback Previous</span>
              </button>
              <button
                type="button"
                onClick={() => void handleReset()}
                disabled={mutating || isDefaultActive}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Reset to Default</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      {/* Live Preview Banner */}
      {isPreviewing ? (
        <section
          role="status"
          aria-live="polite"
          className="m2-blue-card bg-white border-[1.5px] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <Eye
              className="w-5 h-5 shrink-0 text-[var(--m2-text-accent)]"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900">
                Live Preview: {displayedTheme.name}
              </p>
              <p className="text-xs text-slate-600">
                You are previewing {displayedTheme.name} locally across the workspace. Global theme remains{' '}
                <strong className="font-semibold text-slate-900">
                  {activeTheme.name}
                </strong>{' '}
                until published.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canManageGlobalTheme ? (
              <button
                type="button"
                onClick={() => void handlePublish(displayedTheme.id)}
                disabled={mutating}
                className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{mutating ? 'Applying...' : 'Apply Globally'}</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={clearPreview}
              disabled={mutating}
              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Exit Preview</span>
            </button>
          </div>
        </section>
      ) : null}

      {/* Feedback & Error Alerts */}
      {errorMessage ? (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm text-red-700"
        >
          <span className="font-medium">{errorMessage}</span>
          <button
            type="button"
            onClick={clearMessages}
            className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : statusMessage && !isPreviewing ? (
        <div
          role="status"
          className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm text-emerald-800"
        >
          <span className="font-medium">{statusMessage}</span>
          <button
            type="button"
            onClick={clearMessages}
            className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Protected Permanent Role Header Colors (read-only layer) */}
      <section
        aria-label="Permanent role header colors"
        className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden"
      >
        <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold">
              Permanent Role Header Colors (Protected Layer)
            </h2>
          </div>
          <span className="text-[11px] font-semibold">
            Unaffected by Global Skin switching
          </span>
        </div>
        <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {(
            [
              PERMANENT_ROLE_HEADER_COLORS.super_admin,
              PERMANENT_ROLE_HEADER_COLORS.org_admin,
              PERMANENT_ROLE_HEADER_COLORS.org_user,
            ] as const
          ).map((spec) => (
            <div
              key={spec.role}
              data-role-header={spec.role}
              className="rounded-xl border px-4 py-3 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="font-bold tracking-wide text-white">
                  {spec.label}
                </p>
                <p className="text-[11px] text-white/90">{spec.colorName}</p>
              </div>
              <span
                data-role-header-pill="true"
                className="font-mono text-[11px] font-bold px-2 py-1 rounded shrink-0"
              >
                {spec.bg}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Current Active Global Theme Authority Status */}
      <section
        aria-label="Current active global theme"
        className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden"
      >
        <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold">Current Active Theme</h2>
          </div>
          <span className="text-xs font-semibold tabular-nums">
            {formatSyncStatusLabel(syncStatus)}
          </span>
        </div>

        <div className="p-5 grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
          <div className="space-y-1">
            <p className="text-slate-500 font-medium">Active Global Preset</p>
            <p className="text-base font-bold text-slate-900">
              {activeTheme.name}
            </p>
            <p className="text-slate-600">{activeTheme.subtitle}</p>
          </div>

          <div className="space-y-1">
            <p className="text-slate-500 font-medium">Authority &amp; Revision</p>
            <p className="font-mono tabular-nums font-bold text-slate-900">
              Revision #{activeState.revision} · {activeState.status}
            </p>
            <p className="text-slate-600 capitalize">
              {activeTheme.mode} surface mode
              {activeTheme.isDefault ? ' · System Default' : ''}
            </p>
          </div>

          <div className="space-y-1">
            <p className="text-slate-500 font-medium">Last Published By</p>
            <p className="font-semibold text-slate-900 truncate">
              {activeState.updatedByEmail || 'System Default Policy'}
            </p>
            <p className="text-slate-600 font-mono tabular-nums">
              {activeState.revision > 1
                ? new Date(activeState.updatedAt).toLocaleString()
                : 'Initial baseline'}
            </p>
          </div>

          <div className="space-y-1">
            <p className="text-slate-500 font-medium">Publishing Authority</p>
            {canManageGlobalTheme ? (
              <>
                <p className="font-semibold text-emerald-700">
                  Authorized Global Theme Admin
                </p>
                <p className="text-slate-600">
                  Publishing updates every role, user, and active session globally.
                </p>
              </>
            ) : (
              <>
                <p className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>View-Only Access</span>
                </p>
                <p className="text-slate-600">
                  All roles share this authoritative global theme. Only Super Admins can publish changes.
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Built-In Theme Presets */}
      <section aria-label="M2 Skin theme presets" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Global Theme Presets
            </h2>
            <p className="text-xs text-slate-600">
              Select a preset to inspect with Live Preview, then apply globally to synchronize across all users.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {presets.length} Authoritative Presets
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {presets.map((preset) => {
            const isActive = activeTheme.id === preset.id;
            const isCurrentlyPreviewed =
              isPreviewing && displayedTheme.id === preset.id;

            return (
              <article
                key={preset.id}
                className={`m2-blue-card bg-white border-[1.5px] rounded-2xl p-4 flex flex-col justify-between gap-4 transition-all ${
                  isActive
                    ? 'ring-2 ring-[var(--m2-accent)]'
                    : isCurrentlyPreviewed
                      ? 'ring-2 ring-[var(--m2-border-strong)]'
                      : ''
                }`}
              >
                <div className="space-y-3">
                  <ThemeMiniPreview preset={preset} />

                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="text-base font-bold text-slate-900">
                          {preset.name}
                        </h3>
                        <p className="text-xs font-medium text-[var(--m2-text-accent)]">
                          {preset.subtitle}
                        </p>
                      </div>

                      <div className="text-right text-[11px] font-semibold shrink-0">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Active Theme</span>
                          </span>
                        ) : isCurrentlyPreviewed ? (
                          <span className="inline-flex items-center gap-1 text-[var(--m2-text-accent)]">
                            <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Previewing</span>
                          </span>
                        ) : preset.isDefault ? (
                          <span className="text-slate-500">Default</span>
                        ) : (
                          <span className="text-slate-500 capitalize">
                            {preset.mode}
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 leading-relaxed">
                      {preset.tagline}
                    </p>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => selectPreviewTheme(preset.id)}
                    aria-pressed={isCurrentlyPreviewed}
                    disabled={mutating}
                    className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {isActive && !isPreviewing
                        ? 'Select Theme'
                        : isCurrentlyPreviewed
                          ? 'Previewing'
                          : 'Live Preview'}
                    </span>
                  </button>

                  {canManageGlobalTheme ? (
                    <button
                      type="button"
                      onClick={() => void handlePublish(preset.id)}
                      disabled={mutating || (isActive && !isPreviewing)}
                      className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <Globe
                        className="w-3.5 h-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        {isActive ? 'Applied Globally' : 'Apply Globally'}
                      </span>
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Global Theme Change Audit History */}
      <section
        aria-label="Global theme change history"
        className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden"
      >
        <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 shrink-0" aria-hidden="true" />
            <h2 className="text-sm font-bold">Global Theme Change History</h2>
          </div>
          <span className="text-xs font-mono tabular-nums">
            {history.length} Recent Changes
          </span>
        </div>

        {loadingHistory ? (
          <p className="p-5 text-xs text-slate-500">
            Loading global theme history...
          </p>
        ) : history.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">
            Using baseline system theme ({activeTheme.name}). Published global changes and rollbacks appear here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                  <th className="py-2.5 px-4">Revision</th>
                  <th className="py-2.5 px-4">Theme</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-4 font-mono tabular-nums font-semibold text-slate-900">
                      #{entry.revision}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">
                      {entry.themeName}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {formatHistoryActionLabel(entry.action)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {entry.actorEmail || 'System'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">
                      {new Date(entry.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
