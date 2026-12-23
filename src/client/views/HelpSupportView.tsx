import {
  ArrowRight,
  BarChart3,
  BookOpen,
  ClipboardList,
  FileText,
  HelpCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { isModuleVisibleForRole } from '../../shared/registry/moduleRegistry.ts';
import type { GranularPermissionCode } from '../../shared/types/tenant.ts';
import { getRoleDisplayLabel, type NavViewId } from '../config/navigation.ts';
import { usePlatform } from '../context/PlatformContext.tsx';

interface GuideTopic {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly targetView: NavViewId;
  readonly steps: readonly string[];
  readonly icon: typeof ShieldCheck;
  readonly roles?: readonly ('super_admin' | 'org_admin' | 'org_user')[];
}

const GUIDE_TOPICS: readonly GuideTopic[] = [
  {
    id: 'validation',
    title: 'M2 Validation Workflow',
    summary:
      'Upload Excel workbooks, map required columns, run bank account verification, and resolve row errors.',
    targetView: 'validation',
    icon: ShieldCheck,
    steps: [
      'Open M2 Validation from the left navigation sidebar.',
      'Upload your workbook (.xlsx or .csv) and confirm column mappings.',
      'Review valid, pending, and failed verification records in the interactive correction grid.',
      'Export verified outputs or submit batches into the organization approval workflow.',
    ],
  },
  {
    id: 'collect',
    title: 'M2 Collect & Offline Data Capture',
    summary:
      'Access assigned forms, capture field entries online or offline, stage attachments, and submit for approval.',
    targetView: 'collect',
    icon: ClipboardList,
    steps: [
      'Open M2 Collect and select an active form assigned to your account.',
      'Complete root fields and nested repeatable sections; drafts save automatically in local storage when offline.',
      'Use Geo-Biometric or GPS capture where required by form policy.',
      'Synchronize queued entries automatically upon reconnection or manually from Synchronization.',
    ],
  },
  {
    id: 'analysis',
    title: 'M2 Analysis & Dynamic Pivots',
    summary:
      'Query validated datasets or Collect forms with multi-field filters, pivot aggregations, and visual charts.',
    targetView: 'analysis',
    icon: BarChart3,
    steps: [
      'Select an authorized dataset from M2 Collect or M2 Validation.',
      'Configure row dimensions, column pivots, summary metrics, and multi-field filters.',
      'Inspect statistical summaries and interactive visualizations.',
      'Save analyses or export formatted outputs to Excel, CSV, or PDF.',
    ],
  },
  {
    id: 'reports',
    title: 'Unified Reports & Exports',
    summary:
      'Run date-filtered reports across validation, collection, approvals, analysis, and synchronization.',
    targetView: 'reports',
    icon: FileText,
    steps: [
      'Open Reports and select a report category permitted for your role.',
      'Apply date range presets (Today, Last 7 days, Last 30 days, Custom) and entity filters.',
      'Save recurring report definitions or export directly to Excel, CSV, or formatted PDF.',
    ],
  },
  {
    id: 'sync',
    title: 'Offline Synchronization & Background Jobs',
    summary:
      'Monitor queued offline submissions, resolve version conflicts, and track background export/report jobs.',
    targetView: 'sync_jobs',
    icon: RefreshCw,
    roles: ['super_admin'],
    steps: [
      'Inspect pending offline drafts and server sync logs in Synchronization.',
      'Resolve any items flagged as CONFLICT or REQUIRES_REVIEW by choosing the latest form or keeping local values.',
      'Track long-running report or export background jobs and retry failed executions if needed.',
    ],
  },
  {
    id: 'profile',
    title: 'Personnel Credentials, UID & Security',
    summary:
      'View your assigned UID, update personal profile details, manage encrypted bank details, and rotate passwords.',
    targetView: 'personnel',
    icon: UserCheck,
    steps: [
      'Open User Profile to inspect your read-only Registry, assigned -M2 UID, and profile completion progress.',
      'Use Section B (Modification) to update phone, department, qualifications, emergency contact, or avatar.',
      'Use Section C (Financial / Bank) to maintain encrypted account details.',
      'Use Settings or Section D (Security) to update your password or revoke older sign-in sessions.',
    ],
  },
];

export default function HelpSupportView({
  onNavigate,
}: {
  onNavigate: (view: NavViewId) => void;
}) {
  const {
    apiClient,
    principal,
    effectiveRole,
    activeOrganizationId,
    activeMembership,
    modules,
  } = usePlatform();

  const [query, setQuery] = useState('');
  const [grantedPermissions, setGrantedPermissions] = useState<
    GranularPermissionCode[]
  >([]);

  useEffect(() => {
    if (!activeOrganizationId) {
      setGrantedPermissions([]);
      return;
    }
    let active = true;
    apiClient
      .get<{ grantedPermissions: GranularPermissionCode[] }>(
        '/org/users/me/permissions',
      )
      .then((res) => {
        if (active) {
          setGrantedPermissions(res.data.grantedPermissions);
        }
      })
      .catch(() => {
        if (active) setGrantedPermissions([]);
      });
    return () => {
      active = false;
    };
  }, [apiClient, activeOrganizationId]);

  const authorizedModuleIds = useMemo(() => {
    return new Set(
      modules
        .filter(
          (m) =>
            isModuleVisibleForRole(m.id, effectiveRole) &&
            (effectiveRole !== 'org_user' || m.authorized !== false),
        )
        .map((m) => m.id),
    );
  }, [modules, effectiveRole]);

  const filteredTopics = useMemo(() => {
    const q = query.trim().toLowerCase();
    return GUIDE_TOPICS.filter((topic) => {
      if (topic.roles && !topic.roles.includes(effectiveRole)) {
        return false;
      }
      if (effectiveRole === 'org_user') {
        if (topic.id === 'validation' && !authorizedModuleIds.has('m2-validation'))
          return false;
        if (topic.id === 'collect' && !authorizedModuleIds.has('m2-collect'))
          return false;
        if (topic.id === 'analysis' && !authorizedModuleIds.has('m2-analysis'))
          return false;
        if (topic.id === 'reports' && !authorizedModuleIds.has('m2-reporting'))
          return false;
      }
      if (!q) return true;
      return (
        topic.title.toLowerCase().includes(q) ||
        topic.summary.toLowerCase().includes(q) ||
        topic.steps.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [query, effectiveRole, authorizedModuleIds]);

  return (
    <div className="space-y-6">
      <header className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Help &amp; Support
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Operational workflows, module documentation, and role access reference for M2 Report.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Search help topics"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search workflows or modules..."
            className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-sm text-slate-900 bg-white border border-blue-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-300"
          />
        </div>
      </header>

      {/* Current Role & Access Scope Summary */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold text-blue-800">
            <HelpCircle className="w-4 h-4" aria-hidden="true" />
            <span>Your Current Access Scope</span>
          </div>
          <p className="text-sm font-bold text-slate-900">
            {getRoleDisplayLabel(effectiveRole)}
            {activeMembership
              ? ` · ${activeMembership.organizationName} (${activeMembership.organizationCode})`
              : ''}
          </p>
          <p className="text-xs text-slate-600">
            Signed in as {principal?.displayName || principal?.email}
            {principal?.assignedUid ? ` (${principal.assignedUid})` : ''}
            {grantedPermissions.length > 0
              ? ` · ${grantedPermissions.length} active organization permission(s)`
              : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-role-plain="true"
            onClick={() => onNavigate('overview')}
            className="min-h-[38px] px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
          >
            Back to Dashboard
          </button>
          <button
            type="button"
            data-role-plain="true"
            onClick={() => onNavigate('settings')}
            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
          >
            Account &amp; Security Settings
          </button>
        </div>
      </section>

      {/* Operational Guides Grid */}
      <section aria-label="Module documentation" className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {filteredTopics.length === 0 ? (
          <div className="md:col-span-2 bg-white border border-slate-200 rounded-xl p-6 text-center text-sm text-slate-600">
            No help topics matched &ldquo;{query}&rdquo;. Clear the search filter to browse all guides.
          </div>
        ) : (
          filteredTopics.map((topic) => {
            const Icon = topic.icon;
            return (
              <article
                key={topic.id}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-blue-800 flex items-center justify-center shrink-0">
                        <Icon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <h2 className="text-base font-semibold text-slate-900">
                        {topic.title}
                      </h2>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {topic.summary}
                  </p>
                  <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-700 pt-1">
                    {topic.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                    <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    Operational Guide
                  </span>
                  <button
                    type="button"
                    data-role-plain="true"
                    onClick={() => onNavigate(topic.targetView)}
                    className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-blue-800 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Open Module</span>
                    <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}
