import { ArrowRight } from 'lucide-react';
import type { OrgAdminDashboardData } from '../../../shared/types/reporting.ts';
import type { NavViewId } from '../../config/navigation.ts';
import { AnalysisChartCanvas } from '../AnalysisChartCanvas.tsx';

export function OrgAdminDashboard({
  data,
  onNavigate,
}: {
  data: OrgAdminDashboardData;
  onNavigate: (view: NavViewId) => void;
}) {
  const kpiCards = [
    { label: 'Total Users', value: data.kpis.totalUsers, tone: 'text-slate-900' },
    { label: 'Active Users', value: data.kpis.activeUsers, tone: 'text-purple-800' },
    { label: 'Validation Tasks', value: data.kpis.totalValidationTasks, tone: 'text-slate-900' },
    { label: 'Validation Reports', value: data.kpis.totalValidationReports, tone: 'text-slate-900' },
    { label: 'Collect Forms', value: data.kpis.totalCollectForms, tone: 'text-slate-900' },
    { label: 'Collect Submissions', value: data.kpis.totalCollectSubmissions, tone: 'text-slate-900' },
    { label: 'Analysis Reports', value: data.kpis.totalAnalysisReports, tone: 'text-slate-900' },
    { label: 'Pending Approvals', value: data.kpis.pendingApprovalsCount, tone: 'text-amber-700' },
    { label: 'Approved Submissions', value: data.kpis.approvedSubmissionsCount, tone: 'text-emerald-700' },
    { label: 'Rejected Submissions', value: data.kpis.rejectedSubmissionsCount, tone: 'text-red-700' },
    { label: 'Pending Syncs', value: data.kpis.pendingSynchronizationsCount, tone: 'text-amber-700' },
    { label: 'Failed Syncs', value: data.kpis.failedSynchronizationsCount, tone: 'text-red-700' },
  ];

  const chartList = [
    data.charts.submissionTrends,
    data.charts.validationSuccessFailure,
    data.charts.collectFormUsage,
    data.charts.userActivity,
    data.charts.approvalTrends,
    data.charts.analysisReportGeneration,
  ];

  return (
    <div className="space-y-6">
      {/* Organization Identity Strip */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-500">
            Organization Workspace
            {data.organization.orgUid ? ` · ${data.organization.orgUid}` : ` · ${data.organization.code}`}
          </p>
          <h2 className="text-lg font-bold text-slate-900">
            {data.organization.name}
          </h2>
          <p className="text-xs text-slate-600">
            <span
              className={
                data.organization.status === 'ACTIVE'
                  ? 'font-semibold text-emerald-700'
                  : 'font-semibold text-amber-700'
              }
            >
              {data.organization.status}
            </span>
            <span aria-hidden="true"> · </span>
            <span className="capitalize">{data.organization.organizationType}</span>
            <span aria-hidden="true"> · </span>
            <span>
              Plan: {data.organization.subscriptionTier} (
              {data.organization.subscriptionStatus.replace(/_/g, ' ')})
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap cursor-pointer"
          >
            Open Unified Reports
          </button>
          <button
            type="button"
            onClick={() => onNavigate('subscription')}
            className="min-h-[40px] px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap cursor-pointer"
          >
            Subscription
          </button>
        </div>
      </section>

      {/* Organization KPI Grid */}
      <section aria-label="Organization metrics" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        {kpiCards.map((item) => (
          <div
            key={item.label}
            className="bg-white border border-slate-200 rounded-xl p-4"
          >
            <p className="text-xs font-medium text-slate-500 truncate">{item.label}</p>
            <p className={`mt-2 text-2xl font-bold font-mono tabular-nums ${item.tone}`}>
              {item.value.toLocaleString()}
            </p>
          </div>
        ))}
      </section>

      {/* Organization Charts */}
      <section aria-label="Organization analytics charts" className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {chartList.map((chart) => (
          <div
            key={chart.id}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-2"
          >
            <p className="text-xs text-slate-500">{chart.subtitle}</p>
            <AnalysisChartCanvas
              projection={chart.projection}
              showLegend={true}
              showDataLabels={false}
            />
          </div>
        ))}
      </section>

      {/* Shortcuts & Recent Organization Activity */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 pb-2 border-b border-slate-100">
            Team Admin Shortcuts
          </h2>
          <div className="space-y-2">
            {data.shortcuts.map((shortcut) => (
              <button
                key={shortcut.id}
                type="button"
                onClick={() => onNavigate(shortcut.targetView as NavViewId)}
                className="w-full text-left p-3 rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-slate-100 flex items-center justify-between gap-3 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {shortcut.label}
                  </p>
                  <p className="text-xs text-slate-500 truncate mt-0.5">
                    {shortcut.description}
                  </p>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Recent Organization Activities
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              View Activity Log
            </button>
          </div>
          {data.recentActivities.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">
              No organization activities recorded in the selected date range.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {data.recentActivities.map((item) => (
                <li
                  key={item.id}
                  className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium text-slate-900 capitalize truncate">
                      {item.action.replace(/[._]/g, ' ')}
                    </p>
                    <p className="text-slate-500 truncate">
                      {item.actorLabel} · {item.summary}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {new Date(item.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
