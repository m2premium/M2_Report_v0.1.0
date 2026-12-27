import { RefreshCw } from 'lucide-react';
import { useState } from 'react';

export function AppRefreshButton({
  label = 'Refresh App',
  onBeforeReload,
  className,
}: {
  label?: string;
  onBeforeReload?: () => void;
  className?: string;
}) {
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      onBeforeReload?.();
    } catch {
      // Proceed with reload even if pre-reload callback fails.
    }
    window.setTimeout(() => {
      window.location.reload();
    }, 350);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleRefresh}
        disabled={refreshing}
        aria-label="Refresh app and show loading screen"
        className={
          className ??
          'inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border-[1.5px] border-black bg-white hover:bg-slate-50 px-3.5 py-1.5 text-xs font-bold text-slate-900 shadow-[0_2px_4px_rgba(0,0,0,0.45)] transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0'
        }
      >
        <RefreshCw
          className={`h-3.5 w-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`}
          aria-hidden="true"
        />
        <span>{refreshing ? 'Refreshing...' : label}</span>
      </button>

      {refreshing ? (
        <div
          role="status"
          aria-live="assertive"
          className="fixed inset-0 z-[100] bg-[var(--m2-bg-app,#f1f5f9)] text-[var(--m2-text-primary,#0f172a)] flex flex-col items-center justify-center p-6"
        >
          <div className="w-full max-w-sm rounded-2xl border-[1.5px] border-black bg-white p-6 text-center shadow-[0_8px_24px_rgba(0,0,0,0.2)] space-y-3">
            <div className="mx-auto w-12 h-12 rounded-2xl bg-[#0B2E59] text-white flex items-center justify-center border border-black">
              <RefreshCw className="w-6 h-6 animate-spin" aria-hidden="true" />
            </div>
            <h2 className="text-base font-bold text-slate-900">
              Refreshing M2 Report...
            </h2>
            <p className="text-xs text-slate-600">
              Loading latest app state and subscription status.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
