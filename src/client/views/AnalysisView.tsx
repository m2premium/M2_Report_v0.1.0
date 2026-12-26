import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FileSpreadsheet,
  Filter,
  History,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  SlidersHorizontal,
  Table2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AnalysisAggregationMethod,
  AnalysisChartConfig,
  AnalysisChartType,
  AnalysisDashboardSummary,
  AnalysisDataSourceSchema,
  AnalysisDataSourceSummary,
  AnalysisExecutionResult,
  AnalysisFieldDefinition,
  AnalysisFilterConfig,
  AnalysisFilterOperator,
  AnalysisFilterRule,
  AnalysisPivotConfig,
  AnalysisRunHistoryRecord,
  AnalysisSourceType,
  AnalysisTimeGranularity,
  AnalysisValueIndicator,
  SavedAnalysisRecord,
  SavedAnalysisScope,
} from '../../shared/types/analysis.ts';
import type { PaginatedResult } from '../../shared/types/common.ts';
import type { ExportJobRecord } from '../../shared/types/tenant.ts';
import { AnalysisChartCanvas } from '../components/AnalysisChartCanvas.tsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';
import { useBackHandler } from '../lib/backNavigation.ts';

type AnalysisTab = 'dashboard' | 'workspace' | 'saved' | 'history' | 'exports';

const SOURCE_TYPE_LABELS: Record<AnalysisSourceType, string> = {
  collect_form: 'M2 Collect',
  approved_submissions: 'Approved Submissions',
  validation_job: 'M2 Validation',
  stored_excel: 'Excel (.xlsx)',
  stored_csv: 'CSV (.csv)',
  saved_analysis: 'Saved Analysis',
};

const AGGREGATIONS: readonly {
  value: AnalysisAggregationMethod;
  label: string;
  numericOnly: boolean;
}[] = [
  { value: 'COUNT', label: 'COUNT', numericOnly: false },
  { value: 'SUM', label: 'SUM (Numeric)', numericOnly: true },
  { value: 'AVERAGE', label: 'AVERAGE (Numeric)', numericOnly: true },
  { value: 'MINIMUM', label: 'MINIMUM (Numeric)', numericOnly: true },
  { value: 'MAXIMUM', label: 'MAXIMUM (Numeric)', numericOnly: true },
  { value: 'DISTINCT_COUNT', label: 'DISTINCT COUNT', numericOnly: false },
  { value: 'PERCENTAGE', label: 'PERCENTAGE (%)', numericOnly: false },
];

const CHART_TYPES: readonly { value: AnalysisChartType; label: string }[] = [
  { value: 'bar', label: 'Bar' },
  { value: 'horizontal_bar', label: 'Horizontal Bar' },
  { value: 'line', label: 'Line' },
  { value: 'pie', label: 'Pie' },
  { value: 'doughnut', label: 'Doughnut' },
  { value: 'area', label: 'Area' },
  { value: 'stacked_bar', label: 'Stacked Bar' },
  { value: 'grouped_bar', label: 'Grouped Bar' },
];

const FILTER_OPERATORS: readonly {
  value: AnalysisFilterOperator;
  label: string;
}[] = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Not equals' },
  { value: 'contains', label: 'Contains' },
  { value: 'in', label: 'In list (comma separated)' },
  { value: 'gte', label: 'Greater or equal (>=)' },
  { value: 'lte', label: 'Less or equal (<=)' },
  { value: 'between', label: 'Between' },
  { value: 'not_null', label: 'Is present' },
  { value: 'is_null', label: 'Is blank' },
];

const DEFAULT_PIVOT_CONFIG: AnalysisPivotConfig = {
  rows: [],
  columns: [],
  values: [
    {
      id: 'ind_count',
      fieldKey: '*',
      label: 'Record Count',
      aggregation: 'COUNT',
    },
  ],
  timeSeries: null,
  includeTotals: true,
  sortBy: null,
};

const DEFAULT_FILTER_CONFIG: AnalysisFilterConfig = {
  approvedOnly: false,
  dateRange: null,
  rules: [],
};

const DEFAULT_CHART_CONFIG: AnalysisChartConfig = {
  chartType: 'bar',
  title: 'Analysis Visualization',
  indicatorIds: [],
  showLegend: true,
  showDataLabels: false,
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString();
}

function formatMetricCell(val: number | null | undefined, agg: AnalysisAggregationMethod): string {
  if (val === null || val === undefined) return '—';
  if (agg === 'PERCENTAGE') {
    return `${val.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  }
  return val.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function makeClientId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

export default function AnalysisView() {
  const { apiClient, activeOrganizationId, effectiveRole, permissions } =
    usePlatform();

  const isAdmin =
    effectiveRole === 'super_admin' || effectiveRole === 'org_admin';
  const canCreateAnalysis =
    isAdmin || permissions.includes('module:analysis:access');
  const canEditAnyAnalysis = isAdmin;
  const canDeleteAnyAnalysis = isAdmin;
  const canApproveAnalysis = isAdmin;
  const canExportAnalysis =
    isAdmin || permissions.includes('org:exports:create');

  const [activeTab, setActiveTab] = useState<AnalysisTab>('dashboard');
  useBackHandler(activeTab !== 'dashboard', () => setActiveTab('dashboard'));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Dashboard & Global Listings
  const [dashboard, setDashboard] = useState<AnalysisDashboardSummary | null>(
    null,
  );
  const [sources, setSources] = useState<AnalysisDataSourceSummary[]>([]);
  const [savedPage, setSavedPage] =
    useState<PaginatedResult<SavedAnalysisRecord> | null>(null);
  const [runsPage, setRunsPage] =
    useState<PaginatedResult<AnalysisRunHistoryRecord> | null>(null);
  const [exportsPage, setExportsPage] =
    useState<PaginatedResult<ExportJobRecord> | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(true);

  // Filters on lists
  const [sourceTypeFilter, setSourceTypeFilter] = useState<
    AnalysisSourceType | 'all'
  >('all');
  const [sourceSearch, setSourceSearch] = useState('');
  const [savedScopeFilter, setSavedScopeFilter] = useState<
    'all' | SavedAnalysisScope
  >('all');
  const [savedSearch, setSavedSearch] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Active Workspace Builder State
  const [selectedSourceKey, setSelectedSourceKey] = useState<string>('');
  const [schema, setSchema] = useState<AnalysisDataSourceSchema | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [showSchemaPreview, setShowSchemaPreview] = useState(false);

  const [pivotConfig, setPivotConfig] =
    useState<AnalysisPivotConfig>(DEFAULT_PIVOT_CONFIG);
  const [filterConfig, setFilterConfig] =
    useState<AnalysisFilterConfig>(DEFAULT_FILTER_CONFIG);
  const [chartConfig, setChartConfig] =
    useState<AnalysisChartConfig>(DEFAULT_CHART_CONFIG);
  const [loadedSavedAnalysis, setLoadedSavedAnalysis] =
    useState<SavedAnalysisRecord | null>(null);

  const [pivotPage, setPivotPage] = useState(1);
  const [pivotPageSize, setPivotPageSize] = useState(50);
  const [executing, setExecuting] = useState(false);
  const [pollingRunId, setPollingRunId] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisExecutionResult | null>(null);

  // Save & Export form state
  const [saveTitle, setSaveTitle] = useState('');
  const [saveDescription, setSaveDescription] = useState('');
  const [saveScope, setSaveScope] = useState<SavedAnalysisScope>('private');
  const [saving, setSaving] = useState(false);

  const [exportFormat, setExportFormat] = useState<'xlsx' | 'csv' | 'pdf'>(
    'xlsx',
  );
  const [exportTitle, setExportTitle] = useState('M2 Analysis Pivot Report');
  const [exportOrientation, setExportOrientation] = useState<
    'portrait' | 'landscape'
  >('landscape');
  const [exportSubtitle, setExportSubtitle] = useState('');
  const [exporting, setExporting] = useState(false);
  const [lastExportJob, setLastExportJob] = useState<ExportJobRecord | null>(
    null,
  );

  const loadOverviewAndSources = useCallback(async () => {
    if (!activeOrganizationId) {
      setLoadingDashboard(false);
      return;
    }
    setError(null);
    try {
      const [dashRes, srcRes, savedRes, runsRes, expRes] = await Promise.all([
        apiClient.get<AnalysisDashboardSummary>('/analysis/dashboard'),
        apiClient.get<{ items: AnalysisDataSourceSummary[] }>(
          '/analysis/sources',
        ),
        apiClient.get<PaginatedResult<SavedAnalysisRecord>>(
          `/analysis/saved?page=1&limit=25${savedScopeFilter !== 'all' ? `&scope=${savedScopeFilter}` : ''}`,
        ),
        apiClient.get<PaginatedResult<AnalysisRunHistoryRecord>>(
          '/analysis/runs?page=1&limit=25',
        ),
        apiClient.get<PaginatedResult<ExportJobRecord>>(
          '/analysis/exports?page=1&limit=20',
        ),
      ]);
      setDashboard(dashRes.data);
      setSources(srcRes.data.items);
      setSavedPage(savedRes.data);
      setRunsPage(runsRes.data);
      setExportsPage(expRes.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load M2 Analysis workspace.',
      );
    } finally {
      setLoadingDashboard(false);
    }
  }, [activeOrganizationId, apiClient, savedScopeFilter]);

  useEffect(() => {
    setLoadingDashboard(true);
    void loadOverviewAndSources();
  }, [loadOverviewAndSources]);

  // Poll queued/running background analysis runs
  useEffect(() => {
    if (!pollingRunId || !activeOrganizationId) return;
    const timer = setInterval(() => {
      void apiClient
        .get<{
          record: AnalysisRunHistoryRecord;
          resultSnapshot: AnalysisExecutionResult | null;
        }>(`/analysis/runs/${pollingRunId}`)
        .then((res) => {
          const st = res.data.record.status;
          if (st === 'COMPLETED' && res.data.resultSnapshot) {
            setResult(res.data.resultSnapshot);
            setPollingRunId(null);
            setExecuting(false);
            setNotice(
              `Background run "${res.data.record.runCode}" completed in ${res.data.record.executionMs} ms.`,
            );
            void loadOverviewAndSources();
          } else if (st === 'FAILED') {
            setPollingRunId(null);
            setExecuting(false);
            setError(
              res.data.record.errorMessage ||
                'Background analysis run failed.',
            );
            void loadOverviewAndSources();
          }
        })
        .catch(() => undefined);
    }, 1500);
    return () => clearInterval(timer);
  }, [activeOrganizationId, apiClient, loadOverviewAndSources, pollingRunId]);

  // Poll queued/running analysis exports
  useEffect(() => {
    const hasPendingExport = exportsPage?.items.some(
      (j) => j.status === 'QUEUED' || j.status === 'RUNNING',
    );
    if (!hasPendingExport) return;
    const timer = setInterval(() => {
      void apiClient
        .get<PaginatedResult<ExportJobRecord>>('/analysis/exports?page=1&limit=20')
        .then((res) => setExportsPage(res.data))
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [apiClient, exportsPage]);

  const inspectSource = useCallback(
    async (
      sourceType: AnalysisSourceType,
      sourceId: string,
      approvedOnly = false,
      seedDefaults = true,
    ) => {
      setSchemaLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<AnalysisDataSourceSchema>(
          `/analysis/sources/${sourceType}/${encodeURIComponent(sourceId)}/schema?approvedOnly=${approvedOnly ? 'true' : 'false'}`,
        );
        const loaded = res.data;
        setSchema(loaded);
        setSelectedSourceKey(`${loaded.sourceType}:${loaded.sourceId}`);

        if (seedDefaults) {
          const firstDim =
            loaded.fields.find(
              (f) => f.type === 'categorical' || f.type === 'boolean',
            ) ?? loaded.fields[0];
          const firstNum = loaded.fields.find((f) => f.type === 'number');

          const nextValues: AnalysisValueIndicator[] = [
            {
              id: 'ind_count',
              fieldKey: '*',
              label: 'Record Count',
              aggregation: 'COUNT',
            },
          ];
          if (firstNum) {
            nextValues.push({
              id: 'ind_sum_1',
              fieldKey: firstNum.key,
              label: `Sum (${firstNum.label})`,
              aggregation: 'SUM',
            });
          }

          setPivotConfig({
            rows: firstDim ? [firstDim.key] : [],
            columns: [],
            values: nextValues,
            timeSeries: null,
            includeTotals: true,
            sortBy: null,
          });
          setFilterConfig({
            approvedOnly,
            dateRange: null,
            rules: [],
          });
          setChartConfig({
            chartType: 'bar',
            title: `${loaded.datasetName} Analysis`,
            indicatorIds: [],
            showLegend: true,
            showDataLabels: false,
          });
          setSaveTitle(`${loaded.datasetName} Pivot`);
          setExportTitle(`${loaded.datasetName} Report`);
          setLoadedSavedAnalysis(null);
          setResult(null);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to inspect dataset fields.',
        );
      } finally {
        setSchemaLoading(false);
      }
    },
    [apiClient],
  );

  const executeAnalysis = useCallback(
    async (opts?: {
      pageOverride?: number;
      bypassCache?: boolean;
      asyncBackground?: boolean;
    }) => {
      if (!schema) {
        setError('Please select a dataset first.');
        return;
      }
      const nextPage = opts?.pageOverride ?? pivotPage;
      setExecuting(true);
      setError(null);
      setNotice(null);
      try {
        const res = await apiClient.post<AnalysisExecutionResult>(
          '/analysis/execute',
          {
            sourceType: schema.sourceType,
            sourceId: schema.sourceId,
            pivotConfig,
            filterConfig,
            chartConfig,
            savedAnalysisId: loadedSavedAnalysis
              ? Number(loadedSavedAnalysis.id)
              : null,
            page: nextPage,
            pageSize: pivotPageSize,
            bypassCache: Boolean(opts?.bypassCache),
            asyncBackground: Boolean(opts?.asyncBackground),
          },
        );
        if (res.data.status === 'QUEUED') {
          setPollingRunId(res.data.runId);
          setNotice(
            `Background analysis run "${res.data.runCode}" queued. Polling for completion...`,
          );
          return;
        }
        setResult(res.data);
        setPivotPage(res.data.pivot.page);
        setExecuting(false);
        void loadOverviewAndSources();
      } catch (err) {
        setExecuting(false);
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to execute pivot analysis.',
        );
      }
    },
    [
      apiClient,
      chartConfig,
      filterConfig,
      loadOverviewAndSources,
      loadedSavedAnalysis,
      pivotConfig,
      pivotPage,
      pivotPageSize,
      schema,
    ],
  );

  const handleResetConfiguration = () => {
    if (!schema) {
      setPivotConfig(DEFAULT_PIVOT_CONFIG);
      setFilterConfig(DEFAULT_FILTER_CONFIG);
      setChartConfig(DEFAULT_CHART_CONFIG);
      setResult(null);
      return;
    }
    void inspectSource(schema.sourceType, schema.sourceId, false, true);
    setNotice('Pivot, filter, and chart configurations reset to dataset defaults.');
  };

  // Field Manipulation Helpers
  const fieldMap = useMemo(() => {
    const map = new Map<string, AnalysisFieldDefinition>();
    for (const f of schema?.fields ?? []) {
      map.set(f.key, f);
    }
    return map;
  }, [schema]);

  const numericFields = useMemo(
    () => (schema?.fields ?? []).filter((f) => f.type === 'number'),
    [schema],
  );

  const dateFields = useMemo(
    () => (schema?.fields ?? []).filter((f) => f.type === 'date'),
    [schema],
  );

  const addRowField = (fieldKey: string) => {
    if (pivotConfig.rows.includes(fieldKey)) return;
    setPivotConfig((prev) => ({
      ...prev,
      columns: prev.columns.filter((c) => c !== fieldKey),
      rows: [...prev.rows, fieldKey],
    }));
  };

  const addColumnField = (fieldKey: string) => {
    if (pivotConfig.columns.includes(fieldKey)) return;
    setPivotConfig((prev) => ({
      ...prev,
      rows: prev.rows.filter((r) => r !== fieldKey),
      columns: [...prev.columns, fieldKey],
    }));
  };

  const moveDimension = (
    axis: 'rows' | 'columns',
    idx: number,
    delta: -1 | 1,
  ) => {
    setPivotConfig((prev) => {
      const list = [...prev[axis]];
      const target = idx + delta;
      if (target < 0 || target >= list.length) return prev;
      const [item] = list.splice(idx, 1);
      list.splice(target, 0, item);
      return { ...prev, [axis]: list };
    });
  };

  const removeDimension = (axis: 'rows' | 'columns', fieldKey: string) => {
    setPivotConfig((prev) => ({
      ...prev,
      [axis]: prev[axis].filter((k) => k !== fieldKey),
    }));
  };

  const addIndicatorFromField = (fieldKey: string) => {
    const f = fieldMap.get(fieldKey);
    const agg: AnalysisAggregationMethod =
      f?.type === 'number' ? 'SUM' : 'COUNT';
    setPivotConfig((prev) => ({
      ...prev,
      values: [
        ...prev.values,
        {
          id: makeClientId('ind'),
          fieldKey,
          label: f ? `${agg} (${f.label})` : 'Record Count',
          aggregation: agg,
        },
      ],
    }));
  };

  const updateIndicator = (
    id: string,
    patch: Partial<AnalysisValueIndicator>,
  ) => {
    setPivotConfig((prev) => ({
      ...prev,
      values: prev.values.map((ind) => {
        if (ind.id !== id) return ind;
        const nextField = patch.fieldKey ?? ind.fieldKey;
        let nextAgg = patch.aggregation ?? ind.aggregation;
        const def = nextField === '*' ? null : fieldMap.get(nextField);
        const numericOnly = ['SUM', 'AVERAGE', 'MINIMUM', 'MAXIMUM'].includes(
          nextAgg,
        );
        if (numericOnly && (!def || def.type !== 'number')) {
          nextAgg = 'COUNT';
        }
        const autoLabel =
          nextField === '*'
            ? nextAgg === 'PERCENTAGE'
              ? 'Share (%)'
              : 'Record Count'
            : `${nextAgg} (${def?.label ?? nextField})`;
        return {
          ...ind,
          ...patch,
          fieldKey: nextField,
          aggregation: nextAgg,
          label: patch.label !== undefined ? patch.label : autoLabel,
        };
      }),
    }));
  };

  const removeIndicator = (id: string) => {
    setPivotConfig((prev) => {
      const remaining = prev.values.filter((v) => v.id !== id);
      return {
        ...prev,
        values: remaining.length > 0 ? remaining : DEFAULT_PIVOT_CONFIG.values,
      };
    });
  };

  const addFilterRule = (fieldKey?: string) => {
    const targetKey = fieldKey ?? schema?.fields[0]?.key;
    if (!targetKey) return;
    setFilterConfig((prev) => ({
      ...prev,
      rules: [
        ...prev.rules,
        {
          id: makeClientId('flt'),
          fieldKey: targetKey,
          operator: 'eq',
          value: '',
        },
      ],
    }));
  };

  const updateFilterRule = (
    id: string,
    patch: Partial<AnalysisFilterRule>,
  ) => {
    setFilterConfig((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  };

  const removeFilterRule = (id: string) => {
    setFilterConfig((prev) => ({
      ...prev,
      rules: prev.rules.filter((r) => r.id !== id),
    }));
  };

  const handleSaveAnalysis = async (asNew: boolean) => {
    if (!schema) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (!asNew && loadedSavedAnalysis) {
        const res = await apiClient.patch<SavedAnalysisRecord>(
          `/analysis/saved/${loadedSavedAnalysis.id}`,
          {
            title: saveTitle.trim(),
            description: saveDescription.trim() || null,
            scope: isAdmin ? saveScope : 'private',
            sourceType: schema.sourceType,
            sourceId: schema.sourceId,
            pivotConfig,
            filterConfig,
            chartConfig,
          },
        );
        setLoadedSavedAnalysis(res.data);
        setNotice(`Saved analysis "${res.data.title}" updated.`);
      } else {
        const res = await apiClient.post<SavedAnalysisRecord>('/analysis/saved', {
          title: saveTitle.trim() || `${schema.datasetName} Pivot`,
          description: saveDescription.trim() || null,
          scope: isAdmin ? saveScope : 'private',
          sourceType: schema.sourceType,
          sourceId: schema.sourceId,
          pivotConfig,
          filterConfig,
          chartConfig,
        });
        setLoadedSavedAnalysis(res.data);
        setNotice(`Saved analysis "${res.data.title}" created.`);
      }
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save analysis.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleOpenSavedAnalysis = async (saved: SavedAnalysisRecord) => {
    setError(null);
    setNotice(null);
    setActiveTab('workspace');
    await inspectSource(
      saved.datasetSourceType,
      saved.datasetRefId,
      Boolean(saved.filterConfig.approvedOnly),
      false,
    );
    setPivotConfig(saved.pivotConfig);
    setFilterConfig(saved.filterConfig);
    setChartConfig(saved.chartConfig);
    setLoadedSavedAnalysis(saved);
    setSaveTitle(saved.title);
    setSaveDescription(saved.description ?? '');
    setSaveScope(saved.scope);
    setExportTitle(`${saved.title} Report`);

    setExecuting(true);
    try {
      const res = await apiClient.post<AnalysisExecutionResult>(
        '/analysis/execute',
        {
          sourceType: saved.datasetSourceType,
          sourceId: saved.datasetRefId,
          pivotConfig: saved.pivotConfig,
          filterConfig: saved.filterConfig,
          chartConfig: saved.chartConfig,
          savedAnalysisId: Number(saved.id),
          page: 1,
          pageSize: pivotPageSize,
        },
      );
      setResult(res.data);
      setNotice(`Loaded saved analysis "${saved.title}".`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Loaded configuration, but execution failed.',
      );
    } finally {
      setExecuting(false);
    }
  };

  const handleDuplicateSaved = async (saved: SavedAnalysisRecord) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<SavedAnalysisRecord>(
        `/analysis/saved/${saved.id}/duplicate`,
        {},
      );
      setNotice(`Duplicated as "${res.data.title}".`);
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to duplicate analysis.',
      );
    }
  };

  const handleApproveSaved = async (saved: SavedAnalysisRecord) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<SavedAnalysisRecord>(
        `/analysis/saved/${saved.id}/approve`,
        {},
      );
      setNotice(`Analysis "${res.data.title}" approved for organization reporting.`);
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to approve analysis.',
      );
    }
  };

  const handleSubmitSavedToAdmin = async (saved: SavedAnalysisRecord) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<{
        analysis: SavedAnalysisRecord;
        submission: { submission: { id: string; currentVersion: number; status: string } };
      }>(`/analysis/saved/${saved.id}/submit`, {});
      const sub = res.data.submission.submission;
      setNotice(
        `Submitted "${saved.title}" to Team Admin Submission Center (Submission #${sub.id}, v${sub.currentVersion}, ${sub.status}).`,
      );
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to submit analysis to Team Admin.',
      );
    }
  };

  const handleDeleteSaved = async (saved: SavedAnalysisRecord) => {
    setError(null);
    setNotice(null);
    try {
      await apiClient.delete(`/analysis/saved/${saved.id}`);
      setConfirmDeleteId(null);
      if (loadedSavedAnalysis?.id === saved.id) {
        setLoadedSavedAnalysis(null);
      }
      setNotice(`Deleted saved analysis "${saved.title}".`);
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to delete saved analysis.',
      );
    }
  };

  const handleInspectRunSnapshot = async (run: AnalysisRunHistoryRecord) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.get<{
        record: AnalysisRunHistoryRecord;
        resultSnapshot: AnalysisExecutionResult | null;
      }>(`/analysis/runs/${run.id}`);
      if (!res.data.resultSnapshot) {
        setError('No cached snapshot is stored for this run.');
        return;
      }
      await inspectSource(run.datasetSourceType, run.datasetRefId, false, false);
      setResult(res.data.resultSnapshot);
      setActiveTab('workspace');
      setNotice(`Loaded historical snapshot "${run.runCode}".`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to inspect run snapshot.',
      );
    }
  };

  const handleExportReport = async () => {
    if (!schema) return;
    setExporting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiClient.post<ExportJobRecord>('/analysis/export', {
        format: exportFormat,
        title: exportTitle.trim() || `${schema.datasetName} Report`,
        sourceType: schema.sourceType,
        sourceId: schema.sourceId,
        pivotConfig,
        filterConfig,
        chartConfig,
        formattingOptions:
          exportFormat === 'pdf'
            ? {
                orientation: exportOrientation,
                subtitle: exportSubtitle.trim() || undefined,
                includeSummary: true,
                includePageNumbers: true,
              }
            : undefined,
        processImmediately: true,
      });
      setLastExportJob(res.data);
      setNotice(
        res.data.status === 'COMPLETED'
          ? `Export "${res.data.exportCode}" (${res.data.format.toUpperCase()}) is ready to download.`
          : `Export "${res.data.exportCode}" queued for background processing.`,
      );
      await loadOverviewAndSources();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to export analysis report.',
      );
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadExportJob = async (job: ExportJobRecord) => {
    setError(null);
    try {
      const { blob, fileName } = await apiClient.downloadBlob(
        `/org/exports/${job.id}/download`,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download =
        fileName || `${job.exportCode.toLowerCase()}.${job.format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export download failed.');
    }
  };

  const filteredSources = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    return sources.filter((s) => {
      if (sourceTypeFilter !== 'all' && s.sourceType !== sourceTypeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        s.datasetName.toLowerCase().includes(q) ||
        s.formOrSourceName.toLowerCase().includes(q)
      );
    });
  }, [sourceSearch, sourceTypeFilter, sources]);

  const filteredSaved = useMemo(() => {
    const q = savedSearch.trim().toLowerCase();
    return (savedPage?.items ?? []).filter((item) => {
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.datasetName.toLowerCase().includes(q)
      );
    });
  }, [savedPage, savedSearch]);

  if (!activeOrganizationId) {
    return (
      <EmptyState
        title="No active organization selected"
        description="Select an organization workspace in the sidebar to inspect datasets, build pivot analyses, and export reports."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-blue-700 text-white rounded-2xl border-2 border-blue-900/40 shadow-[0_14px_34px_-10px_rgba(29,78,216,0.45)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">M2 Analysis</h1>
          <p className="mt-1 text-xs sm:text-sm text-blue-100">
            Dynamic pivot tables, statistical summaries, multi-field filters,
            interactive charts, and formatted reporting exports.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('workspace')}
          className="min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New Analysis</span>
        </button>
      </div>

      {/* Tab Navigation */}
      <nav
        aria-label="M2 Analysis Sections"
        className="flex flex-wrap gap-1.5 bg-blue-50/70 p-1.5 rounded-xl border border-blue-200 w-fit"
      >
        {(
          [
            { id: 'dashboard', label: 'Dashboard', icon: Layers },
            { id: 'workspace', label: 'Analysis Builder', icon: Table2 },
            { id: 'saved', label: 'Saved Analyses', icon: Save },
            { id: 'history', label: 'Run History', icon: History },
            { id: 'exports', label: 'Exports', icon: FileSpreadsheet },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className="min-h-[36px] inline-flex items-center gap-2 px-3.5 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {error ? <ErrorState title="M2 Analysis Notice" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {/* TAB 1: DASHBOARD */}
      {activeTab === 'dashboard' ? (
        loadingDashboard && !dashboard ? (
          <LoadingState label="Loading analysis workspace..." rows={4} />
        ) : (
          <div className="space-y-6">
            <section className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
              {[
                {
                  label: 'Total Sources',
                  value: dashboard?.totalDataSources ?? sources.length,
                },
                {
                  label: 'Collect Forms',
                  value: dashboard?.collectSourcesCount ?? 0,
                },
                {
                  label: 'Approved Subs',
                  value: dashboard?.approvedSubmissionsCount ?? 0,
                },
                {
                  label: 'Validation Jobs',
                  value: dashboard?.validationSourcesCount ?? 0,
                },
                {
                  label: 'Uploaded Files',
                  value: dashboard?.fileSourcesCount ?? 0,
                },
                {
                  label: 'Saved Analyses',
                  value: dashboard?.savedAnalysesCount ?? 0,
                },
                {
                  label: 'Recent Runs',
                  value: dashboard?.recentRunsCount ?? 0,
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="bg-white border border-slate-200 rounded-xl p-4"
                >
                  <p className="text-xs font-medium text-slate-500 truncate">
                    {stat.label}
                  </p>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 font-mono tabular-nums">
                    {stat.value.toLocaleString()}
                  </p>
                </div>
              ))}
            </section>

            <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h2 className="text-base font-semibold text-slate-900">
                    Recent Saved Analyses
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('saved')}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    View all
                  </button>
                </div>
                {!dashboard || dashboard.recentAnalyses.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">
                    No saved analyses yet. Open the Analysis Builder to create and save your first pivot configuration.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.recentAnalyses.map((item) => (
                      <li
                        key={item.id}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">
                            {item.title}
                          </p>
                          <p className="text-xs text-slate-500 truncate">
                            {item.datasetName} · {item.scope} ·{' '}
                            {item.approvalStatus}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleOpenSavedAnalysis(item)}
                          className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
                        >
                          Open
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <h2 className="text-base font-semibold text-slate-900">
                    Recent Analysis Runs
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveTab('history')}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    View history
                  </button>
                </div>
                {!dashboard || dashboard.recentRuns.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">
                    No runs executed yet.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {dashboard.recentRuns.map((run) => (
                      <li
                        key={run.id}
                        className="py-3 flex items-center justify-between gap-3 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-xs font-semibold text-slate-900">
                            {run.runCode} · {run.status}
                          </p>
                          <p className="text-xs text-slate-500 truncate">
                            {SOURCE_TYPE_LABELS[run.datasetSourceType]} ·{' '}
                            {run.filteredRows} rows · {run.executionMs} ms
                          </p>
                        </div>
                        {run.status === 'COMPLETED' ? (
                          <button
                            type="button"
                            onClick={() => void handleInspectRunSnapshot(run)}
                            className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
                          >
                            Inspect
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </div>
        )
      ) : null}

      {/* TAB 2: WORKSPACE / ANALYSIS BUILDER */}
      {activeTab === 'workspace' ? (
        <div className="space-y-6">
          {/* Action Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <span className="font-semibold text-slate-900">
                {schema ? schema.datasetName : 'Step 1: Choose a Dataset'}
              </span>
              {schema ? (
                <span className="ml-2 text-xs text-slate-500 font-mono tabular-nums">
                  {schema.recordCount.toLocaleString()} rows · {schema.fieldCount}{' '}
                  fields · {schema.approvalStatus}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!schema || executing}
                onClick={() => void executeAnalysis({ bypassCache: true })}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors"
              >
                <Play className="w-4 h-4" />
                <span>{executing ? 'Running...' : 'Run / Refresh'}</span>
              </button>

              <button
                type="button"
                disabled={!schema || executing}
                onClick={() =>
                  void executeAnalysis({
                    bypassCache: true,
                    asyncBackground: true,
                  })
                }
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Run in Background</span>
              </button>

              <button
                type="button"
                onClick={handleResetConfiguration}
                className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            </div>
          </div>

          {/* STEP 1: DATA SOURCE SELECTION */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-blue-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  1. Select Data Source
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={sourceSearch}
                    onChange={(e) => setSourceSearch(e.target.value)}
                    placeholder="Filter datasets..."
                    className="min-h-[36px] pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <select
                  aria-label="Filter source type"
                  value={sourceTypeFilter}
                  onChange={(e) =>
                    setSourceTypeFilter(
                      e.target.value as AnalysisSourceType | 'all',
                    )
                  }
                  className="min-h-[36px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
                >
                  <option value="all">All Sources</option>
                  <option value="collect_form">M2 Collect</option>
                  <option value="approved_submissions">
                    Approved Submissions
                  </option>
                  <option value="validation_job">M2 Validation</option>
                  <option value="stored_excel">Excel (.xlsx)</option>
                  <option value="stored_csv">CSV (.csv)</option>
                  <option value="saved_analysis">Saved Analyses</option>
                </select>
              </div>
            </div>

            {filteredSources.length === 0 ? (
              <p className="text-sm text-slate-500 py-2">
                No matching datasets found in your organization.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 max-h-72 overflow-y-auto pr-1">
                {filteredSources.map((src) => {
                  const key = `${src.sourceType}:${src.sourceId}`;
                  const selected = selectedSourceKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() =>
                        void inspectSource(
                          src.sourceType,
                          src.sourceId,
                          false,
                          true,
                        )
                      }
                      className={`text-left p-3.5 rounded-xl border transition-colors ${
                        selected
                          ? 'bg-blue-50/70 border-blue-600'
                          : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900 line-clamp-1">
                          {src.datasetName}
                        </p>
                        <span className="text-[11px] font-medium text-blue-700 shrink-0">
                          {SOURCE_TYPE_LABELS[src.sourceType]}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-500 truncate">
                        {src.formOrSourceName} · {src.organizationName}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600 font-mono tabular-nums">
                        <span>
                          {src.sourceType === 'stored_excel' ||
                          src.sourceType === 'stored_csv'
                            ? 'Inspect to load rows'
                            : `${src.recordCount.toLocaleString()} rows`}
                        </span>
                        <span>· {src.approvalStatus}</span>
                        {src.dateRange.min ? (
                          <span>
                            · {formatShortDate(src.dateRange.min)}–
                            {formatShortDate(src.dateRange.max)}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {schema?.supportsApprovedOnlyToggle ? (
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 pt-1">
                <input
                  type="checkbox"
                  checked={Boolean(filterConfig.approvedOnly)}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setFilterConfig((prev) => ({
                      ...prev,
                      approvedOnly: next,
                    }));
                    void inspectSource(
                      schema.sourceType,
                      schema.sourceId,
                      next,
                      false,
                    );
                  }}
                />
                <span>
                  Restrict to Approved / Verified records only (Central Reporting Ready)
                </span>
              </label>
            ) : null}
          </section>

          {schemaLoading ? (
            <LoadingState label="Inspecting dataset fields and data types..." rows={3} />
          ) : null}

          {schema ? (
            <>
              {/* STEP 2: INSPECT FIELDS */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      2. Dataset Fields ({schema.fields.length})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Version: <span className="font-mono">{schema.dataVersion}</span>
                      {' · '}Click to assign any field to Pivot Rows, Columns, Values, or Filters.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSchemaPreview((p) => !p)}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    {showSchemaPreview
                      ? 'Hide Sample Rows'
                      : `Show Sample Rows (${schema.previewRows.length})`}
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-64 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                      <tr>
                        <th className="py-2 px-3 font-semibold">Field</th>
                        <th className="py-2 px-3 font-semibold">Type</th>
                        <th className="py-2 px-3 font-semibold">Distinct / Bounds</th>
                        <th className="py-2 px-3 font-semibold text-right">
                          Quick Assign
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {schema.fields.map((f) => (
                        <tr key={f.key} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3">
                            <p className="font-medium text-slate-900">{f.label}</p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {f.key}
                            </p>
                          </td>
                          <td className="py-2 px-3 font-mono uppercase text-[11px] text-slate-700">
                            {f.type}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-600">
                            {f.distinctCountEstimate ?? 0} distinct
                            {f.type === 'number' &&
                            f.minNumber !== null &&
                            f.maxNumber !== null
                              ? ` · [${f.minNumber}..${f.maxNumber}]`
                              : ''}
                            {f.type === 'date' && f.minDate
                              ? ` · ${formatShortDate(f.minDate)}–${formatShortDate(f.maxDate)}`
                              : ''}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => addRowField(f.key)}
                              className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded"
                            >
                              + Row
                            </button>
                            <button
                              type="button"
                              onClick={() => addColumnField(f.key)}
                              className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded"
                            >
                              + Col
                            </button>
                            <button
                              type="button"
                              onClick={() => addIndicatorFromField(f.key)}
                              className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded"
                            >
                              + Value
                            </button>
                            <button
                              type="button"
                              onClick={() => addFilterRule(f.key)}
                              className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded"
                            >
                              + Filter
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {showSchemaPreview && schema.previewRows.length > 0 ? (
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          {schema.fields.slice(0, 8).map((f) => (
                            <th key={f.key} className="py-2 px-3 font-semibold whitespace-nowrap">
                              {f.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {schema.previewRows.slice(0, 5).map((row, idx) => (
                          <tr key={idx}>
                            {schema.fields.slice(0, 8).map((f) => (
                              <td key={f.key} className="py-1.5 px-3 text-slate-700 max-w-[180px] truncate">
                                {String(row[f.key] ?? '—')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </section>

              {/* STEPS 3 & 4: PIVOT BUILDER (ROWS, COLUMNS, VALUES, TIME SERIES) */}
              <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Step 3: Rows & Columns + Time Series */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <SlidersHorizontal className="w-4 h-4 text-blue-700" />
                    <h2 className="text-base font-semibold text-slate-900">
                      3. Pivot Rows, Columns &amp; Time Series
                    </h2>
                  </div>

                  {/* Rows builder */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        Row Dimensions ({pivotConfig.rows.length})
                      </span>
                      <select
                        aria-label="Add row dimension"
                        value=""
                        onChange={(e) => {
                          if (e.target.value) addRowField(e.target.value);
                        }}
                        className="min-h-[32px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                      >
                        <option value="">+ Add Row Field...</option>
                        {schema.fields.map((f) => (
                          <option key={f.key} value={f.key}>
                            {f.label} ({f.type})
                          </option>
                        ))}
                      </select>
                    </div>

                    {pivotConfig.rows.length === 0 ? (
                      <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                        No row grouping selected (aggregates across entire dataset).
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {pivotConfig.rows.map((rk, idx) => (
                          <li
                            key={rk}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                          >
                            <span className="font-medium text-slate-900">
                              {fieldMap.get(rk)?.label ?? rk}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label="Move row up"
                                disabled={idx === 0}
                                onClick={() => moveDimension('rows', idx, -1)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move row down"
                                disabled={idx === pivotConfig.rows.length - 1}
                                onClick={() => moveDimension('rows', idx, 1)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Remove row"
                                onClick={() => removeDimension('rows', rk)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Columns builder */}
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700">
                        Column Split Dimensions ({pivotConfig.columns.length})
                      </span>
                      <select
                        aria-label="Add column dimension"
                        value=""
                        onChange={(e) => {
                          if (e.target.value) addColumnField(e.target.value);
                        }}
                        className="min-h-[32px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                      >
                        <option value="">+ Add Column Field...</option>
                        {schema.fields.map((f) => (
                          <option key={f.key} value={f.key}>
                            {f.label} ({f.type})
                          </option>
                        ))}
                      </select>
                    </div>

                    {pivotConfig.columns.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Optional: Split indicator columns by a category or period.
                      </p>
                    ) : (
                      <ul className="space-y-1.5">
                        {pivotConfig.columns.map((ck, idx) => (
                          <li
                            key={ck}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                          >
                            <span className="font-medium text-slate-900">
                              {fieldMap.get(ck)?.label ?? ck}
                            </span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveDimension('columns', idx, -1)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === pivotConfig.columns.length - 1}
                                onClick={() => moveDimension('columns', idx, 1)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md disabled:opacity-30"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeDimension('columns', ck)}
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Time-Series Grouping */}
                  {dateFields.length > 0 ? (
                    <div className="pt-3 border-t border-slate-100 space-y-2.5">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
                        <input
                          type="checkbox"
                          checked={Boolean(pivotConfig.timeSeries?.enabled)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setPivotConfig((prev) => ({
                              ...prev,
                              timeSeries: checked
                                ? {
                                    enabled: true,
                                    dateFieldKey: dateFields[0].key,
                                    granularity: 'month',
                                    comparePreviousPeriod: true,
                                  }
                                : null,
                            }));
                          }}
                        />
                        <span>Enable Time-Series Column Grouping</span>
                      </label>

                      {pivotConfig.timeSeries?.enabled ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <select
                            aria-label="Time-series date field"
                            value={pivotConfig.timeSeries.dateFieldKey}
                            onChange={(e) =>
                              setPivotConfig((prev) => ({
                                ...prev,
                                timeSeries: prev.timeSeries
                                  ? {
                                      ...prev.timeSeries,
                                      dateFieldKey: e.target.value,
                                    }
                                  : null,
                              }))
                            }
                            className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                          >
                            {dateFields.map((df) => (
                              <option key={df.key} value={df.key}>
                                {df.label}
                              </option>
                            ))}
                          </select>

                          <select
                            aria-label="Time-series granularity"
                            value={pivotConfig.timeSeries.granularity}
                            onChange={(e) =>
                              setPivotConfig((prev) => ({
                                ...prev,
                                timeSeries: prev.timeSeries
                                  ? {
                                      ...prev.timeSeries,
                                      granularity: e.target
                                        .value as AnalysisTimeGranularity,
                                    }
                                  : null,
                              }))
                            }
                            className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                          >
                            <option value="day">Daily</option>
                            <option value="week">Weekly</option>
                            <option value="month">Monthly</option>
                            <option value="quarter">Quarterly</option>
                            <option value="year">Yearly</option>
                          </select>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Step 4: Value Indicators & Aggregations */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-slate-900">
                      4. Value Indicators ({pivotConfig.values.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => addIndicatorFromField('*')}
                      className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Indicator</span>
                    </button>
                  </div>

                  {numericFields.length === 0 ? (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
                      This dataset contains no purely numeric columns, so SUM/AVERAGE/MINIMUM/MAXIMUM are restricted to prevent inaccurate coercion. COUNT, DISTINCT COUNT, and PERCENTAGE remain available.
                    </p>
                  ) : null}

                  <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                    {pivotConfig.values.map((ind) => {
                      const targetDef =
                        ind.fieldKey === '*' ? null : fieldMap.get(ind.fieldKey);
                      const isNumeric = targetDef?.type === 'number';
                      return (
                        <div
                          key={ind.id}
                          className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2"
                        >
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <select
                              aria-label="Indicator field"
                              value={ind.fieldKey}
                              onChange={(e) =>
                                updateIndicator(ind.id, {
                                  fieldKey: e.target.value,
                                })
                              }
                              className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              <option value="*">All Records (*)</option>
                              {schema.fields.map((f) => (
                                <option key={f.key} value={f.key}>
                                  {f.label} ({f.type})
                                </option>
                              ))}
                            </select>

                            <select
                              aria-label="Aggregation method"
                              value={ind.aggregation}
                              onChange={(e) =>
                                updateIndicator(ind.id, {
                                  aggregation: e.target
                                    .value as AnalysisAggregationMethod,
                                })
                              }
                              className="min-h-[34px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            >
                              {AGGREGATIONS.map((agg) => (
                                <option
                                  key={agg.value}
                                  value={agg.value}
                                  disabled={agg.numericOnly && !isNumeric}
                                >
                                  {agg.label}
                                  {agg.numericOnly && !isNumeric
                                    ? ' (Numeric fields only)'
                                    : ''}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={ind.label ?? ''}
                              onChange={(e) =>
                                updateIndicator(ind.id, {
                                  label: e.target.value,
                                })
                              }
                              placeholder="Custom column label"
                              className="flex-1 min-h-[32px] px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md"
                            />
                            {ind.aggregation === 'PERCENTAGE' ? (
                              <select
                                aria-label="Percentage basis"
                                value={ind.percentageBasis ?? 'grand_total'}
                                onChange={(e) =>
                                  updateIndicator(ind.id, {
                                    percentageBasis: e.target.value as
                                      | 'grand_total'
                                      | 'row_total',
                                  })
                                }
                                className="min-h-[32px] px-2 py-1 text-xs bg-white border border-slate-300 rounded-md"
                              >
                                <option value="grand_total">% of Grand Total</option>
                                <option value="row_total">% of Row Total</option>
                              </select>
                            ) : null}
                            {pivotConfig.values.length > 1 ? (
                              <button
                                type="button"
                                aria-label="Remove indicator"
                                onClick={() => removeIndicator(ind.id)}
                                className="p-1.5 text-red-600 hover:text-red-800"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Sort Order */}
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-700">Sort By:</span>
                    <select
                      aria-label="Sort pivot rows by"
                      value={pivotConfig.sortBy?.key ?? ''}
                      onChange={(e) =>
                        setPivotConfig((prev) => ({
                          ...prev,
                          sortBy: e.target.value
                            ? {
                                key: e.target.value,
                                direction: prev.sortBy?.direction ?? 'desc',
                              }
                            : null,
                        }))
                      }
                      className="min-h-[32px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">Default (Highest Row Count)</option>
                      <option value="__rowKey">Row Label</option>
                      {pivotConfig.values.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label ?? v.aggregation}
                        </option>
                      ))}
                    </select>
                    {pivotConfig.sortBy ? (
                      <select
                        aria-label="Sort direction"
                        value={pivotConfig.sortBy.direction}
                        onChange={(e) =>
                          setPivotConfig((prev) => ({
                            ...prev,
                            sortBy: prev.sortBy
                              ? {
                                  ...prev.sortBy,
                                  direction: e.target.value as 'asc' | 'desc',
                                }
                              : null,
                          }))
                        }
                        className="min-h-[32px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                      >
                        <option value="desc">Descending</option>
                        <option value="asc">Ascending</option>
                      </select>
                    ) : null}
                  </div>
                </div>
              </section>

              {/* STEP 5: FILTERS */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Filter className="w-4 h-4 text-blue-700" />
                    <h2 className="text-base font-semibold text-slate-900">
                      5. Filters &amp; Date Range ({filterConfig.rules.length})
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addFilterRule()}
                      className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Filter Rule</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setFilterConfig((prev) => ({
                          approvedOnly: prev.approvedOnly,
                          dateRange: null,
                          rules: [],
                        }))
                      }
                      className="min-h-[32px] px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      Clear Filters
                    </button>
                  </div>
                </div>

                {dateFields.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        Date Field
                      </label>
                      <select
                        value={
                          filterConfig.dateRange?.fieldKey ?? dateFields[0].key
                        }
                        onChange={(e) =>
                          setFilterConfig((prev) => ({
                            ...prev,
                            dateRange: {
                              fieldKey: e.target.value,
                              from: prev.dateRange?.from ?? '',
                              to: prev.dateRange?.to ?? '',
                            },
                          }))
                        }
                        className="w-full min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                      >
                        {dateFields.map((df) => (
                          <option key={df.key} value={df.key}>
                            {df.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        From Date
                      </label>
                      <input
                        type="date"
                        value={filterConfig.dateRange?.from ?? ''}
                        onChange={(e) =>
                          setFilterConfig((prev) => ({
                            ...prev,
                            dateRange: {
                              fieldKey:
                                prev.dateRange?.fieldKey ?? dateFields[0].key,
                              from: e.target.value,
                              to: prev.dateRange?.to ?? '',
                            },
                          }))
                        }
                        className="w-full min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">
                        To Date
                      </label>
                      <input
                        type="date"
                        value={filterConfig.dateRange?.to ?? ''}
                        onChange={(e) =>
                          setFilterConfig((prev) => ({
                            ...prev,
                            dateRange: {
                              fieldKey:
                                prev.dateRange?.fieldKey ?? dateFields[0].key,
                              from: prev.dateRange?.from ?? '',
                              to: e.target.value,
                            },
                          }))
                        }
                        className="w-full min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                ) : null}

                {filterConfig.rules.length > 0 ? (
                  <div className="space-y-2">
                    {filterConfig.rules.map((rule) => (
                      <div
                        key={rule.id}
                        className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                      >
                        <select
                          aria-label="Filter field"
                          value={rule.fieldKey}
                          onChange={(e) =>
                            updateFilterRule(rule.id, {
                              fieldKey: e.target.value,
                            })
                          }
                          className="md:col-span-3 min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                        >
                          {schema.fields.map((f) => (
                            <option key={f.key} value={f.key}>
                              {f.label}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Filter operator"
                          value={rule.operator}
                          onChange={(e) =>
                            updateFilterRule(rule.id, {
                              operator: e.target.value as AnalysisFilterOperator,
                            })
                          }
                          className="md:col-span-3 min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                        >
                          {FILTER_OPERATORS.map((op) => (
                            <option key={op.value} value={op.value}>
                              {op.label}
                            </option>
                          ))}
                        </select>

                        {rule.operator === 'is_null' ||
                        rule.operator === 'not_null' ? (
                          <div className="md:col-span-5 text-slate-500 italic px-2">
                            No value required
                          </div>
                        ) : rule.operator === 'in' ? (
                          <input
                            type="text"
                            value={(rule.values ?? []).join(', ')}
                            onChange={(e) =>
                              updateFilterRule(rule.id, {
                                values: e.target.value
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            placeholder="value1, value2, ..."
                            className="md:col-span-5 min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                          />
                        ) : rule.operator === 'between' ? (
                          <div className="md:col-span-5 grid grid-cols-2 gap-2">
                            <input
                              type="text"
                              value={String(rule.value ?? '')}
                              onChange={(e) =>
                                updateFilterRule(rule.id, {
                                  value: e.target.value,
                                })
                              }
                              placeholder="Min / From"
                              className="min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                            />
                            <input
                              type="text"
                              value={String(rule.valueTo ?? '')}
                              onChange={(e) =>
                                updateFilterRule(rule.id, {
                                  valueTo: e.target.value,
                                })
                              }
                              placeholder="Max / To"
                              className="min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                            />
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={String(rule.value ?? '')}
                            onChange={(e) =>
                              updateFilterRule(rule.id, {
                                value: e.target.value,
                              })
                            }
                            placeholder="Filter value..."
                            className="md:col-span-5 min-h-[34px] px-2.5 py-1 bg-white border border-slate-300 rounded-md"
                          />
                        )}

                        <div className="md:col-span-1 flex justify-end">
                          <button
                            type="button"
                            onClick={() => removeFilterRule(rule.id)}
                            className="p-1.5 text-red-600 hover:text-red-800"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={executing}
                    onClick={() =>
                      void executeAnalysis({ pageOverride: 1, bypassCache: false })
                    }
                    className="min-h-[38px] inline-flex items-center gap-2 px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg transition-colors"
                  >
                    <Play className="w-4 h-4" />
                    <span>Apply Filters &amp; Execute Analysis</span>
                  </button>
                </div>
              </section>

              {/* STEP 6: PIVOT TABLE & STATISTICAL SUMMARY */}
              {result ? (
                <section className="space-y-6">
                  {/* Execution KPI Cards */}
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs font-medium text-slate-500">
                        Source Records
                      </p>
                      <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                        {result.summary.totalSourceRows.toLocaleString()}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs font-medium text-slate-500">
                        Filtered Records
                      </p>
                      <p className="mt-1 text-xl font-bold text-blue-700 font-mono tabular-nums">
                        {result.summary.filteredRows.toLocaleString()}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs font-medium text-slate-500">
                        Unique Records
                      </p>
                      <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                        {result.summary.uniqueRecords.toLocaleString()}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs font-medium text-slate-500">
                        Pivot Groups
                      </p>
                      <p className="mt-1 text-xl font-bold text-slate-900 font-mono tabular-nums">
                        {result.pivot.totalPivotRows.toLocaleString()}
                      </p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs font-medium text-slate-500">
                        Run Performance
                      </p>
                      <p className="mt-1 text-xl font-bold text-emerald-700 font-mono tabular-nums">
                        {result.executionMs} ms
                        {result.cached ? (
                          <span className="ml-1.5 text-xs font-sans font-semibold text-blue-700">
                            · Cached
                          </span>
                        ) : null}
                      </p>
                    </div>
                  </div>

                  {/* Active Filters Summary */}
                  {result.appliedFiltersSummary.length > 0 ? (
                    <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-4 py-2.5 text-xs text-blue-900">
                      <span className="font-semibold">Active Filters: </span>
                      {result.appliedFiltersSummary.join(' • ')}
                    </div>
                  ) : null}

                  {/* Statistical Summary Grid (only real computed fields) */}
                  {(result.summary.numericStats.length > 0 ||
                    result.summary.categoryDistributions.length > 0 ||
                    result.summary.validCount !== null) ? (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                      {result.summary.numericStats.length > 0 ? (
                        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                          <h3 className="text-sm font-semibold text-slate-900">
                            Numeric Statistical Summary
                          </h3>
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 text-slate-500">
                                  <th className="py-2 pr-3">Field</th>
                                  <th className="py-2 px-2 text-right">Sum</th>
                                  <th className="py-2 px-2 text-right">Avg</th>
                                  <th className="py-2 px-2 text-right">Min</th>
                                  <th className="py-2 pl-2 text-right">Max</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                                {result.summary.numericStats.map((ns) => (
                                  <tr key={ns.fieldKey}>
                                    <td className="py-2 pr-3 font-sans font-medium text-slate-900">
                                      {ns.label}
                                    </td>
                                    <td className="py-2 px-2 text-right text-slate-800">
                                      {ns.sum.toLocaleString()}
                                    </td>
                                    <td className="py-2 px-2 text-right text-slate-700">
                                      {ns.average.toLocaleString()}
                                    </td>
                                    <td className="py-2 px-2 text-right text-slate-600">
                                      {ns.min.toLocaleString()}
                                    </td>
                                    <td className="py-2 pl-2 text-right text-slate-600">
                                      {ns.max.toLocaleString()}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ) : null}

                      {result.summary.categoryDistributions.length > 0 ? (
                        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                          <h3 className="text-sm font-semibold text-slate-900">
                            Category Distributions
                          </h3>
                          <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
                            {result.summary.categoryDistributions.map((cd) => (
                              <div key={cd.fieldKey} className="space-y-1">
                                <p className="text-xs font-semibold text-slate-700">
                                  {cd.label}
                                </p>
                                <div className="flex flex-wrap gap-2 text-xs">
                                  {cd.buckets.map((b) => (
                                    <span
                                      key={b.value}
                                      className="px-2.5 py-1 bg-slate-50 border border-slate-200 rounded-md font-mono tabular-nums text-slate-800"
                                    >
                                      {b.value}: {b.count} ({b.percent}%)
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Interactive Pivot Table */}
                  <div className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
                    <div className="m2-gradient-section-header px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                      <h3 className="text-base font-bold">
                        6. Dynamic Pivot Table ({result.runCode})
                      </h3>
                      <div className="flex items-center gap-2 text-xs font-medium">
                        <label htmlFor="pivot-page-size">Rows/page:</label>
                        <select
                          id="pivot-page-size"
                          value={pivotPageSize}
                          onChange={(e) => {
                            const nextSize = Number(e.target.value);
                            setPivotPageSize(nextSize);
                          }}
                          className="px-2 py-1 bg-white border border-slate-300 rounded"
                        >
                          <option value={25}>25</option>
                          <option value={50}>50</option>
                          <option value={100}>100</option>
                        </select>
                      </div>
                    </div>

                    {result.pivot.rows.length === 0 ? (
                      <div className="p-6 text-sm text-slate-500">
                        No records match the active filter criteria.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                            <tr>
                              {result.pivot.rowFields.map((rf, idx) => (
                                <th
                                  key={rf.key}
                                  className={`py-2.5 px-3 font-semibold whitespace-nowrap ${
                                    idx === 0
                                      ? 'sticky left-0 z-10 bg-slate-50 border-r border-slate-200'
                                      : ''
                                  }`}
                                >
                                  {rf.label}
                                </th>
                              ))}
                              {(result.pivot.columnKeys.length > 1 ||
                              (result.pivot.columnKeys.length === 1 &&
                                result.pivot.columnKeys[0] !== 'All')) &&
                                result.pivot.columnKeys.map((ck) =>
                                  result.pivot.valueHeaders.map((vh) => (
                                    <th
                                      key={`${ck}__${vh.id}`}
                                      className="py-2.5 px-3 font-semibold text-right whitespace-nowrap"
                                    >
                                      {ck} · {vh.label}
                                    </th>
                                  )),
                                )}
                              {result.pivot.valueHeaders.map((vh) => (
                                <th
                                  key={`total_${vh.id}`}
                                  className="py-2.5 px-3 font-semibold text-right whitespace-nowrap bg-blue-50/50 text-blue-950"
                                >
                                  {result.pivot.columnKeys.length > 1 ||
                                  (result.pivot.columnKeys.length === 1 &&
                                    result.pivot.columnKeys[0] !== 'All')
                                    ? `Total · ${vh.label}`
                                    : vh.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {result.pivot.rows.map((pr) => (
                              <tr key={pr.rowKey} className="hover:bg-slate-50/70">
                                {result.pivot.rowFields.map((rf, idx) => (
                                  <td
                                    key={rf.key}
                                    className={`py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap ${
                                      idx === 0
                                        ? 'sticky left-0 z-10 bg-white border-r border-slate-200'
                                        : ''
                                    }`}
                                  >
                                    {pr.rowValues[rf.key] ?? '—'}
                                  </td>
                                ))}
                                {(result.pivot.columnKeys.length > 1 ||
                                (result.pivot.columnKeys.length === 1 &&
                                  result.pivot.columnKeys[0] !== 'All')) &&
                                  result.pivot.columnKeys.map((ck) =>
                                    result.pivot.valueHeaders.map((vh) => (
                                      <td
                                        key={`${pr.rowKey}__${ck}__${vh.id}`}
                                        className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700"
                                      >
                                        {formatMetricCell(
                                          pr.cells[ck]?.[vh.id],
                                          vh.aggregation,
                                        )}
                                      </td>
                                    )),
                                  )}
                                {result.pivot.valueHeaders.map((vh) => (
                                  <td
                                    key={`${pr.rowKey}__tot__${vh.id}`}
                                    className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 bg-blue-50/30"
                                  >
                                    {formatMetricCell(
                                      pr.rowTotals[vh.id],
                                      vh.aggregation,
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                          <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-semibold text-slate-900">
                            <tr>
                              {result.pivot.rowFields.map((rf, idx) => (
                                <td
                                  key={rf.key}
                                  className={`py-2.5 px-3 whitespace-nowrap ${
                                    idx === 0
                                      ? 'sticky left-0 z-10 bg-slate-100 border-r border-slate-200'
                                      : ''
                                  }`}
                                >
                                  {idx === 0 ? 'Grand Total' : ''}
                                </td>
                              ))}
                              {(result.pivot.columnKeys.length > 1 ||
                              (result.pivot.columnKeys.length === 1 &&
                                result.pivot.columnKeys[0] !== 'All')) &&
                                result.pivot.columnKeys.map((ck) =>
                                  result.pivot.valueHeaders.map((vh) => (
                                    <td
                                      key={`gt_${ck}_${vh.id}`}
                                      className="py-2.5 px-3 text-right font-mono tabular-nums"
                                    >
                                      {formatMetricCell(
                                        result.pivot.columnTotals[ck]?.[vh.id],
                                        vh.aggregation,
                                      )}
                                    </td>
                                  )),
                                )}
                              {result.pivot.valueHeaders.map((vh) => (
                                <td
                                  key={`gt_tot_${vh.id}`}
                                  className="py-2.5 px-3 text-right font-mono tabular-nums text-blue-900"
                                >
                                  {formatMetricCell(
                                    result.pivot.grandTotals[vh.id],
                                    vh.aggregation,
                                  )}
                                </td>
                              ))}
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    )}

                    {result.pivot.totalPages > 1 ? (
                      <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                        <span>
                          Page {result.pivot.page} of {result.pivot.totalPages} (
                          {result.pivot.totalPivotRows} groups)
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            disabled={result.pivot.page <= 1 || executing}
                            onClick={() =>
                              void executeAnalysis({
                                pageOverride: result.pivot.page - 1,
                              })
                            }
                            className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            disabled={
                              result.pivot.page >= result.pivot.totalPages ||
                              executing
                            }
                            onClick={() =>
                              void executeAnalysis({
                                pageOverride: result.pivot.page + 1,
                              })
                            }
                            className="px-3 py-1.5 bg-white border border-slate-300 rounded-md disabled:opacity-40"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* STEP 7: CHART BUILDER */}
                  <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                      <div className="flex items-center gap-2">
                        <BarChart3 className="w-4 h-4 text-blue-700" />
                        <h3 className="text-base font-semibold text-slate-900">
                          7. Chart Builder
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <label className="inline-flex items-center gap-1.5 text-slate-700">
                          <input
                            type="checkbox"
                            checked={chartConfig.showLegend}
                            onChange={(e) =>
                              setChartConfig((prev) => ({
                                ...prev,
                                showLegend: e.target.checked,
                              }))
                            }
                          />
                          <span>Show Legend</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-slate-700">
                          <input
                            type="checkbox"
                            checked={chartConfig.showDataLabels}
                            onChange={(e) =>
                              setChartConfig((prev) => ({
                                ...prev,
                                showDataLabels: e.target.checked,
                              }))
                            }
                          />
                          <span>Show Data Labels</span>
                        </label>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">
                          Chart Title
                        </label>
                        <input
                          type="text"
                          value={chartConfig.title}
                          onChange={(e) =>
                            setChartConfig((prev) => ({
                              ...prev,
                              title: e.target.value,
                            }))
                          }
                          className="w-full min-h-[36px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                      </div>

                      <div>
                        <label className="block font-medium text-slate-700 mb-1">
                          Chart Type (8 Supported)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {CHART_TYPES.map((ct) => (
                            <button
                              key={ct.value}
                              type="button"
                              onClick={() => {
                                setChartConfig((prev) => ({
                                  ...prev,
                                  chartType: ct.value,
                                }));
                              }}
                              className={`px-2.5 py-1.5 rounded-md border transition-colors ${
                                chartConfig.chartType === ct.value
                                  ? 'bg-blue-700 text-white border-blue-700 font-medium'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {ct.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={executing}
                        onClick={() => void executeAnalysis({ bypassCache: false })}
                        className="min-h-[34px] px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg"
                      >
                        Sync Chart Projection
                      </button>
                    </div>

                    <AnalysisChartCanvas
                      projection={{
                        ...result.chart,
                        chartType: chartConfig.chartType,
                        title: chartConfig.title || result.chart.title,
                      }}
                      showLegend={chartConfig.showLegend}
                      showDataLabels={chartConfig.showDataLabels}
                    />
                  </section>
                </section>
              ) : null}

              {/* STEP 8: SAVE & EXPORT */}
              <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Save Analysis */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <Save className="w-4 h-4 text-blue-700" />
                    <h3 className="text-base font-semibold text-slate-900">
                      8a. Save Pivot Configuration
                    </h3>
                  </div>

                  {!canCreateAnalysis ? (
                    <p className="text-xs text-slate-500">
                      Your role does not include analysis:create permission to save configurations.
                    </p>
                  ) : (
                    <div className="space-y-3 text-xs">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">
                          Analysis Title
                        </label>
                        <input
                          type="text"
                          value={saveTitle}
                          onChange={(e) => setSaveTitle(e.target.value)}
                          placeholder="Q1 Regional Collection Summary"
                          className="w-full min-h-[38px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">
                          Description (optional)
                        </label>
                        <textarea
                          rows={2}
                          value={saveDescription}
                          onChange={(e) => setSaveDescription(e.target.value)}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
                        />
                      </div>
                      {isAdmin ? (
                        <div>
                          <label className="block font-medium text-slate-700 mb-1">
                            Visibility Scope
                          </label>
                          <select
                            value={saveScope}
                            onChange={(e) =>
                              setSaveScope(e.target.value as SavedAnalysisScope)
                            }
                            className="w-full min-h-[36px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg"
                          >
                            <option value="private">Private (Creator &amp; Admins)</option>
                            <option value="organization">
                              Organization Shared
                            </option>
                          </select>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap gap-2 pt-1">
                        {loadedSavedAnalysis ? (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleSaveAnalysis(false)}
                            className="min-h-[38px] px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg"
                          >
                            {saving ? 'Saving...' : 'Update Saved Analysis'}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveAnalysis(true)}
                          className="min-h-[38px] px-4 py-1.5 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg"
                        >
                          {loadedSavedAnalysis ? 'Save as New' : 'Save Analysis'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Export via Module 006 */}
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-blue-700" />
                    <h3 className="text-base font-semibold text-slate-900">
                      8b. Export Report
                    </h3>
                  </div>

                  {!canExportAnalysis ? (
                    <p className="text-xs text-slate-500">
                      Exporting requires analysis:export, reports:export, and org:exports:create permissions.
                    </p>
                  ) : (
                    <div className="space-y-3 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-medium text-slate-700 mb-1">
                            Format
                          </label>
                          <select
                            value={exportFormat}
                            onChange={(e) =>
                              setExportFormat(
                                e.target.value as 'xlsx' | 'csv' | 'pdf',
                              )
                            }
                            className="w-full min-h-[38px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
                          >
                            <option value="xlsx">
                              Excel (.xlsx · Info + Pivot + Chart Summary)
                            </option>
                            <option value="csv">CSV (.csv · Pivot Table)</option>
                            <option value="pdf">
                              PDF Report (.pdf · Branded Header &amp; Totals)
                            </option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-medium text-slate-700 mb-1">
                            Export Title
                          </label>
                          <input
                            type="text"
                            value={exportTitle}
                            onChange={(e) => setExportTitle(e.target.value)}
                            className="w-full min-h-[38px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
                          />
                        </div>
                      </div>

                      {exportFormat === 'pdf' ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block font-medium text-slate-700 mb-1">
                              PDF Orientation
                            </label>
                            <select
                              value={exportOrientation}
                              onChange={(e) =>
                                setExportOrientation(
                                  e.target.value as 'portrait' | 'landscape',
                                )
                              }
                              className="w-full min-h-[36px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg"
                            >
                              <option value="landscape">Landscape</option>
                              <option value="portrait">Portrait</option>
                            </select>
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 mb-1">
                              Subtitle (optional)
                            </label>
                            <input
                              type="text"
                              value={exportSubtitle}
                              onChange={(e) => setExportSubtitle(e.target.value)}
                              className="w-full min-h-[36px] px-3 py-1.5 bg-white border border-slate-300 rounded-lg"
                            />
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <button
                          type="button"
                          disabled={exporting}
                          onClick={() => void handleExportReport()}
                          className="min-h-[38px] inline-flex items-center gap-2 px-4 py-1.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg"
                        >
                          <FileSpreadsheet className="w-4 h-4" />
                          <span>
                            {exporting ? 'Generating...' : 'Generate Export'}
                          </span>
                        </button>

                        {lastExportJob?.status === 'COMPLETED' &&
                        lastExportJob.outputFileId ? (
                          <button
                            type="button"
                            onClick={() => void handleDownloadExportJob(lastExportJob)}
                            className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>
                              Download {lastExportJob.exportCode}.
                              {lastExportJob.format}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            </>
          ) : null}
        </div>
      ) : null}

      {/* TAB 3: SAVED ANALYSES */}
      {activeTab === 'saved' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={savedSearch}
                onChange={(e) => setSavedSearch(e.target.value)}
                placeholder="Search saved analyses..."
                className="min-h-[38px] pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <select
              aria-label="Filter saved analyses by scope"
              value={savedScopeFilter}
              onChange={(e) =>
                setSavedScopeFilter(
                  e.target.value as 'all' | SavedAnalysisScope,
                )
              }
              className="min-h-[38px] px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="all">All Accessible</option>
              <option value="private">Private</option>
              <option value="organization">Organization Shared</option>
            </select>
          </div>

          {filteredSaved.length === 0 ? (
            <EmptyState
              title="No saved analyses found"
              description="Build a pivot table in the Analysis Builder and save it to reuse or share across your organization."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Title &amp; Dataset</th>
                      <th className="py-3 px-4">Scope</th>
                      <th className="py-3 px-4">Approval</th>
                      <th className="py-3 px-4">Updated</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSaved.map((item) => {
                      const canDeleteItem =
                        canDeleteAnyAnalysis ||
                        (canCreateAnalysis && item.scope === 'private');
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/60">
                          <td className="py-3 px-4">
                            <p className="font-medium text-slate-900">
                              {item.title}
                            </p>
                            <p className="text-xs text-slate-500">
                              {item.datasetName} ·{' '}
                              {SOURCE_TYPE_LABELS[item.datasetSourceType]}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-xs capitalize text-slate-700">
                            {item.scope}
                          </td>
                          <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                            {item.approvalStatus}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                            {formatDateTime(item.updatedAt)}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleOpenSavedAnalysis(item)}
                                className="px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                              >
                                Open
                              </button>
                              {canCreateAnalysis ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleSubmitSavedToAdmin(item)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-indigo-800 bg-indigo-50 hover:bg-indigo-100 rounded-md"
                                  >
                                    <Send className="w-3 h-3" />
                                    <span>
                                      {item.linkedSubmissionId ? 'Resubmit' : 'Submit to Admin'}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDuplicateSaved(item)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                                  >
                                    <Copy className="w-3 h-3" />
                                    <span>Duplicate</span>
                                  </button>
                                </>
                              ) : null}
                              {canApproveAnalysis &&
                              item.approvalStatus !== 'APPROVED' ? (
                                <button
                                  type="button"
                                  onClick={() => void handleApproveSaved(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-md"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Approve</span>
                                </button>
                              ) : null}
                              {canDeleteItem ? (
                                confirmDeleteId === item.id ? (
                                  <span className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSaved(item)}
                                      className="px-2.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md"
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(null)}
                                      className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(item.id)}
                                    className="p-1.5 text-red-600 hover:text-red-800"
                                    aria-label={`Delete ${item.title}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* TAB 4: ANALYSIS RUN HISTORY */}
      {activeTab === 'history' ? (
        !runsPage || runsPage.items.length === 0 ? (
          <EmptyState
            title="No analysis runs recorded yet"
            description="Run a pivot analysis in the Analysis Builder to track execution metrics and inspect snapshots."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Run Code</th>
                    <th className="py-3 px-4">Dataset Source</th>
                    <th className="py-3 px-4 text-right">Rows</th>
                    <th className="py-3 px-4 text-right">Duration</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Executed</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {runsPage.items.map((run) => (
                    <tr key={run.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900">
                        {run.runCode}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">
                        {SOURCE_TYPE_LABELS[run.datasetSourceType]} · #
                        {run.datasetRefId}
                        {run.savedAnalysisTitle ? (
                          <span className="block text-slate-500">
                            {run.savedAnalysisTitle}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700">
                        {run.filteredRows} / {run.totalSourceRows}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700">
                        {run.executionMs} ms
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                        {run.status}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                        {formatDateTime(run.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {run.status === 'COMPLETED' ? (
                          <button
                            type="button"
                            onClick={() => void handleInspectRunSnapshot(run)}
                            className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                          >
                            Inspect Snapshot
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : null}

      {/* TAB 5: EXPORTS */}
      {activeTab === 'exports' ? (
        !exportsPage || exportsPage.items.length === 0 ? (
          <EmptyState
            title="No M2 Analysis exports yet"
            description="Generate an Excel, CSV, or PDF export from Step 8 of the Analysis Builder."
          />
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Export Report</th>
                    <th className="py-3 px-4">Format</th>
                    <th className="py-3 px-4">Pivot Rows</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Created</th>
                    <th className="py-3 px-4 text-right">Download</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {exportsPage.items.map((job) => (
                    <tr key={job.id} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900">{job.title}</p>
                        <p className="font-mono text-xs text-slate-500">
                          {job.exportCode}
                        </p>
                      </td>
                      <td className="py-3 px-4 uppercase text-xs font-semibold text-slate-700">
                        {job.format}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-700">
                        {job.rowCount ?? '—'}
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                        {job.status}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                        {formatDateTime(job.createdAt)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {job.status === 'COMPLETED' && job.outputFileId ? (
                          <button
                            type="button"
                            onClick={() => void handleDownloadExportJob(job)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download</span>
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}
