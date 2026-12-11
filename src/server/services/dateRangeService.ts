import { ValidationError } from '../errors/AppError.ts';
import type {
  DateRangePreset,
  ResolvedDateRange,
} from '../../shared/types/reporting.ts';

function normalizeTimezone(tz?: string | null): string {
  const candidate = (tz ?? 'UTC').trim() || 'UTC';
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'UTC';
  }
}

function getZonedDateParts(
  date: Date,
  timezone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value;
    }
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === '24' ? '0' : map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Converts a local wall-clock date/time in an IANA timezone to the exact UTC Date.
 */
function zonedWallClockToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timezone: string,
): Date {
  const approxUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (timezone === 'UTC') {
    return new Date(approxUtcMs);
  }
  const zoned = getZonedDateParts(new Date(approxUtcMs), timezone);
  const zonedAsUtcMs = Date.UTC(
    zoned.year,
    zoned.month - 1,
    zoned.day,
    zoned.hour,
    zoned.minute,
    zoned.second,
    ms,
  );
  const offsetMs = zonedAsUtcMs - approxUtcMs;
  return new Date(approxUtcMs - offsetMs);
}

function addDaysToYmd(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseYmdInput(raw: string, fieldName: string): { year: number; month: number; day: number } | null {
  const trimmed = raw.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    throw new ValidationError(`Invalid ${fieldName} date: "${raw}".`);
  }
  return { year, month, day };
}

export function resolveDateRange(input: {
  preset?: DateRangePreset | null;
  fromDate?: string | null;
  toDate?: string | null;
  timezone?: string | null;
  now?: Date;
}): ResolvedDateRange {
  const timezone = normalizeTimezone(input.timezone);
  const now = input.now ?? new Date();
  const preset: DateRangePreset = input.preset ?? 'last_30_days';

  if (preset === 'custom' || (input.fromDate && input.toDate && !input.preset)) {
    const rawFrom = input.fromDate?.trim();
    const rawTo = input.toDate?.trim();
    if (!rawFrom || !rawTo) {
      throw new ValidationError(
        'Custom date range requires both start (fromDate) and end (toDate) values.',
      );
    }

    const fromYmd = parseYmdInput(rawFrom, 'fromDate');
    const toYmd = parseYmdInput(rawTo, 'toDate');

    let start: Date;
    let end: Date;

    if (fromYmd && toYmd) {
      start = zonedWallClockToUtcDate(
        fromYmd.year,
        fromYmd.month,
        fromYmd.day,
        0,
        0,
        0,
        0,
        timezone,
      );
      end = zonedWallClockToUtcDate(
        toYmd.year,
        toYmd.month,
        toYmd.day,
        23,
        59,
        59,
        999,
        timezone,
      );
    } else {
      start = new Date(rawFrom);
      end = new Date(rawTo);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new ValidationError('Invalid custom date range supplied.');
      }
    }

    if (start.getTime() > end.getTime()) {
      throw new ValidationError(
        'Start date cannot be later than end date.',
      );
    }

    const startParts = getZonedDateParts(start, timezone);
    const endParts = getZonedDateParts(end, timezone);
    return {
      preset: 'custom',
      timezone,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      label: `${formatYmd(startParts.year, startParts.month, startParts.day)} to ${formatYmd(endParts.year, endParts.month, endParts.day)}`,
    };
  }

  const today = getZonedDateParts(now, timezone);

  if (preset === 'today') {
    const start = zonedWallClockToUtcDate(
      today.year,
      today.month,
      today.day,
      0,
      0,
      0,
      0,
      timezone,
    );
    const end = zonedWallClockToUtcDate(
      today.year,
      today.month,
      today.day,
      23,
      59,
      59,
      999,
      timezone,
    );
    return {
      preset: 'today',
      timezone,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      label: 'Today',
    };
  }

  if (preset === 'last_7_days') {
    const fromParts = addDaysToYmd(today.year, today.month, today.day, -6);
    const start = zonedWallClockToUtcDate(
      fromParts.year,
      fromParts.month,
      fromParts.day,
      0,
      0,
      0,
      0,
      timezone,
    );
    const end = zonedWallClockToUtcDate(
      today.year,
      today.month,
      today.day,
      23,
      59,
      59,
      999,
      timezone,
    );
    return {
      preset: 'last_7_days',
      timezone,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      label: 'Last 7 days',
    };
  }

  if (preset === 'this_month') {
    const start = zonedWallClockToUtcDate(
      today.year,
      today.month,
      1,
      0,
      0,
      0,
      0,
      timezone,
    );
    const end = zonedWallClockToUtcDate(
      today.year,
      today.month,
      today.day,
      23,
      59,
      59,
      999,
      timezone,
    );
    return {
      preset: 'this_month',
      timezone,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      label: 'This month',
    };
  }

  if (preset === 'previous_month') {
    const prevMonth = today.month === 1 ? 12 : today.month - 1;
    const prevYear = today.month === 1 ? today.year - 1 : today.year;
    const lastDayPrevMonth = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    const start = zonedWallClockToUtcDate(
      prevYear,
      prevMonth,
      1,
      0,
      0,
      0,
      0,
      timezone,
    );
    const end = zonedWallClockToUtcDate(
      prevYear,
      prevMonth,
      lastDayPrevMonth,
      23,
      59,
      59,
      999,
      timezone,
    );
    return {
      preset: 'previous_month',
      timezone,
      fromDate: start.toISOString(),
      toDate: end.toISOString(),
      label: 'Previous month',
    };
  }

  // Default: last_30_days
  const fromParts = addDaysToYmd(today.year, today.month, today.day, -29);
  const start = zonedWallClockToUtcDate(
    fromParts.year,
    fromParts.month,
    fromParts.day,
    0,
    0,
    0,
    0,
    timezone,
  );
  const end = zonedWallClockToUtcDate(
    today.year,
    today.month,
    today.day,
    23,
    59,
    59,
    999,
    timezone,
  );
  return {
    preset: 'last_30_days',
    timezone,
    fromDate: start.toISOString(),
    toDate: end.toISOString(),
    label: 'Last 30 days',
  };
}

export function getDateBucketFormat(
  range: ResolvedDateRange,
): 'day' | 'month' {
  const fromMs = new Date(range.fromDate).getTime();
  const toMs = new Date(range.toDate).getTime();
  const days = Math.max(1, (toMs - fromMs) / (24 * 60 * 60 * 1000));
  return days > 92 ? 'month' : 'day';
}

export function formatTimestampBucket(
  date: Date,
  timezone: string,
  granularity: 'day' | 'month',
): string {
  const parts = getZonedDateParts(date, timezone);
  const ym = `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}`;
  if (granularity === 'month') {
    return ym;
  }
  return `${ym}-${String(parts.day).padStart(2, '0')}`;
}

export function buildTimeSeriesBuckets(range: ResolvedDateRange): {
  granularity: 'day' | 'month';
  keys: string[];
} {
  const granularity = getDateBucketFormat(range);
  const start = new Date(range.fromDate);
  const end = new Date(range.toDate);
  const keys: string[] = [];
  const seen = new Set<string>();

  if (granularity === 'day') {
    const startParts = getZonedDateParts(start, range.timezone);
    const endKey = formatTimestampBucket(end, range.timezone, 'day');
    let cursor = { year: startParts.year, month: startParts.month, day: startParts.day };
    for (let i = 0; i < 95; i += 1) {
      const key = formatYmd(cursor.year, cursor.month, cursor.day);
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
      if (key >= endKey) {
        break;
      }
      cursor = addDaysToYmd(cursor.year, cursor.month, cursor.day, 1);
    }
  } else {
    const startParts = getZonedDateParts(start, range.timezone);
    const endParts = getZonedDateParts(end, range.timezone);
    let y = startParts.year;
    let m = startParts.month;
    for (let i = 0; i < 36; i += 1) {
      const key = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
      keys.push(key);
      if (y > endParts.year || (y === endParts.year && m >= endParts.month)) {
        break;
      }
      m += 1;
      if (m > 12) {
        m = 1;
        y += 1;
      }
    }
  }

  return { granularity, keys };
}
