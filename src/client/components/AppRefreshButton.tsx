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
          className="m2-splash-shell fixed inset-0 z-[100] flex flex-col items-center justify-center px-6 py-10 overflow-hidden"
        >
          <div className="relative z-10 flex flex-col items-center text-center max-w-md w-full m2-splash-enter">
            <div
              className="relative mb-7 w-20 h-20 rounded-[1.5rem] flex items-center justify-center border border-white/25"
              style={{
                backgroundImage: 'var(--m2-grad-primary)',
                backgroundColor: 'var(--m2-accent, #2563EB)',
                boxShadow:
                  '0 18px 46px -12px var(--m2-accent-glow, rgba(37, 99, 235, 0.6)), inset 0 1px 0 rgba(255,255,255,0.35)',
              }}
            >
              <span
                className="text-3xl font-extrabold tracking-tight leading-none select-none"
                style={{ color: 'var(--m2-btn-text, #FFFFFF)' }}
              >
                M2
              </span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight mb-2">
              <span className="m2-splash-title-primary">Refreshing </span>
              <span className="m2-splash-title-accent">M2 Report</span>
            </h2>
            <p className="text-sm m2-splash-subtitle mb-7">
              Loading latest app state and subscription status.
            </p>
            <div
              aria-hidden="true"
              className="relative w-52 h-[3px] rounded-full overflow-hidden m2-splash-track"
            >
              <div className="m2-splash-bar h-full rounded-full" />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
