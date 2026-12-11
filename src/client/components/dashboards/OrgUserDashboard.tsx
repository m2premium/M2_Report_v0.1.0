import { ArrowRight } from 'lucide-react';
import type { OrgUserDashboardData } from '../../../shared/types/reporting.ts';
import type { NavViewId } from '../../config/navigation.ts';
import { AnalysisChartCanvas } from '../AnalysisChartCanvas.tsx';

export function OrgUserDashboard({
  data,
  onNavigate,
}: {
  data: OrgUserDashboardData;
  onNavigate: (view: NavViewId) => void;
}) {
  const kpiCards = [
    { label: 'My Total Tasks', value: data.kpis.myTotalTasks, tone: 'text-slate-900' },
    { label: 'My Validation Reports', value: data.kpis.myValidationReports, tone: 'text-amber-800' },
    { label: 'Available Collect Forms', value: data.kpis.myCollectForms, tone: 'text-slate-900' },
    { label: 'My Collect Submissions', value: data.kpis.myCollectSubmissions, tone: 'text-slate-900' },
    { label: 'My Analysis Reports', value: data.kpis.myAnalysisReports, tone: 'text-slate-900' },
    { label: 'Pending Approvals', value: data.kpis.myPendingApprovals, tone: 'text-amber-700' },
    { label: 'Approved Submissions', value: data.kpis.myApprovedSubmissions, tone: 'text-emerald-700' },
    { label: 'Rejected Submissions', value: data.kpis.myRejectedSubmissions, tone: 'text-red-700' },
    { label: 'Pending Syncs', value: data.kpis.myPendingSyncCount, tone: 'text-amber-700' },
    { label: 'Failed Syncs', value: data.kpis.myFailedSyncCount, tone: 'text-red-700' },
  ];

  const chartList = [
    data.charts.mySubmissionTrends,
    data.charts.myValidationStatus,
    data.charts.myCollectActivity,
    data.charts.myAnalysisActivity,
  ];

  return (
    <div className="space-y-6">
      {/* Personal Workspace Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-500">
            Personal Activity Scope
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
            <span>Showing only records and submissions assigned to your account</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('reports')}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          Open My Reports
        </button>
      </section>

      {/* Personal KPI Grid */}
      <section aria-label="My personal metrics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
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

      {/* Personal Charts */}
      <section aria-label="My activity charts" className="grid grid-cols-1 lg:grid-cols-2 gap-5">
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

      {/* Shortcuts & Recent Personal Activity */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 pb-2 border-b border-slate-100">
            Authorized Shortcuts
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
              My Recent Activities
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('activity')}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              My Sessions & Log
            </button>
          </div>
          {data.recentActivities.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">
              No personal activity recorded yet in the selected date range.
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
                    <p className="text-slate-500 truncate">{item.summary}</p>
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
