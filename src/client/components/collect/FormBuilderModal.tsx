import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Building2,
  Calculator,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FolderPlus,
  Hash,
  Layers,
  ListOrdered,
  MapPin,
  Plus,
  Search,
  Send,
  Settings2,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  findDuplicateQuestionNumbers,
  sortNodesByQuestionNumber,
  sortSchemaByQuestionNumbers,
} from '../../../shared/collect/formEngine.ts';
import type {
  CollectCalculationOperation,
  CollectChoiceOption,
  CollectConditionOperator,
  CollectConditionRule,
  CollectFieldType,
  CollectFormNode,
  CollectFormRecord,
  CollectFormSchema,
  CollectQuestionNode,
  CollectRepeatGroupNode,
  CollectSectionNode,
  SuperAdminCollectTargetOrg,
} from '../../../shared/types/collect.ts';
import { usePlatform } from '../../context/PlatformContext.tsx';
import { useBackHandler } from '../../lib/backNavigation.ts';
import { ErrorState } from '../StateViews.tsx';

const PRIMARY_TYPES: Array<{
  value: CollectFieldType;
  label: string;
  sub: string;
}> = [
  { value: 'text', label: 'Text', sub: 'Names, words, or notes' },
  { value: 'number', label: 'No. (Number)', sub: 'Whole numbers & counts' },
  {
    value: 'calculation',
    label: 'Calculation',
    sub: 'Auto-add or calculate columns',
  },
  {
    value: 'gps',
    label: 'GPS Capture',
    sub: 'Coordinates, accuracy & consent',
  },
  {
    value: 'submission_date',
    label: 'Date Capture',
    sub: 'Auto-record submission date',
  },
  {
    value: 'submission_time',
    label: 'Time Capture',
    sub: 'Auto-record submission time',
  },
];

const ALL_FIELD_TYPES: Array<{ value: CollectFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'No. (Whole Number)' },
  { value: 'decimal', label: 'Decimal Number' },
  { value: 'calculation', label: 'Calculation (Formula)' },
  { value: 'textarea', label: 'Long Text' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date & Time' },
  { value: 'select_one', label: 'Single Choice' },
  { value: 'select_multiple', label: 'Multiple Choice' },
  { value: 'select_list', label: 'Dropdown List' },
  { value: 'image', label: 'Photo / Image' },
  { value: 'file', label: 'File Upload' },
  { value: 'gps', label: 'GPS Location (Consent-Based)' },
  { value: 'latitude', label: 'Latitude' },
  { value: 'longitude', label: 'Longitude' },
  { value: 'location_accuracy', label: 'Location Accuracy (meters)' },
  { value: 'submission_date', label: 'Submission Date' },
  { value: 'submission_time', label: 'Submission Time' },
  { value: 'server_timestamp', label: 'Server Submission Timestamp (UTC)' },
];

const CALCULATION_OPERATIONS: Array<{
  value: CollectCalculationOperation;
  label: string;
  symbol: string;
}> = [
  { value: 'sum', label: 'Add Together (Sum)', symbol: '+' },
  { value: 'multiply', label: 'Multiply', symbol: '×' },
  { value: 'subtract', label: 'Subtract', symbol: '−' },
  { value: 'average', label: 'Average', symbol: 'avg' },
];

const CONDITION_OPERATORS: Array<{
  value: CollectConditionOperator;
  label: string;
}> = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Does not equal' },
  { value: 'in', label: 'Is in comma-separated list' },
  { value: 'contains', label: 'Contains' },
  { value: 'gt', label: 'Greater than' },
  { value: 'lt', label: 'Less than' },
  { value: 'not_empty', label: 'Is answered' },
  { value: 'is_empty', label: 'Is empty' },
];

function slugifyName(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '') || `col_${Date.now().toString(36)}`
  );
}

function makeNodeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function isChoiceType(t: CollectFieldType): boolean {
  return t === 'select_one' || t === 'select_multiple' || t === 'select_list';
}

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

interface CalculableColumnOption {
  name: string;
  label: string;
  questionNumber: number | null;
  sectionLabel: string | null;
  type: CollectFieldType;
}

function formatCalculableLabel(col: CalculableColumnOption): string {
  const qPrefix = col.questionNumber ? `Q${col.questionNumber} · ` : '';
  const secPrefix = col.sectionLabel ? `${col.sectionLabel} / ` : '';
  return `${qPrefix}${secPrefix}${col.label}`;
}

function collectCalculableColumns(
  nodes: readonly CollectFormNode[],
  excludeFieldName?: string,
): CalculableColumnOption[] {
  const result: CalculableColumnOption[] = [];

  function walk(list: readonly CollectFormNode[], sectionLabel: string | null) {
    for (const node of list) {
      if (node.kind === 'question') {
        if (
          node.name !== excludeFieldName &&
          (node.type === 'number' ||
            node.type === 'decimal' ||
            node.type === 'calculation')
        ) {
          result.push({
            name: node.name,
            label: node.label,
            questionNumber: node.questionNumber ?? null,
            sectionLabel,
            type: node.type,
          });
        }
      } else if (node.kind === 'section') {
        walk(node.children, node.label);
      }
    }
  }

  walk(nodes, null);
  return result.sort((a, b) => {
    const qa = a.questionNumber ?? Number.POSITIVE_INFINITY;
    const qb = b.questionNumber ?? Number.POSITIVE_INFINITY;
    return qa - qb;
  });
}

function CalculationFormulaEditor({
  operation,
  sourceFieldNames,
  decimalPlaces,
  options,
  onChange,
}: {
  operation: CollectCalculationOperation;
  sourceFieldNames: readonly string[];
  decimalPlaces: number;
  options: readonly CalculableColumnOption[];
  onChange: (next: {
    operation: CollectCalculationOperation;
    sourceFieldNames: string[];
    decimalPlaces: number;
  }) => void;
}) {
  const opMeta =
    CALCULATION_OPERATIONS.find((o) => o.value === operation) ??
    CALCULATION_OPERATIONS[0];
  const optionByName = new Map(options.map((o) => [o.name, o]));

  const slots =
    sourceFieldNames.length >= 2
      ? [...sourceFieldNames]
      : [sourceFieldNames[0] ?? '', sourceFieldNames[1] ?? ''];

  const setSlot = (idx: number, fieldName: string) => {
    const nextSlots = [...slots];
    nextSlots[idx] = fieldName;
    onChange({
      operation,
      sourceFieldNames: nextSlots.filter(Boolean),
      decimalPlaces,
    });
  };

  const addSlot = () => {
    const available = options.find((o) => !sourceFieldNames.includes(o.name));
    if (available) {
      onChange({
        operation,
        sourceFieldNames: [...sourceFieldNames, available.name],
        decimalPlaces,
      });
    }
  };

  const removeSlot = (idx: number) => {
    const nextSlots = slots.filter((_, i) => i !== idx).filter(Boolean);
    onChange({
      operation,
      sourceFieldNames: nextSlots,
      decimalPlaces,
    });
  };

  const moveSlot = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= slots.length) return;
    const nextSlots = [...slots];
    const [item] = nextSlots.splice(idx, 1);
    nextSlots.splice(target, 0, item);
    onChange({
      operation,
      sourceFieldNames: nextSlots.filter(Boolean),
      decimalPlaces,
    });
  };

  const previewTerms = sourceFieldNames.map((name) => {
    const col = optionByName.get(name);
    if (!col) return name;
    return col.questionNumber ? `Q${col.questionNumber} (${col.label})` : col.label;
  });

  return (
    <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label className="block font-semibold text-slate-800 mb-1">
            Calculation Type
          </label>
          <select
            value={operation}
            onChange={(e) =>
              onChange({
                operation: e.target.value as CollectCalculationOperation,
                sourceFieldNames: [...sourceFieldNames],
                decimalPlaces,
              })
            }
            className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
          >
            {CALCULATION_OPERATIONS.map((op) => (
              <option key={op.value} value={op.value}>
                {op.symbol} {op.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block font-semibold text-slate-800 mb-1">
            Decimal Places
          </label>
          <input
            type="number"
            min={0}
            max={6}
            value={decimalPlaces}
            onChange={(e) =>
              onChange({
                operation,
                sourceFieldNames: [...sourceFieldNames],
                decimalPlaces: Math.max(0, Math.min(6, Number(e.target.value || 0))),
              })
            }
            className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 tabular-nums"
          />
        </div>
      </div>

      {options.length === 0 ? (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Add at least one <strong>Number</strong> or <strong>Decimal</strong> question first (for example Q1 and Q2), then select them here so this question becomes the Total Result.
        </p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-semibold text-slate-800">
              Formula Order (e.g. Question 1 {opMeta.symbol} Question 2 = Total Result)
            </label>
            {options.length > sourceFieldNames.length && sourceFieldNames.length >= 2 ? (
              <button
                type="button"
                onClick={addSlot}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                + Add another question
              </button>
            ) : null}
          </div>

          <div className="space-y-2">
            {slots.map((fieldName, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <span className="w-9 h-8 rounded-md bg-white border border-blue-200 flex items-center justify-center font-mono text-xs font-bold text-blue-800 shrink-0">
                  {idx === 0 ? '1st' : opMeta.symbol}
                </span>
                <select
                  value={fieldName}
                  onChange={(e) => setSlot(idx, e.target.value)}
                  className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                >
                  <option value="">
                    {idx === 0
                      ? 'Select 1st question (e.g. Q1)...'
                      : idx === 1
                        ? 'Select 2nd question (e.g. Q2)...'
                        : `Select question #${idx + 1}...`}
                  </option>
                  {options.map((col) => (
                    <option key={col.name} value={col.name}>
                      {formatCalculableLabel(col)}
                    </option>
                  ))}
                </select>
                {slots.length >= 2 ? (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveSlot(idx, -1)}
                      aria-label="Move formula question up"
                      className="min-h-[32px] min-w-[30px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === slots.length - 1}
                      onClick={() => moveSlot(idx, 1)}
                      aria-label="Move formula question down"
                      className="min-h-[32px] min-w-[30px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                    {idx >= 2 ? (
                      <button
                        type="button"
                        onClick={() => removeSlot(idx)}
                        aria-label="Remove formula question"
                        className="min-h-[32px] min-w-[30px] flex items-center justify-center rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-emerald-200 bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
              Total Result Formula
            </span>
            <span className="font-mono text-xs font-semibold text-slate-900">
              {previewTerms.length > 0
                ? operation === 'average'
                  ? `= avg(${previewTerms.join(', ')})`
                  : `= ${previewTerms.join(` ${opMeta.symbol} `)}`
                : 'Select questions above'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function buildUniqueFieldName(
  baseLabel: string,
  allNodes: readonly CollectFormNode[],
): string {
  const existing = new Set<string>();
  const walk = (list: readonly CollectFormNode[]) => {
    for (const n of list) {
      existing.add(n.name);
      if (n.kind !== 'question') {
        walk(n.children);
      }
    }
  };
  walk(allNodes);

  const base = slugifyName(baseLabel);
  if (!existing.has(base)) return base;
  let counter = 2;
  while (existing.has(`${base}_${counter}`)) {
    counter += 1;
  }
  return `${base}_${counter}`;
}

interface AddColumnDraftState {
  targetSectionId: string | null;
  label: string;
  questionNumber: string;
  type: CollectFieldType;
  required: boolean;
  calcOperation: CollectCalculationOperation;
  calcSources: string[];
  optionsRaw: string;
}

function parseQuestionNumberInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 9999) return null;
  return num;
}

function InlineAddColumnPanel({
  draft,
  sectionName,
  availableNumericCols,
  onChange,
  onConfirm,
  onCancel,
}: {
  draft: AddColumnDraftState;
  sectionName: string | null;
  availableNumericCols: readonly {
    name: string;
    label: string;
    sectionLabel: string | null;
  }[];
  onChange: (next: AddColumnDraftState) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [showMoreTypes, setShowMoreTypes] = useState(
    !PRIMARY_TYPES.some((p) => p.value === draft.type),
  );

  const toggleSource = (name: string) => {
    const exists = draft.calcSources.includes(name);
    onChange({
      ...draft,
      calcSources: exists
        ? draft.calcSources.filter((s) => s !== name)
        : [...draft.calcSources, name],
    });
  };

  return (
    <div className="rounded-xl border-2 border-blue-600 bg-blue-50/40 p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-blue-800">
            {sectionName ? `Add Column in "${sectionName}"` : 'Add Column'}
          </p>
          <p className="text-xs text-slate-600">
            Enter your question or column name, then choose what kind of answer it collects.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel add column"
          className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-[100px_1fr] gap-2.5">
          <div>
            <label className="block text-xs font-semibold text-slate-800 mb-1">
              Q# (Order)
            </label>
            <input
              type="number"
              min={1}
              max={9999}
              step={1}
              value={draft.questionNumber}
              onChange={(e) =>
                onChange({ ...draft, questionNumber: e.target.value })
              }
              placeholder="Auto"
              aria-label="Question number"
              className="w-full min-h-[42px] px-2.5 rounded-lg border border-slate-300 bg-white text-sm font-mono text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-800 mb-1">
              1. Question / Column Name
            </label>
            <input
              type="text"
              autoFocus
              value={draft.label}
              onChange={(e) => onChange({ ...draft, label: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (draft.label.trim()) {
                    onConfirm();
                  }
                }
              }}
              placeholder="e.g. Full Name, Number of Bags, Total Cost..."
              className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-slate-800">
              2. Column Data Type (pick any type or mix types across columns)
            </label>
            <button
              type="button"
              onClick={() => setShowMoreTypes((v) => !v)}
              className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
            >
              {showMoreTypes ? 'Hide extra types' : 'More / Mix data types...'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {PRIMARY_TYPES.map((pt) => {
              const active = draft.type === pt.value;
              const Icon =
                pt.value === 'text'
                  ? Type
                  : pt.value === 'number'
                    ? Hash
                    : pt.value === 'calculation'
                      ? Calculator
                      : pt.value === 'gps'
                        ? MapPin
                        : pt.value === 'submission_date'
                          ? Calendar
                          : Clock;
              return (
                <button
                  key={pt.value}
                  type="button"
                  onClick={() => {
                    const defaultLabel =
                      draft.label.trim().length > 0
                        ? draft.label
                        : pt.value === 'gps'
                          ? 'GPS Location'
                          : pt.value === 'submission_date'
                            ? 'Submission Date'
                            : pt.value === 'submission_time'
                              ? 'Submission Time'
                              : '';
                    onChange({ ...draft, type: pt.value, label: defaultLabel });
                  }}
                  className={`p-3 rounded-lg border text-left transition-colors flex items-start gap-2.5 ${
                    active
                      ? 'border-blue-700 bg-blue-700 text-white'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold">{pt.label}</p>
                    <p
                      className={`text-[11px] mt-0.5 ${
                        active ? 'text-blue-100' : 'text-slate-500'
                      }`}
                    >
                      {pt.sub}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>

          {showMoreTypes ? (
            <div className="pt-1">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                All Data Types (mix Text, Number, Decimal, Date, Choice, Photo, GPS)
              </label>
              <select
                value={draft.type}
                onChange={(e) =>
                  onChange({ ...draft, type: e.target.value as CollectFieldType })
                }
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
              >
                {ALL_FIELD_TYPES.map((ft) => (
                  <option key={ft.value} value={ft.value}>
                    {ft.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>

        {draft.type === 'calculation' ? (
          <div className="rounded-lg border border-blue-200 bg-white p-3.5 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Calculation Method
                </label>
                <select
                  value={draft.calcOperation}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      calcOperation: e.target.value as CollectCalculationOperation,
                    })
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                >
                  {CALCULATION_OPERATIONS.map((op) => (
                    <option key={op.value} value={op.value}>
                      {op.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end pb-1">
                <p className="text-xs text-slate-600 font-mono truncate">
                  {draft.calcSources.length > 0
                    ? `= ${draft.calcSources.join(
                        ` ${CALCULATION_OPERATIONS.find((o) => o.value === draft.calcOperation)?.symbol ?? '+'} `,
                      )}`
                    : 'Select numeric columns below'}
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1.5">
                Select Columns to Calculate Together
              </label>
              {availableNumericCols.length === 0 ? (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Add at least one Number or Decimal column first, then select it here to auto-calculate.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                  {availableNumericCols.map((col) => {
                    const checked = draft.calcSources.includes(col.name);
                    return (
                      <label
                        key={col.name}
                        className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                          checked
                            ? 'border-blue-600 bg-blue-50 text-blue-900 font-medium'
                            : 'border-slate-200 bg-slate-50 text-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSource(col.name)}
                          className="w-4 h-4 rounded border-slate-300"
                        />
                        <span className="truncate">
                          {col.sectionLabel ? `${col.sectionLabel} · ` : ''}
                          {col.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {isChoiceType(draft.type) ? (
          <div>
            <label className="block text-xs font-semibold text-slate-800 mb-1">
              Answer Choices (one per line)
            </label>
            <textarea
              rows={3}
              value={draft.optionsRaw}
              onChange={(e) => onChange({ ...draft, optionsRaw: e.target.value })}
              placeholder={'Yes\nNo'}
              className="w-full p-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
            />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.required}
              onChange={(e) => onChange({ ...draft, required: e.target.checked })}
              className="w-4 h-4 rounded border-slate-300"
            />
            <span>Required answer</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={
                !draft.label.trim() ||
                (draft.type === 'calculation' && draft.calcSources.length === 0)
              }
              onClick={onConfirm}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white disabled:opacity-50 whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Save Column</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function NodeEditor({
  node,
  depth,
  allSchemaNodes,
  duplicateQuestionNumbers,
  activeAddDraft,
  onStartAddColumnInSection,
  onChangeAddDraft,
  onConfirmAddDraft,
  onCancelAddDraft,
  onChange,
  onDelete,
  onMove,
  canMoveUp,
  canMoveDown,
}: {
  node: CollectFormNode;
  depth: number;
  allSchemaNodes: readonly CollectFormNode[];
  duplicateQuestionNumbers: readonly number[];
  activeAddDraft: AddColumnDraftState | null;
  onStartAddColumnInSection: (sectionId: string) => void;
  onChangeAddDraft: (next: AddColumnDraftState) => void;
  onConfirmAddDraft: () => void;
  onCancelAddDraft: () => void;
  onChange: (next: CollectFormNode) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const numericColsForSchema = useMemo(
    () =>
      collectCalculableColumns(
        allSchemaNodes,
        node.kind === 'question' ? node.name : undefined,
      ),
    [allSchemaNodes, node.kind, node.name],
  );

  if (node.kind === 'question') {
    const cond = node.condition;
    const optionsText = (node.options ?? [])
      .map((o) => `${o.value}|${o.label}`)
      .join('\n');
    const typeLabel =
      ALL_FIELD_TYPES.find((ft) => ft.value === node.type)?.label ?? node.type;
    const calcOpSymbol =
      CALCULATION_OPERATIONS.find((o) => o.value === node.calculation?.operation)
        ?.symbol ?? '+';

    const isDupNumber =
      typeof node.questionNumber === 'number' &&
      duplicateQuestionNumbers.includes(node.questionNumber);

    return (
      <div
        className={`border rounded-lg bg-white p-3.5 space-y-3 ${
          isDupNumber ? 'border-rose-400 ring-1 ring-rose-200' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <label className="flex flex-col items-center shrink-0">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 leading-none mb-0.5">
                Q#
              </span>
              <input
                type="number"
                min={1}
                max={9999}
                step={1}
                value={node.questionNumber ?? ''}
                onChange={(e) => {
                  const parsed = parseQuestionNumberInput(e.target.value);
                  onChange({
                    ...node,
                    questionNumber: parsed,
                  });
                }}
                placeholder="—"
                aria-label={`Question number for ${node.label || node.name}`}
                className={`w-14 min-h-[34px] px-1.5 rounded-lg border text-center text-xs font-mono tabular-nums focus:outline-none focus:ring-2 ${
                  isDupNumber
                    ? 'border-rose-500 bg-rose-50 text-rose-800 font-bold focus:ring-rose-500'
                    : node.questionNumber
                      ? 'border-blue-400 bg-blue-50 text-blue-900 font-bold focus:ring-blue-600'
                      : 'border-slate-300 bg-slate-50 text-slate-700 focus:ring-blue-600'
                }`}
              />
            </label>
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-sm font-semibold text-slate-900 truncate">
                  {node.label || node.name}
                </span>
                {node.validation?.required ? (
                  <span className="text-xs font-semibold text-rose-600">*</span>
                ) : null}
                {isDupNumber ? (
                  <span className="text-[11px] font-semibold text-rose-700">
                    (Duplicate Q#{node.questionNumber})
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-slate-500 font-mono">
                {typeLabel}
                {node.type === 'calculation' && node.calculation?.sourceFieldNames.length
                  ? ` · Total = ${node.calculation.sourceFieldNames
                      .map((src) => {
                        const found = numericColsForSchema.find((c) => c.name === src);
                        return found?.questionNumber
                          ? `Q${found.questionNumber}`
                          : found?.label ?? src;
                      })
                      .join(` ${calcOpSymbol} `)}`
                  : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onMove(-1)}
              disabled={!canMoveUp}
              aria-label="Move column up"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 text-slate-600 disabled:opacity-40"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onMove(1)}
              disabled={!canMoveDown}
              aria-label="Move column down"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 text-slate-600 disabled:opacity-40"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (expanded && showAdvanced) {
                  setExpanded(false);
                  setShowAdvanced(false);
                } else {
                  setExpanded(true);
                  setShowAdvanced(true);
                }
              }}
              className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 text-xs font-medium rounded border whitespace-nowrap ${
                expanded && showAdvanced
                  ? 'border-blue-600 bg-blue-50 text-blue-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>Advanced</span>
            </button>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="min-h-[34px] px-2.5 text-xs font-medium rounded border border-slate-200 text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              {expanded ? 'Done' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={onDelete}
              aria-label="Remove column"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-rose-200 text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {expanded ? (
          <div className="space-y-3 pt-3 border-t border-slate-100 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Column Question / Label
                </label>
                <input
                  type="text"
                  value={node.label}
                  onChange={(e) =>
                    onChange({
                      ...node,
                      label: e.target.value,
                    })
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Data Type
                </label>
                <select
                  value={node.type}
                  onChange={(e) => {
                    const nextType = e.target.value as CollectFieldType;
                    onChange({
                      ...node,
                      type: nextType,
                      options:
                        isChoiceType(nextType) &&
                        (!node.options || node.options.length === 0)
                          ? [
                              { value: 'yes', label: 'Yes' },
                              { value: 'no', label: 'No' },
                            ]
                          : node.options,
                      calculation:
                        nextType === 'calculation'
                          ? node.calculation ?? {
                              operation: 'sum',
                              sourceFieldNames: [],
                              decimalPlaces: 2,
                            }
                          : null,
                    });
                  }}
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white"
                >
                  {ALL_FIELD_TYPES.map((ft) => (
                    <option key={ft.value} value={ft.value}>
                      {ft.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {node.type === 'calculation' && !showAdvanced ? (
              <CalculationFormulaEditor
                operation={node.calculation?.operation ?? 'subtract'}
                sourceFieldNames={node.calculation?.sourceFieldNames ?? []}
                decimalPlaces={node.calculation?.decimalPlaces ?? 2}
                options={numericColsForSchema}
                onChange={(nextCalc) =>
                  onChange({
                    ...node,
                    calculation: nextCalc,
                  })
                }
              />
            ) : null}

            {isChoiceType(node.type) ? (
              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Options (one per line: value|Label or Label)
                </label>
                <textarea
                  rows={3}
                  value={optionsText}
                  onChange={(e) => {
                    const parsed: CollectChoiceOption[] = e.target.value
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((line) => {
                        const [val, lbl] = line.includes('|')
                          ? line.split('|', 2)
                          : [slugifyName(line), line];
                        return {
                          value: val.trim() || slugifyName(line),
                          label: (lbl ?? val).trim(),
                        };
                      });
                    onChange({ ...node, options: parsed });
                  }}
                  className="w-full p-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                />
              </div>
            ) : null}

            {[
              'gps',
              'latitude',
              'longitude',
              'location_accuracy',
              'submission_date',
              'submission_time',
              'server_timestamp',
            ].includes(node.type) ? (
              <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-3 space-y-2.5 text-xs">
                <p className="font-semibold text-sky-950">
                  Location &amp; Timestamp Controls
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Capture Mode
                    </label>
                    {node.type === 'server_timestamp' ? (
                      <p className="px-2.5 py-2 rounded-lg border border-sky-200 bg-white text-sky-900">
                        Automatic (authoritative UTC on server receipt)
                      </p>
                    ) : (
                      <select
                        value={node.captureMode ?? 'auto'}
                        onChange={(e) =>
                          onChange({
                            ...node,
                            captureMode: e.target.value as 'auto' | 'manual',
                          })
                        }
                        className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                      >
                        <option value="auto">Auto-capture on form/permission</option>
                        <option value="manual">Allow manual entry</option>
                      </select>
                    )}
                  </div>
                  <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer pt-5">
                    <input
                      type="checkbox"
                      checked={Boolean(node.hidden)}
                      onChange={(e) =>
                        onChange({ ...node, hidden: e.target.checked })
                      }
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span>Hide field from form view (capture metadata)</span>
                  </label>
                </div>
                {['gps', 'latitude', 'longitude', 'location_accuracy'].includes(
                  node.type,
                ) ? (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Why location is needed (shown before requesting GPS permission)
                    </label>
                    <input
                      type="text"
                      value={node.consentReason ?? ''}
                      onChange={(e) =>
                        onChange({ ...node, consentReason: e.target.value })
                      }
                      placeholder="e.g. Verifies the field visit site where this form was collected."
                      className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                    />
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(node.validation?.required)}
                  onChange={(e) =>
                    onChange({
                      ...node,
                      validation: {
                        ...node.validation,
                        required: e.target.checked,
                      },
                    })
                  }
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span>Required answer</span>
              </label>

              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>{showAdvanced ? 'Hide Advanced' : 'Advanced Rules'}</span>
              </button>
            </div>

            {showAdvanced ? (
              <div className="space-y-3 pt-3 border-t border-slate-200">
                {/* Auto-Calculation (Total Result) inside Advanced Questionnaire Rules */}
                <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-2.5">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={node.type === 'calculation'}
                      onChange={(e) => {
                        if (e.target.checked) {
                          const defaultFirst = numericColsForSchema[0]?.name;
                          const defaultSecond = numericColsForSchema[1]?.name;
                          onChange({
                            ...node,
                            type: 'calculation',
                            calculation: node.calculation ?? {
                              operation: 'subtract',
                              sourceFieldNames: [defaultFirst, defaultSecond].filter(
                                (v): v is string => Boolean(v),
                              ),
                              decimalPlaces: 2,
                            },
                          });
                        } else {
                          onChange({
                            ...node,
                            type: 'number',
                            calculation: null,
                          });
                        }
                      }}
                      className="w-4 h-4 mt-0.5 rounded border-slate-300"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                        <Calculator className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                        <span>
                          Auto-Calculate Answer (Total Result from other questions)
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Enable this when this question&apos;s answer should be automatically calculated—for example, <strong>Question 1 minus Question 2 = Total Result</strong>.
                      </p>
                    </div>
                  </label>

                  {node.type === 'calculation' ? (
                    <CalculationFormulaEditor
                      operation={node.calculation?.operation ?? 'subtract'}
                      sourceFieldNames={node.calculation?.sourceFieldNames ?? []}
                      decimalPlaces={node.calculation?.decimalPlaces ?? 2}
                      options={numericColsForSchema}
                      onChange={(nextCalc) =>
                        onChange({
                          ...node,
                          calculation: nextCalc,
                        })
                      }
                    />
                  ) : null}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-600 mb-1">
                      Field Key
                    </label>
                  <input
                    type="text"
                    value={node.name}
                    onChange={(e) =>
                      onChange({ ...node, name: slugifyName(e.target.value) })
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Hint (optional)
                  </label>
                  <input
                    type="text"
                    value={node.hint ?? ''}
                    onChange={(e) =>
                      onChange({ ...node, hint: e.target.value || undefined })
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                  />
                </div>
                {node.type === 'number' || node.type === 'decimal' ? (
                  <>
                    <div>
                      <label className="block font-medium text-slate-600 mb-1">
                        Min Value
                      </label>
                      <input
                        type="number"
                        value={node.validation?.min ?? ''}
                        onChange={(e) =>
                          onChange({
                            ...node,
                            validation: {
                              ...node.validation,
                              min:
                                e.target.value === ''
                                  ? undefined
                                  : Number(e.target.value),
                            },
                          })
                        }
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-600 mb-1">
                        Max Value
                      </label>
                      <input
                        type="number"
                        value={node.validation?.max ?? ''}
                        onChange={(e) =>
                          onChange({
                            ...node,
                            validation: {
                              ...node.validation,
                              max:
                                e.target.value === ''
                                  ? undefined
                                  : Number(e.target.value),
                            },
                          })
                        }
                        className="w-full min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                      />
                    </div>
                  </>
                ) : null}

                <div className="sm:col-span-2 pt-1">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="font-medium text-slate-700">
                      Skip Logic (Optional)
                    </span>
                    {cond ? (
                      <button
                        type="button"
                        onClick={() => onChange({ ...node, condition: null })}
                        className="text-xs font-medium text-rose-700 hover:underline"
                      >
                        Clear Condition
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          onChange({
                            ...node,
                            condition: {
                              fieldPath: '',
                              operator: 'eq',
                              value: '',
                            } as CollectConditionRule,
                          })
                        }
                        className="text-xs font-medium text-blue-700 hover:underline"
                      >
                        + Add Condition
                      </button>
                    )}
                  </div>
                  {cond ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={cond.fieldPath}
                        onChange={(e) =>
                          onChange({
                            ...node,
                            condition: { ...cond, fieldPath: e.target.value },
                          })
                        }
                        placeholder="Trigger field key"
                        className="min-h-[34px] px-2 rounded-lg border border-slate-300 font-mono text-xs"
                      />
                      <select
                        value={cond.operator}
                        onChange={(e) =>
                          onChange({
                            ...node,
                            condition: {
                              ...cond,
                              operator: e.target.value as CollectConditionOperator,
                            },
                          })
                        }
                        className="min-h-[34px] px-2 rounded-lg border border-slate-300 text-xs bg-white"
                      >
                        {CONDITION_OPERATORS.map((op) => (
                          <option key={op.value} value={op.value}>
                            {op.label}
                          </option>
                        ))}
                      </select>
                      {cond.operator !== 'is_empty' &&
                      cond.operator !== 'not_empty' ? (
                        <input
                          type="text"
                          value={String(cond.value ?? '')}
                          onChange={(e) =>
                            onChange({
                              ...node,
                              condition: { ...cond, value: e.target.value },
                            })
                          }
                          placeholder="Expected value"
                          className="min-h-[34px] px-2 rounded-lg border border-slate-300 text-xs"
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  // Section or Repeat Group container
  const isRepeat = node.kind === 'repeat_group';
  const children = node.children;
  const isAddingInThisSection =
    !isRepeat && activeAddDraft?.targetSectionId === node.id;

  const updateChild = (idx: number, nextChild: CollectFormNode) => {
    const next = [...children];
    next[idx] = nextChild;
    onChange({ ...node, children: next });
  };

  const removeChild = (idx: number) => {
    onChange({
      ...node,
      children: children.filter((_, i) => i !== idx),
    });
  };

  const moveChild = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= children.length) return;
    const next = [...children];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    onChange({ ...node, children: next });
  };

  const addRepeatColumn = () => {
    const q: CollectQuestionNode = {
      kind: 'question',
      id: makeNodeId('q'),
      name: buildUniqueFieldName(`column_${children.length + 1}`, allSchemaNodes),
      label: `Column ${children.length + 1}`,
      type: 'text',
      validation: { required: false },
      condition: null,
    };
    onChange({
      ...node,
      children: [...children, q],
    });
  };

  return (
    <div
      className={`border rounded-xl p-4 space-y-3 ${
        isRepeat
          ? 'border-blue-200 bg-blue-50/30'
          : 'border-slate-300 bg-slate-50/70'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Layers className="w-4 h-4 text-blue-700 shrink-0" />
          <input
            type="text"
            value={node.label}
            onChange={(e) => onChange({ ...node, label: e.target.value })}
            aria-label={isRepeat ? 'Repeat group title' : 'Section header name'}
            placeholder="Section Header Name"
            className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 flex-1 max-w-md"
          />
          <span className="text-xs font-mono text-slate-500 whitespace-nowrap">
            {isRepeat
              ? `Repeat (L${depth + 1})`
              : `${children.length} column${children.length === 1 ? '' : 's'}`}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={!canMoveUp}
            aria-label="Move section up"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={!canMoveDown}
            aria-label="Move section down"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            aria-label="Remove section"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="space-y-2.5 pl-2 sm:pl-4 border-l border-slate-300">
        {children.map((child, idx) => (
          <NodeEditor
            key={child.id}
            node={child}
            depth={depth + 1}
            allSchemaNodes={allSchemaNodes}
            duplicateQuestionNumbers={duplicateQuestionNumbers}
            activeAddDraft={activeAddDraft}
            onStartAddColumnInSection={onStartAddColumnInSection}
            onChangeAddDraft={onChangeAddDraft}
            onConfirmAddDraft={onConfirmAddDraft}
            onCancelAddDraft={onCancelAddDraft}
            onChange={(next) => updateChild(idx, next)}
            onDelete={() => removeChild(idx)}
            onMove={(dir) => moveChild(idx, dir)}
            canMoveUp={idx > 0}
            canMoveDown={idx < children.length - 1}
          />
        ))}

        {isAddingInThisSection && activeAddDraft ? (
          <InlineAddColumnPanel
            draft={activeAddDraft}
            sectionName={node.label}
            availableNumericCols={numericColsForSchema}
            onChange={onChangeAddDraft}
            onConfirm={onConfirmAddDraft}
            onCancel={onCancelAddDraft}
          />
        ) : (
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() =>
                isRepeat ? addRepeatColumn() : onStartAddColumnInSection(node.id)
              }
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-blue-300 bg-white text-xs font-semibold text-blue-800 hover:bg-blue-50 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Column to &ldquo;{node.label || 'Section'}&rdquo;</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function FormBuilderModal({
  mode,
  initialForm,
  initialSchema,
  onClose,
  onSave,
  onReleaseToOrgs,
  releaseSummaryNote,
}: {
  mode: 'create' | 'new_version';
  initialForm?: CollectFormRecord | null;
  initialSchema?: CollectFormSchema | null;
  releaseSummaryNote?: string | null;
  onClose: () => void;
  onSave: (payload: {
    title: string;
    formCode?: string;
    description: string;
    versionLabel: string;
    changelog: string;
    assignToAllOrgUsers: boolean;
    schema: CollectFormSchema;
  }) => Promise<void>;
  onReleaseToOrgs?: (payload: {
    title: string;
    formCode?: string;
    description: string;
    versionLabel: string;
    changelog: string;
    assignToAllOrgUsers: boolean;
    targetOrganizationIds: number[];
    schema: CollectFormSchema;
  }) => Promise<void>;
}) {
  const { apiClient, effectiveRole, activeOrganizationId } = usePlatform();
  const isSuperAdminRelease =
    effectiveRole === 'super_admin' &&
    mode === 'create' &&
    typeof onReleaseToOrgs === 'function';

  const [title, setTitle] = useState(initialForm?.title ?? '');
  const [description, setDescription] = useState(
    initialForm?.description ?? '',
  );
  const [assignToAllOrgUsers, setAssignToAllOrgUsers] = useState(true);
  const [nodes, setNodes] = useState<CollectFormNode[]>(() =>
    initialSchema?.nodes && initialSchema.nodes.length > 0
      ? [...initialSchema.nodes]
      : [],
  );

  // Guided step-by-step Add Column / Add Section flow
  const [step, setStep] = useState<'design' | 'publish'>('design');
  useBackHandler(true, onClose);
  useBackHandler(step === 'publish', () => setStep('design'));
  const [addDraft, setAddDraft] = useState<AddColumnDraftState | null>(() =>
    mode === 'create' && (!initialSchema?.nodes || initialSchema.nodes.length === 0)
      ? {
          targetSectionId: null,
          label: '',
          questionNumber: '',
          type: 'text',
          required: false,
          calcOperation: 'sum',
          calcSources: [],
          optionsRaw: 'Yes\nNo',
        }
      : null,
  );
  const [addingSectionName, setAddingSectionName] = useState<string | null>(
    null,
  );

  // Super Admin organization release selection (intentionally selected during Publish step)
  const [targetOrgs, setTargetOrgs] = useState<SuperAdminCollectTargetOrg[]>([]);
  const [selectedOrgIds, setSelectedOrgIds] = useState<string[]>([]);
  const [orgSearch, setOrgSearch] = useState('');
  const [loadingOrgs, setLoadingOrgs] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isSuperAdminRelease) return;
    let active = true;
    setLoadingOrgs(true);
    apiClient
      .get<{ items: SuperAdminCollectTargetOrg[] }>('/collect/admin/organizations')
      .then((res) => {
        if (!active) return;
        setTargetOrgs(res.data.items);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load active organizations for form release.',
        );
      })
      .finally(() => {
        if (active) setLoadingOrgs(false);
      });
    return () => {
      active = false;
    };
  }, [apiClient, isSuperAdminRelease]); // eslint-disable-line react-hooks/exhaustive-deps

  const availableNumericCols = useMemo(
    () => collectCalculableColumns(nodes),
    [nodes],
  );

  const filteredOrgs = useMemo(() => {
    const q = orgSearch.trim().toLowerCase();
    if (!q) return targetOrgs;
    return targetOrgs.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        o.code.toLowerCase().includes(q) ||
        (o.orgUid ?? '').toLowerCase().includes(q),
    );
  }, [orgSearch, targetOrgs]);

  const startAddColumn = (sectionId: string | null) => {
    setAddingSectionName(null);
    setAddDraft({
      targetSectionId: sectionId,
      label: '',
      questionNumber: '',
      type: 'text',
      required: false,
      calcOperation: 'sum',
      calcSources: [],
      optionsRaw: 'Yes\nNo',
    });
  };

  const handleConfirmAddSection = () => {
    const cleanName = (addingSectionName ?? '').trim();
    if (!cleanName) {
      setError('Enter a Section Header Name.');
      return;
    }
    setError(null);
    const secId = makeNodeId('sec');
    const secNode: CollectSectionNode = {
      kind: 'section',
      id: secId,
      name: buildUniqueFieldName(cleanName, nodes),
      label: cleanName,
      children: [],
    };
    setNodes((prev) => [...prev, secNode]);
    setAddingSectionName(null);
    // Immediately offer "Add Column" inside this newly created section!
    setAddDraft({
      targetSectionId: secId,
      label: '',
      questionNumber: '',
      type: 'text',
      required: false,
      calcOperation: 'sum',
      calcSources: [],
      optionsRaw: 'Yes\nNo',
    });
  };

  const handleConfirmAddColumn = () => {
    if (!addDraft) return;
    const cleanLabel = addDraft.label.trim();
    if (!cleanLabel) {
      setError('Enter a column name or question first.');
      return;
    }
    if (addDraft.type === 'calculation' && addDraft.calcSources.length === 0) {
      setError('Select at least one numeric column for this calculation.');
      return;
    }
    setError(null);

    const parsedOptions: CollectChoiceOption[] | undefined = isChoiceType(
      addDraft.type,
    )
      ? addDraft.optionsRaw
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            const [val, lbl] = line.includes('|')
              ? line.split('|', 2)
              : [slugifyName(line), line];
            return {
              value: val.trim() || slugifyName(line),
              label: (lbl ?? val).trim(),
            };
          })
      : undefined;

    const isGeoOrTimestamp = [
      'gps',
      'latitude',
      'longitude',
      'location_accuracy',
      'submission_date',
      'submission_time',
      'server_timestamp',
    ].includes(addDraft.type);
    const isGeoType = [
      'gps',
      'latitude',
      'longitude',
      'location_accuracy',
    ].includes(addDraft.type);

    const parsedQNum = parseQuestionNumberInput(addDraft.questionNumber);
    const newQuestion: CollectQuestionNode = {
      kind: 'question',
      id: makeNodeId('q'),
      name: buildUniqueFieldName(cleanLabel, nodes),
      label: cleanLabel,
      questionNumber: parsedQNum,
      type: addDraft.type,
      validation: { required: addDraft.required },
      options: parsedOptions,
      condition: null,
      captureMode: isGeoOrTimestamp ? 'auto' : undefined,
      consentReason: isGeoType
        ? 'Captures location coordinates with your permission to verify where this form was submitted.'
        : undefined,
      calculation:
        addDraft.type === 'calculation'
          ? {
              operation: addDraft.calcOperation,
              sourceFieldNames: [...addDraft.calcSources],
              decimalPlaces: 2,
            }
          : null,
    };

    if (addDraft.targetSectionId) {
      setNodes((prev) =>
        prev.map((node) => {
          if (
            node.kind === 'section' &&
            node.id === addDraft.targetSectionId
          ) {
            return { ...node, children: [...node.children, newQuestion] };
          }
          return node;
        }),
      );
    } else {
      setNodes((prev) => [...prev, newQuestion]);
    }
    setAddDraft(null);
  };

  const addRepeatBlock = () => {
    const rep: CollectRepeatGroupNode = {
      kind: 'repeat_group',
      id: makeNodeId('rep'),
      name: buildUniqueFieldName(`repeat_${nodes.length + 1}`, nodes),
      label: `Repeat Group ${nodes.length + 1}`,
      minRepeat: 1,
      children: [
        {
          kind: 'question',
          id: makeNodeId('q'),
          name: buildUniqueFieldName('item_name', nodes),
          label: 'Item Name',
          type: 'text',
          validation: { required: true },
          condition: null,
        },
      ],
    };
    setNodes((prev) => [...prev, rep]);
  };

  const totalColumnsCount = useMemo(() => {
    let total = 0;
    const walk = (list: readonly CollectFormNode[]) => {
      for (const n of list) {
        if (n.kind === 'question') total += 1;
        else walk(n.children);
      }
    };
    walk(nodes);
    return total;
  }, [nodes]);

  const duplicateQuestionNumbers = useMemo(
    () => findDuplicateQuestionNumbers(nodes),
    [nodes],
  );

  const sortedPreviewQuestions = useMemo(() => {
    const sorted = sortNodesByQuestionNumber(nodes);
    const flat: Array<{
      id: string;
      label: string;
      type: CollectFieldType;
      required: boolean;
      questionNumber: number | null;
      sectionLabel: string | null;
    }> = [];
    const walk = (list: readonly CollectFormNode[], sectionLabel: string | null) => {
      for (const n of list) {
        if (n.kind === 'question') {
          flat.push({
            id: n.id,
            label: n.label || n.name,
            type: n.type,
            required: Boolean(n.validation?.required),
            questionNumber: n.questionNumber ?? null,
            sectionLabel,
          });
        } else {
          walk(n.children, n.label);
        }
      }
    };
    walk(sorted, null);
    return flat;
  }, [nodes]);

  const handleAutoNumber = () => {
    setError(null);
    const assign = (list: readonly CollectFormNode[]): CollectFormNode[] => {
      let counter = 1;
      return list.map((node) => {
        if (node.kind === 'question') {
          const updated: CollectQuestionNode = {
            ...node,
            questionNumber: counter,
          };
          counter += 1;
          return updated;
        }
        return {
          ...node,
          children: assign(node.children),
        };
      });
    };
    setNodes((prev) => assign(prev));
  };

  const handleSortByQuestionNumber = () => {
    setError(null);
    setNodes((prev) => sortNodesByQuestionNumber(prev));
  };

  const validateDesignStep = (): boolean => {
    if (title.trim().length < 2) {
      setError('Enter a Form Title (at least 2 characters).');
      return false;
    }
    if (totalColumnsCount === 0) {
      setError('Add at least one column / question to the questionnaire first.');
      return false;
    }
    if (duplicateQuestionNumbers.length > 0) {
      setError(
        `Duplicate question number(s): ${duplicateQuestionNumbers
          .map((n) => `Q${n}`)
          .join(', ')}. Assign a unique Q# to each question before publishing.`,
      );
      return false;
    }
    const invalidCalcLabels: string[] = [];
    const checkCalcs = (list: readonly CollectFormNode[]) => {
      for (const n of list) {
        if (n.kind === 'question') {
          if (
            n.type === 'calculation' &&
            (!n.calculation || n.calculation.sourceFieldNames.length === 0)
          ) {
            invalidCalcLabels.push(n.label || n.name);
          }
        } else {
          checkCalcs(n.children);
        }
      }
    };
    checkCalcs(nodes);
    if (invalidCalcLabels.length > 0) {
      setError(
        `Select formula questions in Advanced for: ${invalidCalcLabels.join(', ')}.`,
      );
      return false;
    }
    return true;
  };

  const handleGoToPublishStep = () => {
    setError(null);
    if (!validateDesignStep()) return;
    setStep('publish');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validateDesignStep()) {
      setStep('design');
      return;
    }
    if (isSuperAdminRelease && step !== 'publish') {
      setStep('publish');
      return;
    }
    if (isSuperAdminRelease && selectedOrgIds.length === 0) {
      setError('Select at least one Organization to receive this questionnaire.');
      return;
    }

    const sortedSchema = sortSchemaByQuestionNumbers({
      schemaFormatVersion: 1,
      title: title.trim(),
      description: description.trim() || undefined,
      nodes,
      metadata: {
        sourceType: 'internal',
      },
    });

    const versionLabel =
      mode === 'new_version' && initialForm
        ? `v${initialForm.currentVersionNumber + 1}.0`
        : 'v1.0';

    setSubmitting(true);
    try {
      if (isSuperAdminRelease && onReleaseToOrgs) {
        await onReleaseToOrgs({
          title: title.trim(),
          description: description.trim(),
          versionLabel,
          changelog: 'Published via Questionnaire Form Builder',
          assignToAllOrgUsers,
          targetOrganizationIds: selectedOrgIds.map(Number),
          schema: sortedSchema,
        });
      } else {
        await onSave({
          title: title.trim(),
          description: description.trim(),
          versionLabel,
          changelog:
            mode === 'new_version'
              ? 'Updated questionnaire structure and question numbering'
              : 'Initial release',
          assignToAllOrgUsers,
          schema: sortedSchema,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save form.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Simple Form Builder"
    >
      <div className="m2-blue-card w-full max-w-4xl max-h-[92vh] bg-white rounded-xl border-[1.5px] shadow-2xl flex flex-col overflow-hidden">
        <div className="m2-gradient-section-header px-5 py-4 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold">
              {mode === 'new_version'
                ? `Update Form — ${initialForm?.title}`
                : 'Field Data Collection Form Builder'}
            </h2>
            <p className="text-xs opacity-90 mt-0.5">
              {releaseSummaryNote ||
                'Add fields (Text, No., Calculation, Choices, Date, Photo, GPS), organize with sections, and connect directly to Team Admin & User Collect dashboards.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close builder"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex-1 overflow-y-auto p-5 space-y-5"
        >
          {isSuperAdminRelease ? (
            <div className="flex flex-wrap items-center gap-2 pb-3 border-b border-slate-200">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep('design');
                }}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  step === 'design'
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <span className="font-mono">1.</span>
                <span>Design Questions & Q#</span>
              </button>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <button
                type="button"
                onClick={handleGoToPublishStep}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  step === 'publish'
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <span className="font-mono">2.</span>
                <span>Select Organizations & Publish</span>
              </button>
            </div>
          ) : null}

          {error ? <ErrorState message={error} /> : null}

          {step === 'design' || !isSuperAdminRelease ? (
            <>
              {/* Form Name & Description */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Form Name / Title
                  </label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Monthly Sales & Inventory Report"
                    className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Short Instructions (optional)
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Notes for staff filling this form"
                    className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-slate-900"
                  />
                </div>
              </div>

              {/* Interactive Column & Section Builder */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Questions / Columns
                    </h3>
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      ({totalColumnsCount} question{totalColumnsCount === 1 ? '' : 's'})
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {totalColumnsCount >= 2 ? (
                      <>
                        <button
                          type="button"
                          onClick={handleAutoNumber}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                        >
                          <ListOrdered className="w-3.5 h-3.5" />
                          <span>Auto-Number</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleSortByQuestionNumber}
                          className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap shrink-0"
                        >
                          <ArrowUpDown className="w-3.5 h-3.5" />
                          <span>Sort by Q#</span>
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => startAddColumn(null)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Column</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddDraft(null);
                        setAddingSectionName('');
                      }}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <FolderPlus className="w-3.5 h-3.5" />
                      <span>Add Section</span>
                    </button>
                    <button
                      type="button"
                      onClick={addRepeatBlock}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Repeat Group</span>
                    </button>
                  </div>
                </div>

                {totalColumnsCount >= 2 ? (
                  <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    Tip: Enter a custom <strong>Q#</strong> next to any question (for example, set the last question to <strong>1</strong>, the 3rd to <strong>2</strong>, the 5th to <strong>3</strong>). When you publish, all questions are automatically arranged by their <strong>Q#</strong> order.
                  </p>
                ) : null}

                {duplicateQuestionNumbers.length > 0 ? (
                  <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
                    Duplicate question number(s):{' '}
                    {duplicateQuestionNumbers.map((n) => `Q${n}`).join(', ')}. Give each question a unique number before publishing.
                  </div>
                ) : null}

                {nodes.length === 0 && !addDraft && addingSectionName === null ? (
                  <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center space-y-3">
                    <p className="text-sm font-semibold text-slate-800">
                      Start building your questionnaire
                    </p>
                    <p className="text-xs text-slate-600">
                      Click Add Column to add questions, GPS capture, date/time capture, calculations, and custom Q# numbers, then click Publish.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => startAddColumn(null)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Add Column</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddingSectionName('')}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <FolderPlus className="w-4 h-4" />
                        <span>Add Section</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-3">
                  {nodes.map((node, idx) => (
                    <NodeEditor
                      key={node.id}
                      node={node}
                      depth={0}
                      allSchemaNodes={nodes}
                      duplicateQuestionNumbers={duplicateQuestionNumbers}
                      activeAddDraft={addDraft}
                      onStartAddColumnInSection={(secId) => startAddColumn(secId)}
                      onChangeAddDraft={setAddDraft}
                      onConfirmAddDraft={handleConfirmAddColumn}
                      onCancelAddDraft={() => setAddDraft(null)}
                      onChange={(next) => {
                        setNodes((prev) => {
                          const copy = [...prev];
                          copy[idx] = next;
                          return copy;
                        });
                      }}
                      onDelete={() =>
                        setNodes((prev) => prev.filter((_, i) => i !== idx))
                      }
                      onMove={(dir) => {
                        const target = idx + dir;
                        if (target < 0 || target >= nodes.length) return;
                        setNodes((prev) => {
                          const copy = [...prev];
                          const [item] = copy.splice(idx, 1);
                          copy.splice(target, 0, item);
                          return copy;
                        });
                      }}
                      canMoveUp={idx > 0}
                      canMoveDown={idx < nodes.length - 1}
                    />
                  ))}

                  {/* Add Top-Level Column Panel */}
                  {addDraft && addDraft.targetSectionId === null ? (
                    <InlineAddColumnPanel
                      draft={addDraft}
                      sectionName={null}
                      availableNumericCols={availableNumericCols}
                      onChange={setAddDraft}
                      onConfirm={handleConfirmAddColumn}
                      onCancel={() => setAddDraft(null)}
                    />
                  ) : null}

                  {/* Add Section Prompt Panel */}
                  {addingSectionName !== null ? (
                    <div className="rounded-xl border-2 border-slate-800 bg-slate-50 p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-800">
                          New Section Header
                        </p>
                        <button
                          type="button"
                          onClick={() => setAddingSectionName(null)}
                          aria-label="Cancel add section"
                          className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          type="text"
                          autoFocus
                          value={addingSectionName}
                          onChange={(e) => setAddingSectionName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleConfirmAddSection();
                            }
                          }}
                          placeholder="Enter Section Header Name (e.g. Stock Details)"
                          className="flex-1 min-h-[42px] px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
                        />
                        <button
                          type="button"
                          disabled={!addingSectionName.trim()}
                          onClick={handleConfirmAddSection}
                          className="min-h-[42px] px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white disabled:opacity-50 whitespace-nowrap"
                        >
                          Create Section & Add Column
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>

              {mode === 'create' && !isSuperAdminRelease ? (
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={assignToAllOrgUsers}
                    onChange={(e) => setAssignToAllOrgUsers(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300"
                  />
                  <span>
                    Make form immediately available to all users in this organization
                  </span>
                </label>
              ) : null}
            </>
          ) : (
            /* Step 2 (Super Admin): Published Question Order Preview + Target Organization Picker */
            <div className="space-y-4">
              <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Published Question Order ({sortedPreviewQuestions.length})
                    </h3>
                    <p className="text-xs text-slate-600">
                      Arranged automatically by the <strong>Q#</strong> assigned to each question. Unnumbered questions appear after numbered ones.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep('design')}
                    className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
                  >
                    Change Q# / Edit Questions
                  </button>
                </div>

                <div className="max-h-52 overflow-y-auto divide-y divide-emerald-100 rounded-lg border border-emerald-200 bg-white">
                  {sortedPreviewQuestions.map((q, idx) => (
                    <div
                      key={q.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="inline-flex items-center justify-center min-w-[40px] px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 font-mono text-[11px] font-bold text-blue-900 shrink-0">
                          {q.questionNumber ? `Q${q.questionNumber}` : `#${idx + 1}`}
                        </span>
                        <span className="font-medium text-slate-900 truncate">
                          {q.sectionLabel ? `${q.sectionLabel} · ` : ''}
                          {q.label}
                          {q.required ? (
                            <span className="text-rose-600 ml-1">*</span>
                          ) : null}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500 shrink-0">
                        {ALL_FIELD_TYPES.find((ft) => ft.value === q.type)?.label ?? q.type}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="rounded-xl border border-blue-200 bg-blue-50/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-blue-700 shrink-0" />
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Which Organization(s) will use &ldquo;{title.trim()}&rdquo;?
                      </h3>
                      <p className="text-xs text-slate-600">
                        {selectedOrgIds.length} organization{selectedOrgIds.length === 1 ? '' : 's'} selected. Submitted data automatically routes to each selected organization&apos;s Admin & dedicated storage.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setSelectedOrgIds(targetOrgs.map((o) => o.id))}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedOrgIds([])}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={orgSearch}
                    onChange={(e) => setOrgSearch(e.target.value)}
                    placeholder="Search organization name, code, or UID..."
                    className="w-full min-h-[38px] pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900"
                  />
                </div>

                {loadingOrgs ? (
                  <p className="text-xs text-slate-500 py-2">
                    Loading active organizations...
                  </p>
                ) : filteredOrgs.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">
                    No active organizations match your search.
                  </p>
                ) : (
                  <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {filteredOrgs.map((org) => {
                      const checked = selectedOrgIds.includes(org.id);
                      return (
                        <label
                          key={org.id}
                          className={`flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'border-blue-600 bg-white ring-1 ring-blue-200'
                              : 'border-slate-200 bg-white/80 hover:bg-white'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedOrgIds((prev) =>
                                e.target.checked
                                  ? [...prev, org.id]
                                  : prev.filter((id) => id !== org.id),
                              );
                            }}
                            className="w-4 h-4 mt-0.5 rounded border-slate-300"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-900 truncate">
                              {org.name}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 truncate">
                              {org.orgUid || org.code} · Storage:{' '}
                              <span className="tabular-nums">
                                {formatBytesShort(org.storageUsedBytes)} /{' '}
                                {formatBytesShort(org.storageQuotaBytes)}
                              </span>
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </section>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={assignToAllOrgUsers}
                  onChange={(e) => setAssignToAllOrgUsers(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span>
                  Make form immediately available to all users in selected organization(s)
                </span>
              </label>
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              {isSuperAdminRelease && step === 'publish' ? (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep('design');
                  }}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Questions</span>
                </button>
              ) : null}
            </div>

            <div className="flex items-center gap-2.5 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Cancel
              </button>

              {isSuperAdminRelease && step === 'design' ? (
                <button
                  type="button"
                  onClick={handleGoToPublishStep}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-sm font-semibold text-white whitespace-nowrap"
                >
                  <Send className="w-4 h-4" />
                  <span>Publish & Select Organizations</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={
                    submitting ||
                    (isSuperAdminRelease && selectedOrgIds.length === 0)
                  }
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-sm font-semibold text-white disabled:opacity-60 whitespace-nowrap"
                >
                  <Send className="w-4 h-4" />
                  <span>
                    {submitting
                      ? 'Publishing...'
                      : mode === 'new_version'
                        ? 'Publish New Version'
                        : isSuperAdminRelease
                          ? `Confirm & Publish to ${selectedOrgIds.length} Organization${selectedOrgIds.length === 1 ? '' : 's'}`
                          : 'Publish Form'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
