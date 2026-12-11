import type {
  AnalysisAggregationMethod,
  AnalysisChartConfig,
  AnalysisChartProjection,
  AnalysisChartType,
  AnalysisDataSourceSummary,
  AnalysisExecutionResult,
  AnalysisFieldDefinition,
  AnalysisFilterConfig,
  AnalysisFilterRule,
  AnalysisPivotConfig,
  AnalysisPivotOutputRow,
  AnalysisPivotValueHeader,
  AnalysisStatisticalSummary,
  AnalysisTimeGranularity,
  AnalysisValueIndicator,
} from '../../shared/types/analysis.ts';
import { ValidationError } from '../errors/AppError.ts';

const NUMERIC_ONLY_AGGS = new Set<AnalysisAggregationMethod>([
  'SUM',
  'AVERAGE',
  'MINIMUM',
  'MAXIMUM',
]);

const DEFAULT_VALUE_INDICATOR: AnalysisValueIndicator = {
  id: 'ind_count',
  fieldKey: '*',
  label: 'Record Count',
  aggregation: 'COUNT',
};

export function isNullishValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string' && val.trim() === '') return true;
  return false;
}

export function toNumericValue(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    if (!cleaned) return null;
    if (/^0\d+$/.test(cleaned)) {
      // Preserve leading-zero identifiers (account codes, phone numbers) as non-numeric
      return null;
    }
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export function toDateValue(val: unknown): Date | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val;
  }
  if (typeof val === 'number') return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) return null;
    if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed) && !/T\d{2}:\d{2}/.test(trimmed)) {
      return null;
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

export function formatCellDisplay(val: unknown): string {
  if (isNullishValue(val)) return '(Blank)';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (Array.isArray(val)) return val.map((v) => String(v)).join(', ');
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val).trim();
}

export function formatTimeBucket(
  date: Date,
  granularity: AnalysisTimeGranularity,
): string {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();

  if (granularity === 'year') {
    return String(year);
  }
  if (granularity === 'quarter') {
    const quarter = Math.floor((month - 1) / 3) + 1;
    return `${year}-Q${quarter}`;
  }
  if (granularity === 'month') {
    return `${year}-${String(month).padStart(2, '0')}`;
  }
  if (granularity === 'day') {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  // ISO week (YYYY-Www)
  const utc = new Date(Date.UTC(year, date.getUTCMonth(), day));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function getPreviousTimeBucketKey(
  periodKey: string,
  granularity: AnalysisTimeGranularity,
): string | null {
  if (granularity === 'year') {
    const y = Number(periodKey);
    return Number.isInteger(y) ? String(y - 1) : null;
  }
  if (granularity === 'quarter') {
    const m = /^(\d{4})-Q([1-4])$/.exec(periodKey);
    if (!m) return null;
    const y = Number(m[1]);
    const q = Number(m[2]);
    return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
  }
  if (granularity === 'month') {
    const m = /^(\d{4})-(\d{2})$/.exec(periodKey);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    return mo === 1
      ? `${y - 1}-12`
      : `${y}-${String(mo - 1).padStart(2, '0')}`;
  }
  if (granularity === 'day') {
    const d = new Date(`${periodKey}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  if (granularity === 'week') {
    const m = /^(\d{4})-W(\d{2})$/.exec(periodKey);
    if (!m) return null;
    const y = Number(m[1]);
    const w = Number(m[2]);
    // Approximate ISO week start by finding Jan 4 of y, then stepping (w - 2) weeks
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const dayNum = jan4.getUTCDay() || 7;
    const week1Monday = new Date(jan4);
    week1Monday.setUTCDate(jan4.getUTCDate() - (dayNum - 1));
    week1Monday.setUTCDate(week1Monday.getUTCDate() + (w - 2) * 7);
    return formatTimeBucket(week1Monday, 'week');
  }
  return null;
}

function parseFilterBoundDate(input: string, bound: 'start' | 'end'): Date | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const suffix = bound === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    const d = new Date(`${trimmed}${suffix}`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

const APPROVED_ROW_STATUSES = new Set([
  'APPROVED',
  'FORWARDING',
  'FORWARDED',
  'VALID',
  'COMPLETED',
]);

function matchesFilterRule(
  rowVal: unknown,
  rule: AnalysisFilterRule,
  fieldDef?: AnalysisFieldDefinition,
): boolean {
  if (rule.operator === 'is_null') {
    return isNullishValue(rowVal);
  }
  if (rule.operator === 'not_null') {
    return !isNullishValue(rowVal);
  }

  if (isNullishValue(rowVal)) {
    return false;
  }

  if (rule.operator === 'in') {
    const allowed = new Set(
      (rule.values ?? []).map((v) => String(v).trim().toLowerCase()),
    );
    return allowed.has(formatCellDisplay(rowVal).toLowerCase());
  }

  const rawDisplay = formatCellDisplay(rowVal);

  if (rule.operator === 'contains') {
    const needle = String(rule.value ?? '').trim().toLowerCase();
    return rawDisplay.toLowerCase().includes(needle);
  }

  if (rule.operator === 'eq' || rule.operator === 'neq') {
    let equal = false;
    if (fieldDef?.type === 'number') {
      const a = toNumericValue(rowVal);
      const b = toNumericValue(rule.value);
      equal = a !== null && b !== null ? a === b : rawDisplay.toLowerCase() === String(rule.value ?? '').trim().toLowerCase();
    } else if (fieldDef?.type === 'boolean') {
      equal = rawDisplay.toLowerCase() === String(rule.value ?? '').trim().toLowerCase();
    } else {
      equal = rawDisplay.toLowerCase() === String(rule.value ?? '').trim().toLowerCase();
    }
    return rule.operator === 'eq' ? equal : !equal;
  }

  if (
    rule.operator === 'gte' ||
    rule.operator === 'lte' ||
    rule.operator === 'between'
  ) {
    if (fieldDef?.type === 'date' || toDateValue(rowVal) !== null) {
      const rowDate = toDateValue(rowVal);
      if (!rowDate) return false;
      const fromDate =
        rule.value !== null && rule.value !== undefined
          ? parseFilterBoundDate(String(rule.value), 'start')
          : null;
      const toDate =
        rule.operator === 'between' &&
        rule.valueTo !== null &&
        rule.valueTo !== undefined
          ? parseFilterBoundDate(String(rule.valueTo), 'end')
          : rule.operator === 'lte' &&
              rule.value !== null &&
              rule.value !== undefined
            ? parseFilterBoundDate(String(rule.value), 'end')
            : null;

      if (rule.operator === 'gte') {
        return fromDate ? rowDate.getTime() >= fromDate.getTime() : false;
      }
      if (rule.operator === 'lte') {
        return toDate ? rowDate.getTime() <= toDate.getTime() : false;
      }
      return (
        (!fromDate || rowDate.getTime() >= fromDate.getTime()) &&
        (!toDate || rowDate.getTime() <= toDate.getTime())
      );
    }

    const rowNum = toNumericValue(rowVal);
    if (rowNum === null) return false;
    const minNum = toNumericValue(rule.value);
    const maxNum = toNumericValue(
      rule.operator === 'between' ? rule.valueTo : rule.value,
    );

    if (rule.operator === 'gte') {
      return minNum !== null ? rowNum >= minNum : false;
    }
    if (rule.operator === 'lte') {
      return maxNum !== null ? rowNum <= maxNum : false;
    }
    return (
      (minNum === null || rowNum >= minNum) &&
      (maxNum === null || rowNum <= maxNum)
    );
  }

  return true;
}

export function applyAnalysisFilters(input: {
  rows: readonly Record<string, unknown>[];
  fields: readonly AnalysisFieldDefinition[];
  filterConfig: AnalysisFilterConfig;
  defaultDateFieldKey?: string | null;
}): {
  filteredRows: Record<string, unknown>[];
  appliedFiltersSummary: string[];
} {
  const fieldMap = new Map(input.fields.map((f) => [f.key, f]));
  const summary: string[] = [];

  const dateRange = input.filterConfig.dateRange;
  const effectiveDateField =
    dateRange?.fieldKey?.trim() || input.defaultDateFieldKey || null;
  const fromDate =
    dateRange?.from && dateRange.from.trim()
      ? parseFilterBoundDate(dateRange.from, 'start')
      : null;
  const toDate =
    dateRange?.to && dateRange.to.trim()
      ? parseFilterBoundDate(dateRange.to, 'end')
      : null;

  if (input.filterConfig.approvedOnly) {
    summary.push('Approved / Verified records only');
  }
  if ((fromDate || toDate) && effectiveDateField) {
    summary.push(
      `Date (${effectiveDateField}): ${dateRange?.from || '...'} to ${dateRange?.to || '...'}`,
    );
  }
  for (const rule of input.filterConfig.rules) {
    const label = fieldMap.get(rule.fieldKey)?.label ?? rule.fieldKey;
    if (rule.operator === 'in') {
      summary.push(`${label} in [${(rule.values ?? []).join(', ')}]`);
    } else if (rule.operator === 'between') {
      summary.push(`${label} between ${rule.value ?? ''} and ${rule.valueTo ?? ''}`);
    } else if (rule.operator === 'is_null' || rule.operator === 'not_null') {
      summary.push(`${label} ${rule.operator === 'is_null' ? 'is blank' : 'is present'}`);
    } else {
      summary.push(`${label} ${rule.operator} "${rule.value ?? ''}"`);
    }
  }

  const filteredRows: Record<string, unknown>[] = [];
  for (const row of input.rows) {
    if (input.filterConfig.approvedOnly) {
      const candidateStatus = String(
        row.approvalStatus ?? row.overallStatus ?? row.status ?? '',
      )
        .trim()
        .toUpperCase();
      if (candidateStatus && !APPROVED_ROW_STATUSES.has(candidateStatus)) {
        continue;
      }
    }

    if ((fromDate || toDate) && effectiveDateField) {
      const rowDate = toDateValue(row[effectiveDateField]);
      if (!rowDate) {
        continue;
      }
      if (fromDate && rowDate.getTime() < fromDate.getTime()) {
        continue;
      }
      if (toDate && rowDate.getTime() > toDate.getTime()) {
        continue;
      }
    }

    let matchedAll = true;
    for (const rule of input.filterConfig.rules) {
      if (!matchesFilterRule(row[rule.fieldKey], rule, fieldMap.get(rule.fieldKey))) {
        matchedAll = false;
        break;
      }
    }
    if (matchedAll) {
      filteredRows.push(row);
    }
  }

  return { filteredRows, appliedFiltersSummary: summary };
}

export function validatePivotConfiguration(
  fields: readonly AnalysisFieldDefinition[],
  pivotConfig: AnalysisPivotConfig,
): { normalizedIndicators: AnalysisValueIndicator[] } {
  const fieldMap = new Map(fields.map((f) => [f.key, f]));

  for (const rowKey of pivotConfig.rows) {
    if (!fieldMap.has(rowKey)) {
      throw new ValidationError(
        `Row dimension "${rowKey}" does not exist in the selected dataset.`,
      );
    }
  }

  for (const colKey of pivotConfig.columns) {
    if (!fieldMap.has(colKey)) {
      throw new ValidationError(
        `Column dimension "${colKey}" does not exist in the selected dataset.`,
      );
    }
  }

  if (pivotConfig.timeSeries?.enabled) {
    const tsField = fieldMap.get(pivotConfig.timeSeries.dateFieldKey);
    if (!tsField) {
      throw new ValidationError(
        `Time-series date field "${pivotConfig.timeSeries.dateFieldKey}" was not found in the selected dataset.`,
      );
    }
    if (tsField.type !== 'date') {
      throw new ValidationError(
        `Time-series grouping requires a date/timestamp field, but "${tsField.label}" is of type "${tsField.type}".`,
      );
    }
  }

  const indicators =
    pivotConfig.values.length > 0
      ? [...pivotConfig.values]
      : [DEFAULT_VALUE_INDICATOR];

  const normalizedIndicators: AnalysisValueIndicator[] = indicators.map(
    (ind, idx) => {
      const id = ind.id?.trim() || `ind_${idx + 1}`;
      if (ind.fieldKey !== '*') {
        const f = fieldMap.get(ind.fieldKey);
        if (!f) {
          throw new ValidationError(
            `Value indicator field "${ind.fieldKey}" does not exist in the selected dataset.`,
          );
        }
        if (NUMERIC_ONLY_AGGS.has(ind.aggregation) && f.type !== 'number') {
          throw new ValidationError(
            `Aggregation "${ind.aggregation}" requires a numeric field, but "${f.label}" (${f.key}) has detected type "${f.type}". Use COUNT, DISTINCT_COUNT, or PERCENTAGE instead.`,
          );
        }
        return {
          ...ind,
          id,
          label: ind.label?.trim() || `${ind.aggregation} (${f.label})`,
        };
      }

      if (ind.aggregation !== 'COUNT' && ind.aggregation !== 'PERCENTAGE') {
        throw new ValidationError(
          `Aggregation "${ind.aggregation}" requires a specific numeric dataset field rather than "*".`,
        );
      }

      return {
        ...ind,
        id,
        label:
          ind.label?.trim() ||
          (ind.aggregation === 'PERCENTAGE' ? 'Share (%)' : 'Record Count'),
      };
    },
  );

  return { normalizedIndicators };
}

function computeBucketMetricValue(
  rows: readonly Record<string, unknown>[],
  indicator: AnalysisValueIndicator,
  grandCount: number,
  grandSumByIndicator: number,
  rowTotalBasis: number | null,
): number | null {
  if (indicator.aggregation === 'COUNT') {
    if (indicator.fieldKey === '*') {
      return rows.length;
    }
    let count = 0;
    for (const r of rows) {
      if (!isNullishValue(r[indicator.fieldKey])) count += 1;
    }
    return count;
  }

  if (indicator.aggregation === 'DISTINCT_COUNT') {
    if (indicator.fieldKey === '*') return rows.length;
    const uniq = new Set<string>();
    for (const r of rows) {
      if (!isNullishValue(r[indicator.fieldKey])) {
        uniq.add(formatCellDisplay(r[indicator.fieldKey]));
      }
    }
    return uniq.size;
  }

  if (indicator.aggregation === 'PERCENTAGE') {
    let numerator = 0;
    if (indicator.fieldKey === '*') {
      numerator = rows.length;
    } else {
      for (const r of rows) {
        const num = toNumericValue(r[indicator.fieldKey]);
        if (num !== null) {
          numerator += num;
        } else if (!isNullishValue(r[indicator.fieldKey])) {
          numerator += 1;
        }
      }
    }
    const denominator =
      indicator.percentageBasis === 'row_total' && rowTotalBasis !== null
        ? rowTotalBasis
        : indicator.fieldKey === '*'
          ? grandCount
          : grandSumByIndicator;
    if (!denominator || denominator <= 0) {
      return 0;
    }
    return Math.round((numerator / denominator) * 10000) / 100;
  }

  // Numeric aggregations: SUM, AVERAGE, MINIMUM, MAXIMUM
  let sum = 0;
  let count = 0;
  let min: number | null = null;
  let max: number | null = null;

  for (const r of rows) {
    const num = toNumericValue(r[indicator.fieldKey]);
    if (num === null) continue;
    sum += num;
    count += 1;
    if (min === null || num < min) min = num;
    if (max === null || num > max) max = num;
  }

  if (count === 0) return null;
  if (indicator.aggregation === 'SUM') return Math.round(sum * 10000) / 10000;
  if (indicator.aggregation === 'AVERAGE') {
    return Math.round((sum / count) * 10000) / 10000;
  }
  if (indicator.aggregation === 'MINIMUM') return min;
  return max;
}

export function computeStatisticalSummary(input: {
  totalSourceRows: number;
  filteredRows: readonly Record<string, unknown>[];
  fields: readonly AnalysisFieldDefinition[];
  timeSeries?: AnalysisPivotConfig['timeSeries'];
  defaultDateFieldKey?: string | null;
}): AnalysisStatisticalSummary {
  const rows = input.filteredRows;
  const uniqueHashes = new Set<string>();
  for (const r of rows) {
    if (r.recordCode) {
      uniqueHashes.add(String(r.recordCode));
    } else if (r.submissionId) {
      uniqueHashes.add(String(r.submissionId));
    } else if (r.rowNumber !== undefined) {
      uniqueHashes.add(
        `${r.rowNumber}|${r.accountNumberMasked ?? ''}|${r.accountName ?? ''}`,
      );
    } else {
      uniqueHashes.add(JSON.stringify(r));
    }
  }

  let validCount: number | null = null;
  let invalidCount: number | null = null;
  const hasValidationOrApprovalField = rows.some(
    (r) =>
      typeof r.overallStatus === 'string' ||
      typeof r.approvalStatus === 'string',
  );
  if (hasValidationOrApprovalField) {
    let v = 0;
    let inv = 0;
    for (const r of rows) {
      const s = String(r.overallStatus ?? r.approvalStatus ?? '')
        .trim()
        .toUpperCase();
      if (['VALID', 'APPROVED', 'FORWARDED', 'FORWARDING'].includes(s)) {
        v += 1;
      } else if (
        ['FAILED', 'REJECTED', 'VERIFICATION_UNAVAILABLE', 'FORWARD_FAILED'].includes(s)
      ) {
        inv += 1;
      }
    }
    validCount = v;
    invalidCount = inv;
  }

  const missingCounts = input.fields.slice(0, 12).map((f) => {
    let missing = 0;
    for (const r of rows) {
      if (isNullishValue(r[f.key])) missing += 1;
    }
    const missingPercent =
      rows.length > 0 ? Math.round((missing / rows.length) * 1000) / 10 : 0;
    return {
      fieldKey: f.key,
      label: f.label,
      missingCount: missing,
      missingPercent,
    };
  });

  const numericStats = input.fields
    .filter((f) => f.type === 'number')
    .slice(0, 10)
    .map((f) => {
      let count = 0;
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      for (const r of rows) {
        const num = toNumericValue(r[f.key]);
        if (num === null) continue;
        count += 1;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
      if (count === 0) {
        return {
          fieldKey: f.key,
          label: f.label,
          count: 0,
          sum: 0,
          average: 0,
          min: 0,
          max: 0,
        };
      }
      return {
        fieldKey: f.key,
        label: f.label,
        count,
        sum: Math.round(sum * 10000) / 10000,
        average: Math.round((sum / count) * 10000) / 10000,
        min,
        max,
      };
    });

  const categoryDistributions = input.fields
    .filter((f) => f.type === 'categorical' || f.type === 'boolean')
    .slice(0, 4)
    .map((f) => {
      const counts = new Map<string, number>();
      for (const r of rows) {
        const display = formatCellDisplay(r[f.key]);
        counts.set(display, (counts.get(display) ?? 0) + 1);
      }
      const buckets = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([value, count]) => ({
          value,
          count,
          percent:
            rows.length > 0 ? Math.round((count / rows.length) * 1000) / 10 : 0,
        }));
      return {
        fieldKey: f.key,
        label: f.label,
        buckets,
      };
    });

  const dateFieldKey =
    input.timeSeries?.enabled && input.timeSeries.dateFieldKey
      ? input.timeSeries.dateFieldKey
      : input.defaultDateFieldKey ??
        input.fields.find((f) => f.type === 'date')?.key ??
        null;
  const granularity: AnalysisTimeGranularity =
    input.timeSeries?.enabled && input.timeSeries.granularity
      ? input.timeSeries.granularity
      : 'month';

  let dateTrends: AnalysisStatisticalSummary['dateTrends'] = null;
  if (dateFieldKey) {
    const periodCounts = new Map<string, number>();
    for (const r of rows) {
      const d = toDateValue(r[dateFieldKey]);
      if (!d) continue;
      const bucket = formatTimeBucket(d, granularity);
      periodCounts.set(bucket, (periodCounts.get(bucket) ?? 0) + 1);
    }
    if (periodCounts.size > 0) {
      const sortedPeriods = Array.from(periodCounts.keys()).sort((a, b) =>
        a.localeCompare(b),
      );
      dateTrends = {
        dateFieldKey,
        granularity,
        buckets: sortedPeriods.map((period) => {
          const count = periodCounts.get(period) ?? 0;
          const prevKey = getPreviousTimeBucketKey(period, granularity);
          const prevCount =
            prevKey && periodCounts.has(prevKey)
              ? (periodCounts.get(prevKey) ?? null)
              : null;
          const deltaPercent =
            prevCount !== null && prevCount > 0
              ? Math.round(((count - prevCount) / prevCount) * 1000) / 10
              : null;
          return {
            period,
            count,
            previousCount: prevCount,
            deltaPercent,
          };
        }),
      };
    }
  }

  return {
    totalSourceRows: input.totalSourceRows,
    filteredRows: rows.length,
    uniqueRecords: uniqueHashes.size,
    validCount,
    invalidCount,
    missingCounts,
    numericStats,
    categoryDistributions,
    dateTrends,
  };
}

export function executeAnalysisEngine(input: {
  runId?: string;
  runCode?: string;
  source: AnalysisDataSourceSummary;
  fields: readonly AnalysisFieldDefinition[];
  rows: readonly Record<string, unknown>[];
  pivotConfig: AnalysisPivotConfig;
  filterConfig: AnalysisFilterConfig;
  chartConfig: AnalysisChartConfig;
  page?: number;
  pageSize?: number;
}): Omit<AnalysisExecutionResult, 'cached' | 'executionMs'> {
  const { normalizedIndicators } = validatePivotConfiguration(
    input.fields,
    input.pivotConfig,
  );

  const { filteredRows, appliedFiltersSummary } = applyAnalysisFilters({
    rows: input.rows,
    fields: input.fields,
    filterConfig: input.filterConfig,
    defaultDateFieldKey: input.source.dateRange.dateFieldKey,
  });

  const fieldMap = new Map(input.fields.map((f) => [f.key, f]));
  const rowKeys = [...input.pivotConfig.rows];
  const colKeys = [...input.pivotConfig.columns];
  const tsEnabled = Boolean(
    input.pivotConfig.timeSeries?.enabled &&
      input.pivotConfig.timeSeries.dateFieldKey,
  );
  const tsField = input.pivotConfig.timeSeries?.dateFieldKey ?? '';
  const tsGranularity: AnalysisTimeGranularity =
    input.pivotConfig.timeSeries?.granularity ?? 'month';

  const summary = computeStatisticalSummary({
    totalSourceRows: input.rows.length,
    filteredRows,
    fields: input.fields,
    timeSeries: input.pivotConfig.timeSeries,
    defaultDateFieldKey: input.source.dateRange.dateFieldKey,
  });

  // Precompute grand denominators for PERCENTAGE indicators
  const grandTotalsDenominator = new Map<string, number>();
  for (const ind of normalizedIndicators) {
    if (ind.fieldKey === '*') {
      grandTotalsDenominator.set(ind.id, filteredRows.length);
    } else {
      let sum = 0;
      for (const r of filteredRows) {
        const num = toNumericValue(r[ind.fieldKey]);
        if (num !== null) {
          sum += num;
        } else if (!isNullishValue(r[ind.fieldKey])) {
          sum += 1;
        }
      }
      grandTotalsDenominator.set(ind.id, sum);
    }
  }

  // Group filtered rows into (rowTuple -> colTuple -> row[])
  interface RowGroupAccumulator {
    rowValues: Record<string, string>;
    allRows: Record<string, unknown>[];
    byColKey: Map<string, Record<string, unknown>[]>;
  }

  const rowGroups = new Map<string, RowGroupAccumulator>();
  const colKeySet = new Set<string>();
  const rowsByCol = new Map<string, Record<string, unknown>[]>();

  const deriveColBucket = (row: Record<string, unknown>): string => {
    const parts: string[] = [];
    if (tsEnabled) {
      const d = toDateValue(row[tsField]);
      parts.push(d ? formatTimeBucket(d, tsGranularity) : '(No Date)');
    }
    for (const ck of colKeys) {
      parts.push(formatCellDisplay(row[ck]));
    }
    return parts.length > 0 ? parts.join(' / ') : 'All';
  };

  for (const r of filteredRows) {
    const rowValues: Record<string, string> = {};
    const rowParts: string[] = [];
    if (rowKeys.length === 0) {
      rowValues['__all'] = 'All Records';
      rowParts.push('All Records');
    } else {
      for (const rk of rowKeys) {
        const display = formatCellDisplay(r[rk]);
        rowValues[rk] = display;
        rowParts.push(display);
      }
    }
    const rowCompositeKey = rowParts.join(' | ');
    const colBucket = deriveColBucket(r);
    colKeySet.add(colBucket);

    let group = rowGroups.get(rowCompositeKey);
    if (!group) {
      group = {
        rowValues,
        allRows: [],
        byColKey: new Map(),
      };
      rowGroups.set(rowCompositeKey, group);
    }
    group.allRows.push(r);
    const cellRows = group.byColKey.get(colBucket) ?? [];
    cellRows.push(r);
    group.byColKey.set(colBucket, cellRows);

    const colAll = rowsByCol.get(colBucket) ?? [];
    colAll.push(r);
    rowsByCol.set(colBucket, colAll);
  }

  const columnKeys =
    colKeySet.size > 0
      ? Array.from(colKeySet).sort((a, b) => a.localeCompare(b))
      : ['All'];

  const pivotRows: AnalysisPivotOutputRow[] = Array.from(
    rowGroups.entries(),
  ).map(([rowKey, group]) => {
    const rowTotals: Record<string, number | null> = {};
    const rowPercentageBase = new Map<string, number>();

    for (const ind of normalizedIndicators) {
      if (ind.fieldKey === '*') {
        rowPercentageBase.set(ind.id, group.allRows.length);
      } else {
        let sum = 0;
        for (const r of group.allRows) {
          const n = toNumericValue(r[ind.fieldKey]);
          if (n !== null) sum += n;
          else if (!isNullishValue(r[ind.fieldKey])) sum += 1;
        }
        rowPercentageBase.set(ind.id, sum);
      }
      rowTotals[ind.id] = computeBucketMetricValue(
        group.allRows,
        ind,
        filteredRows.length,
        grandTotalsDenominator.get(ind.id) ?? 0,
        rowPercentageBase.get(ind.id) ?? null,
      );
    }

    const cells: Record<string, Record<string, number | null>> = {};
    for (const colKey of columnKeys) {
      const bucketRows = group.byColKey.get(colKey) ?? [];
      const metricValues: Record<string, number | null> = {};
      for (const ind of normalizedIndicators) {
        if (bucketRows.length === 0) {
          metricValues[ind.id] =
            ind.aggregation === 'COUNT' || ind.aggregation === 'PERCENTAGE'
              ? 0
              : null;
        } else {
          metricValues[ind.id] = computeBucketMetricValue(
            bucketRows,
            ind,
            filteredRows.length,
            grandTotalsDenominator.get(ind.id) ?? 0,
            rowPercentageBase.get(ind.id) ?? null,
          );
        }
      }
      cells[colKey] = metricValues;
    }

    return {
      rowKey,
      rowValues: group.rowValues,
      cells,
      rowTotals,
      recordCount: group.allRows.length,
    };
  });

  // Sort pivot rows cleanly
  const sortBy = input.pivotConfig.sortBy;
  pivotRows.sort((a, b) => {
    if (sortBy?.key) {
      const dir = sortBy.direction === 'asc' ? 1 : -1;
      if (sortBy.key === '__rowKey') {
        return a.rowKey.localeCompare(b.rowKey) * dir;
      }
      const va = a.rowTotals[sortBy.key] ?? -Infinity;
      const vb = b.rowTotals[sortBy.key] ?? -Infinity;
      return (va - vb) * dir;
    }
    return b.recordCount - a.recordCount;
  });

  const grandTotals: Record<string, number | null> = {};
  for (const ind of normalizedIndicators) {
    grandTotals[ind.id] = computeBucketMetricValue(
      filteredRows,
      ind,
      filteredRows.length,
      grandTotalsDenominator.get(ind.id) ?? 0,
      null,
    );
  }

  const columnTotals: Record<string, Record<string, number | null>> = {};
  for (const colKey of columnKeys) {
    const bucketRows = rowsByCol.get(colKey) ?? [];
    const totals: Record<string, number | null> = {};
    for (const ind of normalizedIndicators) {
      totals[ind.id] = computeBucketMetricValue(
        bucketRows,
        ind,
        filteredRows.length,
        grandTotalsDenominator.get(ind.id) ?? 0,
        null,
      );
    }
    columnTotals[colKey] = totals;
  }

  const pageSize = Math.min(200, Math.max(5, input.pageSize ?? 50));
  const totalPivotRows = pivotRows.length;
  const totalPages = Math.max(1, Math.ceil(totalPivotRows / pageSize));
  const safePage = Math.min(totalPages, Math.max(1, input.page ?? 1));
  const pagedRows = pivotRows.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize,
  );

  const rowFields =
    rowKeys.length > 0
      ? rowKeys.map((k) => ({ key: k, label: fieldMap.get(k)?.label ?? k }))
      : [{ key: '__all', label: 'Dataset Scope' }];

  const valueHeaders: AnalysisPivotValueHeader[] = normalizedIndicators.map(
    (ind) => ({
      id: ind.id,
      label: ind.label ?? `${ind.aggregation} (${ind.fieldKey})`,
      fieldKey: ind.fieldKey,
      aggregation: ind.aggregation,
    }),
  );

  // Build Chart Projection strictly from active pivot/filtered output
  const chart = buildChartProjection({
    chartConfig: input.chartConfig,
    pivotRows,
    columnKeys,
    valueHeaders,
    summary,
  });

  return {
    runId: input.runId ?? '0',
    runCode: input.runCode ?? 'ANA-LIVE',
    status: 'COMPLETED',
    source: input.source,
    appliedFiltersSummary,
    pivot: {
      rowFields,
      columnKeys,
      valueHeaders,
      rows: pagedRows,
      grandTotals,
      columnTotals,
      page: safePage,
      pageSize,
      totalPivotRows,
      totalPages,
    },
    summary,
    chart,
  };
}

function buildChartProjection(input: {
  chartConfig: AnalysisChartConfig;
  pivotRows: readonly AnalysisPivotOutputRow[];
  columnKeys: readonly string[];
  valueHeaders: readonly AnalysisPivotValueHeader[];
  summary: AnalysisStatisticalSummary;
}): AnalysisChartProjection {
  const chartType: AnalysisChartType = input.chartConfig.chartType;
  const activeIndicators =
    input.chartConfig.indicatorIds && input.chartConfig.indicatorIds.length > 0
      ? input.valueHeaders.filter((vh) =>
          input.chartConfig.indicatorIds!.includes(vh.id),
        )
      : input.valueHeaders;
  const primaryInd = activeIndicators[0] ?? input.valueHeaders[0];

  const topRows = input.pivotRows.slice(0, 24);
  const categories = topRows.map((r) => r.rowKey);

  let series: { id: string; name: string; data: number[] }[] = [];

  if (
    (chartType === 'stacked_bar' || chartType === 'grouped_bar') &&
    input.columnKeys.length > 1 &&
    primaryInd
  ) {
    series = input.columnKeys.slice(0, 12).map((colKey) => ({
      id: `${primaryInd.id}__${colKey}`,
      name: colKey,
      data: topRows.map((r) => r.cells[colKey]?.[primaryInd.id] ?? 0),
    }));
  } else if (
    (chartType === 'line' || chartType === 'area') &&
    input.columnKeys.length > 1 &&
    primaryInd &&
    topRows.length <= 1
  ) {
    // Time-series or column dimension across X-axis
    const colCategories = input.columnKeys.slice(0, 36);
    const singleRow = topRows[0];
    const colSeries = activeIndicators.map((ind) => ({
      id: ind.id,
      name: ind.label,
      data: colCategories.map((ck) =>
        singleRow ? (singleRow.cells[ck]?.[ind.id] ?? 0) : 0,
      ),
    }));
    const trendBuckets = input.summary.dateTrends?.buckets ?? [];
    const lastBucket = trendBuckets[trendBuckets.length - 1];
    const prevBucket =
      trendBuckets.length >= 2 ? trendBuckets[trendBuckets.length - 2] : null;

    return {
      chartType,
      title: input.chartConfig.title || 'Analysis Visualization',
      categories: colCategories,
      series: colSeries,
      timeSeriesComparison: lastBucket
        ? {
            currentPeriodLabel: lastBucket.period,
            previousPeriodLabel: prevBucket?.period ?? null,
            currentTotal: lastBucket.count,
            previousTotal: prevBucket ? prevBucket.count : null,
            changePercent:
              prevBucket && prevBucket.count > 0
                ? Math.round(
                    ((lastBucket.count - prevBucket.count) / prevBucket.count) *
                      1000,
                  ) / 10
                : null,
          }
        : null,
    };
  } else {
    const indicatorsToPlot =
      chartType === 'pie' || chartType === 'doughnut'
        ? activeIndicators.slice(0, 1)
        : activeIndicators;

    series = indicatorsToPlot.map((ind) => ({
      id: ind.id,
      name: ind.label,
      data: topRows.map((r) => r.rowTotals[ind.id] ?? 0),
    }));
  }

  const trendBuckets = input.summary.dateTrends?.buckets ?? [];
  const lastBucket = trendBuckets[trendBuckets.length - 1];
  const prevBucket =
    trendBuckets.length >= 2 ? trendBuckets[trendBuckets.length - 2] : null;

  return {
    chartType,
    title: input.chartConfig.title || 'Analysis Visualization',
    categories,
    series,
    timeSeriesComparison: lastBucket
      ? {
          currentPeriodLabel: lastBucket.period,
          previousPeriodLabel: prevBucket?.period ?? null,
          currentTotal: lastBucket.count,
          previousTotal: prevBucket ? prevBucket.count : null,
          changePercent:
            prevBucket && prevBucket.count > 0
              ? Math.round(
                  ((lastBucket.count - prevBucket.count) / prevBucket.count) *
                    1000,
                ) / 10
              : null,
        }
      : null,
  };
}
