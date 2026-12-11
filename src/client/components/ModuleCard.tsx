import { ArrowRight, CheckCircle2, Clock } from 'lucide-react';
import type { ModuleDefinition } from '../../shared/registry/moduleRegistry.ts';

function formatStatusLabel(status: ModuleDefinition['status']): string {
  if (status === 'operational') {
    return 'Active';
  }
  if (status === 'foundation_ready') {
    return 'Foundation Ready';
  }
  return 'Disabled';
}

export function ModuleCard({
  module,
  showTechnicalDetails = false,
  onSelect,
}: {
  module: ModuleDefinition;
  showTechnicalDetails?: boolean;
  onSelect?: (module: ModuleDefinition) => void;
}) {
  const isOperational = module.status === 'operational';

  return (
    <article className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900">
            {module.displayName}
          </h3>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
              isOperational ? 'text-emerald-700' : 'text-slate-600'
            }`}
          >
            {isOperational ? (
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>{formatStatusLabel(module.status)}</span>
          </span>
        </div>

        <p className="mt-2 text-sm text-slate-600 leading-relaxed">
          {module.description}
        </p>

        {showTechnicalDetails ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
            <span>v{module.version}</span>
            <span aria-hidden="true">·</span>
            <span>{module.apiNamespace}</span>
            <span aria-hidden="true">·</span>
            <span>{module.lifecycleState}</span>
          </div>
        ) : null}
      </div>

      {onSelect ? (
        <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
          {showTechnicalDetails ? (
            <span className="text-xs text-slate-500">
              {module.supportedPlatforms.length} supported platforms
            </span>
          ) : (
            <span className="text-xs text-slate-500">Ready</span>
          )}
          <button
            type="button"
            onClick={() => onSelect(module)}
            className="min-h-[44px] sm:min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-blue-800 hover:text-blue-900 hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <span>Open</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </article>
  );
}
