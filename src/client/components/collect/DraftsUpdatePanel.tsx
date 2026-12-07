import { ArrowUpRight, CloudDownload, RefreshCw, Trash2 } from 'lucide-react';
import type {
  CollectCachedFormVersion,
  CollectLocalDraft,
} from '../../../shared/types/collect.ts';
import type { ManualUpdateResult } from '../../lib/collectSyncEngine.ts';
import { EmptyState } from '../StateViews.tsx';

export function DraftsUpdatePanel({
  cachedForms,
  drafts,
  lastUpdateResult,
  checkingUpdates,
  isOnline,
  onManualUpdateCheck,
  onResumeDraft,
  onUpgradeDraft,
  onDiscardDraft,
}: {
  cachedForms: readonly CollectCachedFormVersion[];
  drafts: readonly CollectLocalDraft[];
  lastUpdateResult: ManualUpdateResult | null;
  checkingUpdates: boolean;
  isOnline: boolean;
  onManualUpdateCheck: () => Promise<void>;
  onResumeDraft: (draft: CollectLocalDraft) => void;
  onUpgradeDraft: (draft: CollectLocalDraft) => Promise<void>;
  onDiscardDraft: (localId: string) => Promise<void>;
}) {
  const activeDrafts = drafts.filter((d) => d.syncState === 'DRAFT');

  return (
    <div className="space-y-6">
      {/* Manual Form Update Control */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Manual Form Update & Offline Cache
          </h3>
          <p className="text-xs text-slate-600">
            Check for new or updated forms from your organization and cache them for offline field capture. Existing drafts remain pinned to their starting form version.
          </p>
          {lastUpdateResult ? (
            <p className="text-xs font-medium text-slate-700 pt-1 font-mono">
              Checked {new Date(lastUpdateResult.checkedAt).toLocaleTimeString()} ·{' '}
              {lastUpdateResult.downloadedCount} form(s) updated ·{' '}
              {lastUpdateResult.pinnedDraftCount} active draft(s) preserved
            </p>
          ) : null}
        </div>

        <button
          type="button"
          disabled={!isOnline || checkingUpdates}
          onClick={() => void onManualUpdateCheck()}
          className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RefreshCw
            className={`w-4 h-4 ${checkingUpdates ? 'animate-spin' : ''}`}
          />
          <span>
            {checkingUpdates ? 'Checking Updates...' : 'Check & Update Forms'}
          </span>
        </button>
      </section>

      {/* Active Offline Drafts */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Saved Offline Drafts ({activeDrafts.length})
          </h3>
        </div>

        {activeDrafts.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="No saved offline drafts"
              description="Open any downloaded form to capture data offline and save drafts here."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {activeDrafts.map((draft) => {
              const hasUpgradeAvailable =
                draft.latestKnownVersionNumber > draft.formVersionNumber;
              return (
                <div
                  key={draft.localId}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      {draft.title}
                    </p>
                    <p className="text-xs text-slate-600 font-mono">
                      {draft.formCode} · Pinned v{draft.formVersionNumber}
                      {hasUpgradeAvailable
                        ? ` (Newer v${draft.latestKnownVersionNumber} downloaded)`
                        : ''}
                      {' · '}
                      Updated {new Date(draft.updatedAt).toLocaleString()}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {hasUpgradeAvailable ? (
                      <button
                        type="button"
                        onClick={() => void onUpgradeDraft(draft)}
                        className="min-h-[38px] inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-xs font-medium text-amber-900 hover:bg-amber-100"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                        <span>
                          Upgrade Draft to v{draft.latestKnownVersionNumber}
                        </span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => onResumeDraft(draft)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
                    >
                      Resume Draft
                    </button>

                    <button
                      type="button"
                      onClick={() => void onDiscardDraft(draft.localId)}
                      className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50"
                      title="Discard draft"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Downloaded Offline Form Versions */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Cached Form Versions in Device Storage ({cachedForms.length})
          </h3>
        </div>
        {cachedForms.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No form packages downloaded offline yet. Click &ldquo;Check & Update Forms&rdquo; or &ldquo;Download Offline&rdquo; on any form.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Form</th>
                  <th className="px-4 py-3 font-medium">Version</th>
                  <th className="px-4 py-3 font-medium">Fields</th>
                  <th className="px-4 py-3 font-medium">Cached At</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cachedForms.map((cf) => (
                  <tr key={cf.cacheKey}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {cf.title}{' '}
                      <span className="font-mono text-slate-500">
                        ({cf.formCode})
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      v{cf.versionNumber} ({cf.versionLabel})
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums">
                      {cf.fieldCount}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-500">
                      {new Date(cf.downloadedAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {cf.isLatestForForm ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                          <CloudDownload className="w-3.5 h-3.5" />
                          Latest
                        </span>
                      ) : (
                        'Pinned Archive'
                      )}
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
