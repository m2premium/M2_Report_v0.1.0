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
  const { effectiveRole, activeMembership } = usePlatform();
  const isSuperAdmin = effectiveRole === 'super_admin';

  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[40px] inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-700 rounded-lg px-2 -ml-2"
      >
        <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        <span>Back to Modules</span>
      </button>

      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-6 border-b border-slate-100">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {module.displayName}
            </h1>
            <p className="mt-2 text-sm sm:text-base text-slate-600 max-w-2xl">
              {module.description}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap shrink-0 ${
                module.status === 'operational'
                  ? 'text-emerald-700'
                  : 'text-slate-700'
              }`}
            >
              {module.status === 'operational' ? (
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Clock className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {module.status === 'operational'
                  ? 'Active'
                  : 'Foundation Ready'}
              </span>
            </span>
            {onOpenWorkspace && module.status === 'operational' ? (
              <button
                type="button"
                onClick={onOpenWorkspace}
                className="min-h-[40px] px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
              >
                Open Workspace
              </button>
            ) : null}
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 text-sm">
          <div>
            <dt className="text-slate-500 font-medium">Organization</dt>
            <dd className="mt-1 font-semibold text-slate-900">
              {activeMembership
                ? activeMembership.organizationName
                : 'Platform'}
            </dd>
          </div>

          {isSuperAdmin ? (
            <>
              <div>
                <dt className="text-slate-500 font-medium">Supported Platforms</dt>
                <dd className="mt-1 text-slate-900 capitalize">
                  {module.supportedPlatforms.join(' · ')}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">Version</dt>
                <dd className="mt-1 font-mono tabular-nums text-slate-900">
                  v{module.version}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">API Namespace</dt>
                <dd className="mt-1 font-mono text-slate-900">
                  {module.apiNamespace}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">Dependencies</dt>
                <dd className="mt-1 font-mono text-slate-900">
                  {module.dependencies.length > 0
                    ? module.dependencies.join(', ')
                    : 'None'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 font-medium">
                  Required Permissions
                </dt>
                <dd className="mt-1 font-mono text-slate-900">
                  {module.requiredPermissions.join(', ')}
                </dd>
              </div>
            </>
          ) : null}
        </dl>

        <div className="bg-slate-50 border border-slate-200 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-slate-900">
            Module Readiness
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {module.id === 'm2-core'
              ? 'Core authentication, multi-tenant organization isolation, role-based access control, and structured audit logging are active.'
              : module.status === 'operational'
                ? `${module.displayName} is active and integrated with organization permissions, storage, exports, and approval workflows.`
                : 'This module is registered in the authoritative platform registry with server-side tenant and permission boundaries established. Full workflow capabilities will be enabled in its dedicated release.'}
          </p>
        </div>
      </section>
    </div>
  );
}
