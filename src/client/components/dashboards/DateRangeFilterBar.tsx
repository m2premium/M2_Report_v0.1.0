import { RefreshCw } from 'lucide-react';
import type {
  DateRangePreset,
  ReportingModuleFilter,
  ResolvedDateRange,
  SuperAdminOrganizationFilterOption,
} from '../../../shared/types/reporting.ts';

const PRESET_OPTIONS: readonly { id: DateRangePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'last_7_days', label: 'Last 7 days' },
  { id: 'last_30_days', label: 'Last 30 days' },
  { id: 'this_month', label: 'This month' },
  { id: 'previous_month', label: 'Previous month' },
  { id: 'custom', label: 'Custom' },
];

const MODULE_OPTIONS: readonly { id: ReportingModuleFilter; label: string }[] = [
  { id: 'all', label: 'All Modules' },
  { id: 'm2-validation', label: 'M2 Validation' },
  { id: 'm2-collect', label: 'M2 Collect' },
  { id: 'm2-analysis', label: 'M2 Analysis' },
  { id: 'm2-approval', label: 'M2 Approval' },
];

export interface DashboardFilterState {
  preset: DateRangePreset;
  fromDate: string;
  toDate: string;
  organizationId: string;
  module: ReportingModuleFilter;
}

export function DateRangeFilterBar({
  filters,
  onChange,
  onRefresh,
  loading,
  resolvedRange,
  cached,
  organizationOptions,
  showOrganizationFilter,
}: {
  filters: DashboardFilterState;
  onChange: (next: DashboardFilterState) => void;
  onRefresh: () => void;
  loading: boolean;
  resolvedRange?: ResolvedDateRange | null;
  cached?: boolean;
  organizationOptions?: readonly SuperAdminOrganizationFilterOption[];
  showOrganizationFilter?: boolean;
}) {
  return (
    <section
      aria-label="Dashboard filters"
      className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Date range presets"
        >
          {PRESET_OPTIONS.map((opt) => {
            const active = filters.preset === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-role-plain="true"
                onClick={() => onChange({ ...filters, preset: opt.id })}
                className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {showOrganizationFilter && organizationOptions ? (
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <span className="sr-only">Filter by organization</span>
              <select
                aria-label="Filter by organization"
                value={filters.organizationId}
                onChange={(e) =>
                  onChange({ ...filters, organizationId: e.target.value })
                }
                className="min-h-[36px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
              >
                <option value="all">All Organizations</option>
                {organizationOptions.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.code})
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <label className="flex items-center gap-2 text-xs text-slate-600">
            <span className="sr-only">Filter by module</span>
            <select
              aria-label="Filter by module"
              value={filters.module}
              onChange={(e) =>
                onChange({
                  ...filters,
                  module: e.target.value as ReportingModuleFilter,
                })
              }
              className="min-h-[36px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900"
            >
              {MODULE_OPTIONS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="min-h-[36px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {filters.preset === 'custom' ? (
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-xs">
          <label className="flex items-center gap-2 text-slate-600">
            <span>From</span>
            <input
              type="date"
              value={filters.fromDate}
              onChange={(e) =>
                onChange({ ...filters, fromDate: e.target.value })
              }
              className="min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-lg font-mono text-slate-900"
            />
          </label>
          <label className="flex items-center gap-2 text-slate-600">
            <span>To</span>
            <input
              type="date"
              value={filters.toDate}
              onChange={(e) => onChange({ ...filters, toDate: e.target.value })}
              className="min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-lg font-mono text-slate-900"
            />
          </label>
        </div>
      ) : null}

      {resolvedRange ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 pt-1 border-t border-slate-100">
          <span>Active window: {resolvedRange.label}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{resolvedRange.timezone}</span>
          {cached ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Cached view</span>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
