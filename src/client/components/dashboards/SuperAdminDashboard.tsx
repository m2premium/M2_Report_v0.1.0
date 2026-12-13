import { ArrowRight } from 'lucide-react';
import type { SuperAdminDashboardData } from '../../../shared/types/reporting.ts';
import type { NavViewId } from '../../config/navigation.ts';
import { AnalysisChartCanvas } from '../AnalysisChartCanvas.tsx';

export function SuperAdminDashboard({
  data,
  onNavigate,
  showFooterPanels = true,
}: {
  data: SuperAdminDashboardData;
  onNavigate: (view: NavViewId) => void;
  showFooterPanels?: boolean;
}) {
  const kpiCards = [
    { label: 'Total Organizations', value: data.kpis.totalOrganizations, tone: 'text-slate-900' },
    { label: 'Active Organizations', value: data.kpis.activeOrganizations, tone: 'text-emerald-700' },
    { label: 'Pending Organizations', value: data.kpis.pendingOrganizations, tone: 'text-amber-700' },
    { label: 'Suspended Organizations', value: data.kpis.suspendedOrganizations, tone: 'text-red-700' },
    { label: 'Total Registered Users', value: data.kpis.totalUsers, tone: 'text-slate-900' },
    { label: 'Active Users', value: data.kpis.activeUsers, tone: 'text-blue-800' },
    { label: 'Validation Reports', value: data.kpis.totalValidationReports, tone: 'text-slate-900' },
    { label: 'Collect Submissions', value: data.kpis.totalCollectSubmissions, tone: 'text-slate-900' },
    { label: 'Analysis Reports', value: data.kpis.totalAnalysisReports, tone: 'text-slate-900' },
    { label: 'Pending Org Approvals', value: data.kpis.pendingOrganizationApprovals, tone: 'text-amber-700' },
    { label: 'Active Subscriptions', value: data.kpis.activeSubscriptions, tone: 'text-emerald-700' },
    { label: 'Pending Plan Approvals', value: data.kpis.pendingSubscriptionApprovals, tone: 'text-amber-700' },
  ];

  const chartList = [
    data.charts.organizationRegistrationTrends,
    data.charts.userRegistrationTrends,
    data.charts.moduleUsage,
    data.charts.submissionTrends,
    data.charts.validationActivity,
    data.charts.analysisActivity,
  ];

  return (
    <div className="space-y-6">
      {/* KPI Grid */}
      <section aria-label="Platform key metrics" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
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

      {/* Subscription Overview & Pending Organization Approvals */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">
              Subscription Status Overview
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('billing')}
              className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Billing
            </button>
          </div>
          <div className="p-5 flex-1">
            {data.subscriptionStatusOverview.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">
                No subscription records yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {data.subscriptionStatusOverview.map((row) => (
                  <li
                    key={row.status}
                    className="py-2.5 flex items-center justify-between gap-3"
                  >
                    <span className="font-medium text-slate-700">
                      {row.status.replace(/_/g, ' ')}
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {row.count.toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
            <h2 className="text-sm font-bold">
              Pending Organization Approvals
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('organizations')}
              className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              Manage Organizations
            </button>
          </div>
          {data.pendingApprovalsList.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">
              All registered organizations have been reviewed. No pending organization approvals.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                    <th className="py-2.5 px-4">Organization</th>
                    <th className="py-2.5 px-4">UID / Code</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Registered</th>
                    <th className="py-2.5 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.pendingApprovalsList.map((org) => (
                    <tr key={org.id} className="hover:bg-slate-50/60">
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {org.name}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {org.orgUid || org.code}
                      </td>
                      <td className="py-2.5 px-4 capitalize text-slate-600">
                        {org.organizationType}
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                        {new Date(org.registeredAt).toLocaleDateString()}
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onNavigate('organizations')}
                          className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap cursor-pointer"
                        >
                          Review
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Interactive Platform Charts */}
      <section aria-label="Platform analytics charts" className="grid grid-cols-1 lg:grid-cols-2 gap-5">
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

      {/* Quick Shortcuts & Recent Platform Activity */}
      {showFooterPanels ? (
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5">
              <h2 className="text-sm font-bold">
                Quick Navigation
              </h2>
            </div>
            <div className="p-5 space-y-2">
              {data.shortcuts.map((shortcut) => (
                <button
                  key={shortcut.id}
                  type="button"
                  onClick={() => onNavigate(shortcut.targetView as NavViewId)}
                  className="w-full text-left p-3 rounded-lg flex items-center justify-between gap-3 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold truncate">
                      {shortcut.label}
                    </p>
                    <p className="text-xs opacity-85 truncate mt-0.5">
                      {shortcut.description}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="m2-gradient-section-header px-5 py-3.5 flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold">
                Recent Platform Activities
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('audit')}
                className="px-2.5 py-1 text-xs font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                View Audit Trail
              </button>
            </div>
            {data.recentActivities.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No platform activities recorded in the selected date range.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 text-xs">
                {data.recentActivities.map((item) => (
                  <li
                    key={item.id}
                    className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-mono font-medium text-slate-900 truncate">
                        {item.action}
                      </p>
                      <p className="text-slate-500 truncate">
                        {item.actorLabel}
                        {item.organizationName ? ` · ${item.organizationName}` : ''}
                        {' · '}
                        {item.summary}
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
      ) : null}
    </div>
  );
}
