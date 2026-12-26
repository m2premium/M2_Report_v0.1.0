export type AnalysisSourceType =
  | 'collect_form'
  | 'approved_submissions'
  | 'validation_job'
  | 'stored_excel'
  | 'stored_csv'
  | 'saved_analysis';

export type AnalysisFieldType =
  | 'number'
  | 'text'
  | 'date'
  | 'categorical'
  | 'boolean';

export type AnalysisAggregationMethod =
  | 'COUNT'
  | 'SUM'
  | 'AVERAGE'
  | 'MINIMUM'
  | 'MAXIMUM'
  | 'DISTINCT_COUNT'
  | 'PERCENTAGE';

export type AnalysisTimeGranularity =
  | 'day'
  | 'week'
  | 'month'
  | 'quarter'
  | 'year';

export type AnalysisFilterOperator =
  | 'eq'
  | 'neq'
  | 'in'
  | 'contains'
  | 'gte'
  | 'lte'
  | 'between'
  | 'is_null'
  | 'not_null';

export type AnalysisChartType =
  | 'bar'
  | 'horizontal_bar'
  | 'line'
  | 'pie'
  | 'doughnut'
  | 'area'
  | 'stacked_bar'
  | 'grouped_bar';

export type SavedAnalysisScope = 'private' | 'organization';
export type AnalysisApprovalStatus = 'DRAFT' | 'APPROVED';
export type AnalysisRunStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface AnalysisFieldDefinition {
  readonly key: string;
  readonly label: string;
  readonly type: AnalysisFieldType;
  readonly nullable: boolean;
  readonly distinctCountEstimate?: number;
  readonly sampleValues?: readonly string[];
  readonly minNumber?: number | null;
  readonly maxNumber?: number | null;
  readonly minDate?: string | null;
  readonly maxDate?: string | null;
}

export interface AnalysisDataSourceSummary {
  readonly sourceType: AnalysisSourceType;
  readonly sourceId: string;
  readonly datasetName: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly formOrSourceName: string;
  readonly recordCount: number;
  readonly fieldCount: number;
  readonly dateRange: {
    readonly min: string | null;
    readonly max: string | null;
    readonly dateFieldKey: string | null;
  };
  readonly dataVersion: string;
  readonly approvalStatus: string;
  readonly centralReportingEligible: boolean;
  readonly supportsApprovedOnlyToggle: boolean;
  readonly updatedAt: string;
}

export interface AnalysisDataSourceSchema extends AnalysisDataSourceSummary {
  readonly fields: readonly AnalysisFieldDefinition[];
  readonly previewRows: readonly Record<string, unknown>[];
}

export interface AnalysisValueIndicator {
  readonly id: string;
  readonly fieldKey: string;
  readonly label?: string;
  readonly aggregation: AnalysisAggregationMethod;
  readonly percentageBasis?: 'grand_total' | 'row_total';
}

export interface AnalysisTimeSeriesConfig {
  readonly enabled: boolean;
  readonly dateFieldKey: string;
  readonly granularity: AnalysisTimeGranularity;
  readonly comparePreviousPeriod?: boolean;
}

export interface AnalysisPivotConfig {
  readonly rows: readonly string[];
  readonly columns: readonly string[];
  readonly values: readonly AnalysisValueIndicator[];
  readonly timeSeries?: AnalysisTimeSeriesConfig | null;
  readonly includeTotals?: boolean;
  readonly sortBy?: {
    readonly key: string;
    readonly direction: 'asc' | 'desc';
  } | null;
}

export interface AnalysisFilterRule {
  readonly id: string;
  readonly fieldKey: string;
  readonly operator: AnalysisFilterOperator;
  readonly value?: string | number | boolean | null;
  readonly valueTo?: string | number | null;
  readonly values?: readonly string[];
}

export interface AnalysisFilterConfig {
  readonly approvedOnly?: boolean;
  readonly dateRange?: {
    readonly fieldKey?: string | null;
    readonly from?: string | null;
    readonly to?: string | null;
  } | null;
  readonly rules: readonly AnalysisFilterRule[];
}

export interface AnalysisChartConfig {
  readonly chartType: AnalysisChartType;
  readonly title: string;
  readonly categoryFieldKey?: string | null;
  readonly indicatorIds?: readonly string[];
  readonly showLegend: boolean;
  readonly showDataLabels: boolean;
  readonly orientation?: 'vertical' | 'horizontal';
}

export interface AnalysisPivotValueHeader {
  readonly id: string;
  readonly label: string;
  readonly fieldKey: string;
  readonly aggregation: AnalysisAggregationMethod;
}

export interface AnalysisPivotOutputRow {
  readonly rowKey: string;
  readonly rowValues: Record<string, string>;
  readonly cells: Record<string, Record<string, number | null>>;
  readonly rowTotals: Record<string, number | null>;
  readonly recordCount: number;
}

export interface AnalysisStatisticalSummary {
  readonly totalSourceRows: number;
  readonly filteredRows: number;
  readonly uniqueRecords: number;
  readonly validCount?: number | null;
  readonly invalidCount?: number | null;
  readonly missingCounts: readonly {
    readonly fieldKey: string;
    readonly label: string;
    readonly missingCount: number;
    readonly missingPercent: number;
  }[];
  readonly numericStats: readonly {
    readonly fieldKey: string;
    readonly label: string;
    readonly count: number;
    readonly sum: number;
    readonly average: number;
    readonly min: number;
    readonly max: number;
  }[];
  readonly categoryDistributions: readonly {
    readonly fieldKey: string;
    readonly label: string;
    readonly buckets: readonly {
      readonly value: string;
      readonly count: number;
      readonly percent: number;
    }[];
  }[];
  readonly dateTrends?: {
    readonly dateFieldKey: string;
    readonly granularity: AnalysisTimeGranularity;
    readonly buckets: readonly {
      readonly period: string;
      readonly count: number;
      readonly previousCount?: number | null;
      readonly deltaPercent?: number | null;
    }[];
  } | null;
}

export interface AnalysisChartProjection {
  readonly chartType: AnalysisChartType;
  readonly title: string;
  readonly categories: readonly string[];
  readonly series: readonly {
    readonly id: string;
    readonly name: string;
    readonly data: readonly number[];
  }[];
  readonly timeSeriesComparison?: {
    readonly currentPeriodLabel: string;
    readonly previousPeriodLabel: string | null;
    readonly currentTotal: number;
    readonly previousTotal: number | null;
    readonly changePercent: number | null;
  } | null;
}

export interface AnalysisExecutionResult {
  readonly runId: string;
  readonly runCode: string;
  readonly status: AnalysisRunStatus;
  readonly cached: boolean;
  readonly executionMs: number;
  readonly source: AnalysisDataSourceSummary;
  readonly appliedFiltersSummary: readonly string[];
  readonly pivot: {
    readonly rowFields: readonly { readonly key: string; readonly label: string }[];
    readonly columnKeys: readonly string[];
    readonly valueHeaders: readonly AnalysisPivotValueHeader[];
    readonly rows: readonly AnalysisPivotOutputRow[];
    readonly grandTotals: Record<string, number | null>;
    readonly columnTotals: Record<string, Record<string, number | null>>;
    readonly page: number;
    readonly pageSize: number;
    readonly totalPivotRows: number;
    readonly totalPages: number;
  };
  readonly summary: AnalysisStatisticalSummary;
  readonly chart: AnalysisChartProjection;
}

export interface SavedAnalysisRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly createdByUserId: string;
  readonly createdByEmail?: string | null;
  readonly createdByName?: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly scope: SavedAnalysisScope;
  readonly datasetSourceType: AnalysisSourceType;
  readonly datasetRefId: string;
  readonly datasetName: string;
  readonly datasetVersion: string;
  readonly pivotConfig: AnalysisPivotConfig;
  readonly filterConfig: AnalysisFilterConfig;
  readonly chartConfig: AnalysisChartConfig;
  readonly lastSummary: AnalysisStatisticalSummary | null;
  readonly approvalStatus: AnalysisApprovalStatus;
  readonly approvedByUserId: string | null;
  readonly approvedAt: string | null;
  readonly linkedSubmissionId?: string | null;
  readonly lastRunAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AnalysisRunHistoryRecord {
  readonly id: string;
  readonly runCode: string;
  readonly organizationId: string;
  readonly savedAnalysisId: string | null;
  readonly savedAnalysisTitle?: string | null;
  readonly requestedByUserId: string;
  readonly requestedByEmail?: string | null;
  readonly datasetSourceType: AnalysisSourceType;
  readonly datasetRefId: string;
  readonly datasetVersion: string;
  readonly status: AnalysisRunStatus;
  readonly totalSourceRows: number;
  readonly filteredRows: number;
  readonly resultRowsCount: number;
  readonly executionMs: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
}

export interface AnalysisDashboardSummary {
  readonly totalDataSources: number;
  readonly collectSourcesCount: number;
  readonly approvedSubmissionsCount: number;
  readonly validationSourcesCount: number;
  readonly fileSourcesCount: number;
  readonly savedAnalysesCount: number;
  readonly recentRunsCount: number;
  readonly recentAnalyses: readonly SavedAnalysisRecord[];
  readonly recentRuns: readonly AnalysisRunHistoryRecord[];
}
