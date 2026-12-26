import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { M2ApiClient } from '../../../shared/api/client.ts';
import {
  autoDetectSheetMapping,
  exportSheetRowsToCsv,
  NIGERIAN_BANKS,
  parseTextFileToEditableSheet,
  validateInteractiveSheetRows,
  type InteractiveValidationResult,
  type SheetMappingSelection,
} from '../../../shared/validation/nubanAndSheet.ts';
import { useBackHandler } from '../../lib/backNavigation.ts';
import { ErrorState, SuccessBanner } from '../StateViews.tsx';

const ISSUE_LABELS: Record<string, string> = {
  MISSING_ACCOUNT_NUMBER: 'Missing Account No.',
  INVALID_ACCOUNT_CHARACTERS: 'Non-Digit Account No.',
  INCOMPLETE_ACCOUNT_NUMBER: 'Incomplete Account No.',
  ACCOUNT_BANK_MISMATCH: 'Account / Bank Mismatch',
  MISSING_ACCOUNT_NAME: 'Missing Account Name',
  MISSING_BANK: 'Missing Bank',
  UNRECOGNIZED_BANK: 'Unrecognized Bank',
  BANK_NAME_CODE_MISMATCH: 'Bank Name / Code Mismatch',
  DUPLICATE_ACCOUNT_NUMBER: 'Duplicate Account No.',
  INVALID_EMAIL: 'Invalid Email',
  INVALID_PHONE: 'Invalid Phone',
};

const PAGE_SIZE = 50;

export function InteractiveSheetValidator({
  apiClient,
  onSendXlsxToServerJob,
}: {
  apiClient: M2ApiClient;
  onSendXlsxToServerJob?: (file: File) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [sheetNames, setSheetNames] = useState<string[]>([]);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState(0);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [truncated, setTruncated] = useState(false);

  const [mapping, setMapping] = useState<SheetMappingSelection>({
    accountNumberColumn: '',
    accountNameColumn: '',
    bankNameColumn: '',
    bankCodeColumn: '',
  });

  const [validationEnabled, setValidationEnabled] = useState(false);
  const [rowFilter, setRowFilter] = useState<'ALL' | 'ISSUES' | 'VALID'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [addingColumnName, setAddingColumnName] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useBackHandler(Boolean(fileName), () => {
    setSourceFile(null);
    setFileName('');
    setHeaders([]);
    setRows([]);
    setSheetNames([]);
    setValidationEnabled(false);
    setError(null);
    setNotice(null);
  });

  const loadFile = async (file: File, sheetIdx = 0) => {
    setError(null);
    setNotice(null);
    setLoadingFile(true);
    setValidationEnabled(false);
    setRowFilter('ALL');
    setSearchQuery('');
    setPage(1);

    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx')) {
        const buffer = await file.arrayBuffer();
        const res = await apiClient.uploadBinary<{
          fileName: string;
          headers: string[];
          rows: Record<string, string>[];
          sheetNames: string[];
          selectedSheetIndex: number;
          detectedMapping: SheetMappingSelection;
          truncated: boolean;
        }>(
          '/validation/parse-preview',
          buffer,
          {
            'X-File-Name': encodeURIComponent(file.name),
            'X-Sheet-Index': String(sheetIdx),
          },
          'POST',
        );
        setSourceFile(file);
        setFileName(res.data.fileName);
        setSheetNames(res.data.sheetNames);
        setSelectedSheetIndex(res.data.selectedSheetIndex);
        setHeaders(res.data.headers);
        setRows(res.data.rows);
        setTruncated(res.data.truncated);
        setMapping(res.data.detectedMapping);
        setNotice(
          `Opened "${res.data.fileName}" (${res.data.rows.length} row${res.data.rows.length === 1 ? '' : 's'}, ${res.data.headers.length} column${res.data.headers.length === 1 ? '' : 's'}). Edit, add, or delete rows, then click Run Validation.`,
        );
      } else {
        if (lower.endsWith('.xls')) {
          throw new Error(
            'Legacy binary .xls cannot be opened directly in-browser. Save as .xlsx or .csv and upload again.',
          );
        }
        const text = await file.text();
        const parsed = parseTextFileToEditableSheet(text, file.name);
        if (parsed.headers.length === 0) {
          throw new Error(
            'Could not detect columns in this file. Supported formats: .xlsx, .csv, .tsv, .json, .xml, .txt.',
          );
        }
        setSourceFile(file);
        setFileName(file.name);
        setSheetNames([file.name]);
        setSelectedSheetIndex(0);
        setHeaders(parsed.headers);
        setRows(parsed.rows);
        setTruncated(false);
        setMapping(autoDetectSheetMapping(parsed.headers));
        setNotice(
          `Opened "${file.name}" (${parsed.rows.length} row${parsed.rows.length === 1 ? '' : 's'}, ${parsed.headers.length} column${parsed.headers.length === 1 ? '' : 's'}). Edit, add, or delete rows, then click Run Validation.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to open uploaded file. Check the file format and try again.',
      );
    } finally {
      setLoadingFile(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const validation: InteractiveValidationResult | null = useMemo(() => {
    if (!validationEnabled || rows.length === 0) return null;
    return validateInteractiveSheetRows(rows, headers, mapping);
  }, [headers, mapping, rows, validationEnabled]);

  const handleRunValidation = () => {
    setError(null);
    if (rows.length === 0) {
      setError('Add at least one row before running validation.');
      return;
    }
    if (!mapping.accountNumberColumn && !mapping.bankNameColumn && !mapping.bankCodeColumn) {
      setError(
        'Select at least the Account Number column or Bank Name column before validating.',
      );
      return;
    }
    setValidationEnabled(true);
    setPage(1);
    const res = validateInteractiveSheetRows(rows, headers, mapping);
    if (res.totalIssues === 0) {
      setNotice(`Validation complete: all ${res.totalRows} row(s) passed with zero issues.`);
    } else {
      setNotice(null);
    }
  };

  const updateCell = (rowIndex: number, col: string, val: string) => {
    setRows((prev) => {
      const copy = [...prev];
      copy[rowIndex] = { ...copy[rowIndex], [col]: val };
      return copy;
    });
  };

  const handleAddRow = () => {
    const blank: Record<string, string> = {};
    headers.forEach((h) => {
      blank[h] = '';
    });
    setRows((prev) => {
      const next = [...prev, blank];
      setPage(Math.max(1, Math.ceil(next.length / PAGE_SIZE)));
      return next;
    });
    setRowFilter('ALL');
  };

  const handleDeleteRow = (rowIndex: number) => {
    setRows((prev) => prev.filter((_, idx) => idx !== rowIndex));
  };

  const handleConfirmAddColumn = () => {
    const clean = (addingColumnName ?? '').trim();
    if (!clean) return;
    if (headers.includes(clean)) {
      setError(`Column "${clean}" already exists.`);
      return;
    }
    setError(null);
    setHeaders((prev) => [...prev, clean]);
    setRows((prev) => prev.map((r) => ({ ...r, [clean]: '' })));
    setAddingColumnName(null);
  };

  const handleDownloadCsv = () => {
    const csv = exportSheetRowsToCsv(headers, rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = fileName.replace(/\.[^.]+$/, '') || 'validated-data';
    a.href = url;
    a.download = `${base}-edited.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJson = () => {
    const json = JSON.stringify(rows, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const base = fileName.replace(/\.[^.]+$/, '') || 'validated-data';
    a.href = url;
    a.download = `${base}-edited.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const filteredRowEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows
      .map((row, rowIndex) => ({ row, rowIndex }))
      .filter(({ row, rowIndex }) => {
        if (validation) {
          const hasIssues = Boolean(validation.rowIssuesMap[rowIndex]?.length);
          if (rowFilter === 'ISSUES' && !hasIssues) return false;
          if (rowFilter === 'VALID' && hasIssues) return false;
        }
        if (q) {
          return headers.some((h) =>
            String(row[h] ?? '').toLowerCase().includes(q),
          );
        }
        return true;
      });
  }, [headers, rowFilter, rows, searchQuery, validation]);

  const totalPages = Math.max(1, Math.ceil(filteredRowEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageEntries = filteredRowEntries.slice(
    (safePage - 1) * PAGE_SIZE,
    safePage * PAGE_SIZE,
  );

  const bankSuggestionsListId = 'm2-nigerian-banks-datalist';

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
      <datalist id={bankSuggestionsListId}>
        {NIGERIAN_BANKS.map((b) => (
          <option key={b.code} value={b.name}>
            {b.code}
          </option>
        ))}
      </datalist>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-blue-700 shrink-0" />
            <h2 className="text-base sm:text-lg font-semibold text-slate-900 truncate">
              {fileName
                ? `Open File Editor — ${fileName}`
                : 'Open, Edit & Validate Uploaded File'}
            </h2>
          </div>
          <p className="text-xs text-slate-600 mt-0.5">
            Upload any format (<strong>.xlsx, .csv, .tsv, .json, .xml, .txt</strong>) to open it immediately, edit/add/delete rows, and highlight invalid account numbers &amp; bank mismatches in <strong className="text-rose-700">red</strong>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.csv,.tsv,.json,.xml,.txt"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadFile(f, 0);
            }}
          />
          <button
            type="button"
            disabled={loadingFile}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[40px] px-4 py-2 inline-flex items-center gap-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white disabled:opacity-60 whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            <span>
              {loadingFile
                ? 'Opening File...'
                : fileName
                  ? 'Open Another File'
                  : 'Upload & Open File'}
            </span>
          </button>

          {fileName ? (
            <button
              type="button"
              onClick={() => {
                setSourceFile(null);
                setFileName('');
                setHeaders([]);
                setRows([]);
                setSheetNames([]);
                setValidationEnabled(false);
                setError(null);
                setNotice(null);
              }}
              className="min-h-[40px] px-3 py-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          ) : null}
        </div>
      </div>

      {error ? <ErrorState title="File error" message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {!fileName ? (
        <div
          className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/70 p-8 text-center space-y-3 cursor-pointer hover:border-blue-400 hover:bg-blue-50/20 transition-colors"
          onClick={() => fileInputRef.current?.click()}
        >
          <FileSpreadsheet className="w-10 h-10 text-blue-600 mx-auto" />
          <div>
            <p className="text-sm font-semibold text-slate-900">
              Click to upload &amp; open your file
            </p>
            <p className="text-xs text-slate-600 mt-1">
              Supports Excel (.xlsx), CSV (.csv), TSV (.tsv), JSON (.json), XML (.xml), and Text (.txt). Every cell opens immediately for editing, adding, deleting, and bank account validation.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {truncated ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              Showing the first 5,000 rows for smooth editing. For larger Excel files, use the background validation job below.
            </div>
          ) : null}

          {/* Multi-sheet selector for Excel files */}
          {sheetNames.length > 1 && sourceFile ? (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-700">Worksheet:</span>
              {sheetNames.map((name, idx) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => void loadFile(sourceFile, idx)}
                  className={`px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                    idx === selectedSheetIndex
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : null}

          {/* Column Mapping Bar */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                1. Confirm Columns to Validate
              </p>
              <button
                type="button"
                onClick={handleRunValidation}
                className="min-h-[40px] px-4 py-2 inline-flex items-center gap-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-xs font-semibold text-white shadow-sm whitespace-nowrap"
              >
                <ShieldAlert className="w-4 h-4" />
                <span>
                  {validationEnabled ? 'Re-Run Validation' : 'Run Validation'}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Account Number Column
                </label>
                <select
                  value={mapping.accountNumberColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      accountNumberColumn: e.target.value,
                    }))
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                >
                  <option value="">(Skip)</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Account Name Column
                </label>
                <select
                  value={mapping.accountNameColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      accountNameColumn: e.target.value,
                    }))
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                >
                  <option value="">(Skip)</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Bank Name Column
                </label>
                <select
                  value={mapping.bankNameColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      bankNameColumn: e.target.value,
                    }))
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                >
                  <option value="">(Skip)</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-600 mb-1">
                  Bank Code Column (Optional)
                </label>
                <select
                  value={mapping.bankCodeColumn}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      bankCodeColumn: e.target.value,
                    }))
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
                >
                  <option value="">(None)</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* RED Issues Summary Panel (after validation runs) */}
          {validation ? (
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                validation.totalIssues > 0
                  ? 'border-rose-300 bg-rose-50/70'
                  : 'border-emerald-300 bg-emerald-50/70'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  {validation.totalIssues > 0 ? (
                    <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                  )}
                  <div>
                    <h3
                      className={`text-sm font-bold ${
                        validation.totalIssues > 0
                          ? 'text-rose-900'
                          : 'text-emerald-900'
                      }`}
                    >
                      {validation.totalIssues > 0
                        ? `${validation.totalIssues} Validation Issue${validation.totalIssues === 1 ? '' : 's'} Found Across ${validation.issueRowCount} Row${validation.issueRowCount === 1 ? '' : 's'}`
                        : `All ${validation.totalRows} Rows Are Valid!`}
                    </h3>
                    <p
                      className={`text-xs ${
                        validation.totalIssues > 0
                          ? 'text-rose-700'
                          : 'text-emerald-800'
                      }`}
                    >
                      {validation.totalIssues > 0
                        ? 'Problem cells are highlighted in red below. Fix any cell directly and the red warning clears automatically.'
                        : 'No incomplete account numbers, bank mismatches, or missing fields detected.'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs font-semibold tabular-nums">
                  <span className="px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-800">
                    Total: {validation.totalRows}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-emerald-100 border border-emerald-300 text-emerald-900">
                    Valid: {validation.validRowCount}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-rose-600 text-white">
                    Issues: {validation.issueRowCount}
                  </span>
                </div>
              </div>

              {validation.totalIssues > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {Object.entries(validation.summaryByCode).map(([code, count]) => (
                    <span
                      key={code}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-rose-300 text-[11px] font-semibold text-rose-800"
                    >
                      <span>{ISSUE_LABELS[code] ?? code}:</span>
                      <span className="font-mono tabular-nums text-rose-700">
                        {count}
                      </span>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Toolbar: Add Row, Add Column, Filter, Search, Download */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddRow}
                className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-xs font-semibold text-white whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Row</span>
              </button>

              <button
                type="button"
                onClick={() => setAddingColumnName('')}
                className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Column</span>
              </button>

              {validation ? (
                <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden text-xs font-semibold">
                  {(
                    [
                      ['ALL', `All (${rows.length})`],
                      ['ISSUES', `Issues (${validation.issueRowCount})`],
                      ['VALID', `Valid (${validation.validRowCount})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setRowFilter(key);
                        setPage(1);
                      }}
                      className={`px-3 py-1.5 transition-colors ${
                        rowFilter === key
                          ? key === 'ISSUES'
                            ? 'bg-rose-600 text-white'
                            : 'bg-blue-700 text-white'
                          : 'bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search rows..."
                  className="min-h-[36px] pl-8 pr-3 rounded-lg border border-slate-300 bg-slate-50 text-xs w-44 sm:w-56"
                />
              </div>

              <button
                type="button"
                onClick={handleDownloadCsv}
                className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download CSV</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadJson}
                className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>JSON</span>
              </button>

              {onSendXlsxToServerJob &&
              sourceFile &&
              sourceFile.name.toLowerCase().endsWith('.xlsx') ? (
                <button
                  type="button"
                  onClick={() => onSendXlsxToServerJob(sourceFile)}
                  className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 text-xs font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Full Bank Job</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Inline Add Column prompt */}
          {addingColumnName !== null ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/50 p-3">
              <input
                type="text"
                autoFocus
                value={addingColumnName}
                onChange={(e) => setAddingColumnName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleConfirmAddColumn();
                  }
                }}
                placeholder="New column name (e.g. Bank Code, Notes)"
                className="flex-1 min-w-[200px] min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs"
              />
              <button
                type="button"
                disabled={!addingColumnName.trim()}
                onClick={handleConfirmAddColumn}
                className="min-h-[36px] px-3.5 rounded-lg bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                Save Column
              </button>
              <button
                type="button"
                onClick={() => setAddingColumnName(null)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-700"
              >
                Cancel
              </button>
            </div>
          ) : null}

          {/* Editable Data Grid with RED Cell Validation Highlights */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-2.5 py-2.5 font-semibold w-12 text-center">#</th>
                  {headers.map((h) => (
                    <th key={h} className="px-2.5 py-2.5 font-semibold min-w-[160px]">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">{h}</span>
                        {h === mapping.accountNumberColumn ? (
                          <span className="text-[10px] font-mono font-bold text-blue-700 bg-blue-50 border border-blue-200 rounded px-1">
                            Acct
                          </span>
                        ) : h === mapping.bankNameColumn ? (
                          <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1">
                            Bank
                          </span>
                        ) : h === mapping.accountNameColumn ? (
                          <span className="text-[10px] font-mono font-bold text-slate-600 bg-white border border-slate-200 rounded px-1">
                            Name
                          </span>
                        ) : null}
                      </div>
                    </th>
                  ))}
                  <th className="px-2.5 py-2.5 font-semibold w-14 text-center">Del</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {pageEntries.length === 0 ? (
                  <tr>
                    <td
                      colSpan={headers.length + 2}
                      className="px-4 py-8 text-center text-slate-500 text-xs"
                    >
                      {rowFilter === 'ISSUES'
                        ? 'No rows with validation issues.'
                        : 'No matching rows. Click "Add Row" to insert data.'}
                    </td>
                  </tr>
                ) : (
                  pageEntries.map(({ row, rowIndex }) => {
                    const rowIssues = validation?.rowIssuesMap[rowIndex] ?? [];
                    const rowHasError = rowIssues.length > 0;
                    return (
                      <tr
                        key={rowIndex}
                        className={
                          rowHasError ? 'bg-rose-50/40' : 'hover:bg-slate-50/60'
                        }
                      >
                        <td className="px-2 py-2 text-center align-top">
                          <span
                            className={`inline-flex items-center justify-center min-w-[26px] h-6 px-1 rounded font-mono text-[11px] font-semibold tabular-nums ${
                              rowHasError
                                ? 'bg-rose-600 text-white'
                                : validation
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  : 'text-slate-500'
                            }`}
                          >
                            {rowIndex + 1}
                          </span>
                        </td>

                        {headers.map((h) => {
                          const cellIssues =
                            validation?.cellIssuesMap[`${rowIndex}::${h}`] ?? [];
                          const hasCellError = cellIssues.length > 0;
                          const isBankNameCol = h === mapping.bankNameColumn;
                          return (
                            <td key={h} className="px-2 py-1.5 align-top">
                              <input
                                type="text"
                                list={
                                  isBankNameCol ? bankSuggestionsListId : undefined
                                }
                                value={row[h] ?? ''}
                                onChange={(e) =>
                                  updateCell(rowIndex, h, e.target.value)
                                }
                                aria-label={`Row ${rowIndex + 1} ${h}`}
                                className={`w-full min-h-[34px] px-2 rounded-md text-xs transition-colors focus:outline-none focus:ring-2 ${
                                  hasCellError
                                    ? 'border-2 border-rose-500 bg-rose-50 text-rose-950 font-semibold focus:ring-rose-500'
                                    : 'border border-slate-200 bg-white text-slate-900 focus:border-blue-500 focus:ring-blue-500/30'
                                } ${
                                  h === mapping.accountNumberColumn
                                    ? 'font-mono tabular-nums'
                                    : ''
                                }`}
                              />
                              {hasCellError ? (
                                <div className="mt-1 space-y-0.5">
                                  {cellIssues.map((iss, i) => (
                                    <div key={i} className="text-[11px] leading-tight">
                                      <p className="font-semibold text-rose-700">
                                        {iss.message}
                                      </p>
                                      {iss.suggestion ? (
                                        <p className="text-rose-600/90 mt-0.5">
                                          {iss.suggestion}
                                        </p>
                                      ) : null}
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </td>
                          );
                        })}

                        <td className="px-2 py-2 text-center align-top">
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(rowIndex)}
                            aria-label={`Delete row ${rowIndex + 1}`}
                            className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md border border-rose-200 text-rose-700 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
              <span>
                Showing {(safePage - 1) * PAGE_SIZE + 1}–
                {Math.min(safePage * PAGE_SIZE, filteredRowEntries.length)} of{' '}
                {filteredRowEntries.length} rows
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-medium disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="font-mono tabular-nums">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-medium disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
