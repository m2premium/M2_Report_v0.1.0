import { ArrowLeft, CheckCircle2, Clock } from 'lucide-react';
import type { ModuleDefinition } from '../../shared/registry/moduleRegistry.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

export function ModuleWorkspaceView({
  module,
  onBack,
  onOpenWorkspace,
}: {
  module: ModuleDefinition;
  onBack: () => void;
  onOpenWorkspace?: () => void;
}) {
  const { activeMembership } = usePlatform();

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[40px] inline-flex items-center gap-2 text-sm font-semibold rounded-lg px-3.5 py-2"
      >
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        <span>Back to Modules</span>
      </button>

      <section className="m2-blue-card bg-white border-[1.5px] rounded-2xl overflow-hidden space-y-6">
        <header className="m2-gradient-header border-b-[1.5px] border-[#1677D2] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              {module.displayName}
            </h1>
            <p className="mt-1.5 text-xs sm:text-sm max-w-2xl">
              {module.description}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span
              data-header-badge="true"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F58A8] border border-[#1677D2] text-xs font-semibold text-white whitespace-nowrap shrink-0"
            >
              {module.status === 'operational' ? (
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Clock className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {module.status === 'operational'
                  ? 'Active'
                  : 'Preparing'}
              </span>
            </span>
            {onOpenWorkspace && module.status === 'operational' ? (
              <button
                type="button"
                onClick={onOpenWorkspace}
                className="min-h-[40px] px-4 py-2 text-sm font-semibold rounded-lg transition-colors"
              >
                Open Workspace
              </button>
            ) : null}
          </div>
        </header>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-sm px-6 sm:px-8 pb-6 sm:pb-8">
          <div>
            <dt className="text-slate-500 font-medium">Organization</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {activeMembership
                ? activeMembership.organizationName
                : 'Platform'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500 font-medium">Workspace Status</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {module.status === 'operational' ? 'Active' : 'Preparing'}
            </dd>
          </div>
        </dl>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 mx-6 sm:mx-8 mb-6 sm:mb-8">
          <h2 className="text-sm font-semibold text-slate-900">
            Workspace Summary
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {module.id === 'm2-core'
              ? 'Account access, organization management, and security controls are active.'
              : module.status === 'operational'
                ? `${module.displayName} is active and ready for daily work.`
                : 'This workspace is being prepared for your organization.'}
          </p>
        </div>
      </section>
    </div>
  );
}
