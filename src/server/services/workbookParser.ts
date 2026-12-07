import type { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import type {
  ValidationColumnMappingConfig,
  WorkbookInspectionResult,
  WorksheetSummary,
} from '../../shared/types/tenant.ts';
import { ValidationError } from '../errors/AppError.ts';
import {
  autoDetectColumnMapping,
  encryptAccountNumber,
  hashAccountNumber,
  maskAccountNumber,
  maskSensitivePreviewCell,
} from './validationSecurity.ts';

export interface ParsedValidationRowChunkItem {
  readonly rowNumber: number;
  readonly originalRowData: Record<string, string>;
  readonly originalAccountNumberEncrypted: string;
  readonly originalAccountNumberMasked: string;
  readonly currentAccountNumberHash: string;
  readonly originalAccountName: string;
  readonly originalBankName: string;
  readonly originalBankCode: string | null;
}

function cellValueToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) {
    return '';
  }
  if (typeof val === 'string') {
    return val.trim();
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim();
    }
  }
  return String(val).trim();
}

function extractRowValues(row: ExcelJS.Row): string[] {
  const values = row.values;
  if (!Array.isArray(values)) {
    return [];
  }
  const result: string[] = [];
  for (let i = 1; i < values.length; i++) {
    result.push(cellValueToString(values[i] as ExcelJS.CellValue));
  }
  return result;
}

function assertSupportedExcelFileName(fileName: string): void {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.xls')) {
    throw new ValidationError(
      'Legacy binary .xls files are not supported by the streaming parser. Please save and upload the workbook as .xlsx.',
    );
  }
  if (!lower.endsWith('.xlsx')) {
    throw new ValidationError(
      'Only .xlsx Excel workbooks are supported for M2 Validation.',
    );
  }
}

export async function inspectWorkbookFromStream(input: {
  openStream: () => Promise<Readable>;
  fileId: string;
  fileName: string;
  selectedSheetIndex?: number;
  previewLimit?: number;
}): Promise<WorkbookInspectionResult> {
  assertSupportedExcelFileName(input.fileName);

  const previewLimit = input.previewLimit ?? 8;
  const stream = await input.openStream();
  const sheets: {
    sheetIndex: number;
    sheetName: string;
    headers: string[];
    estimatedRowCount: number;
    previewRows: Record<string, string>[];
  }[] = [];

  try {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(stream, {
      entries: 'emit',
      sharedStrings: 'cache',
      hyperlinks: 'ignore',
      styles: 'ignore',
      worksheets: 'emit',
    });

    let currentIndex = 0;
    for await (const worksheetReader of reader) {
      const sheetName =
        (worksheetReader as unknown as { name?: string }).name?.trim() ||
        `Sheet ${currentIndex + 1}`;
      let headers: string[] = [];
      let rowCount = 0;
      const previewRows: Record<string, string>[] = [];

      for await (const row of worksheetReader) {
        const rowCells = extractRowValues(row);
        const nonEmpty = rowCells.some((cell) => cell.length > 0);
        if (!nonEmpty) {
          continue;
        }

        if (headers.length === 0) {
          headers = rowCells.map((h, idx) => h || `Column_${idx + 1}`);
          continue;
        }

        rowCount += 1;
        if (previewRows.length < previewLimit) {
          const obj: Record<string, string> = {};
          for (let i = 0; i < headers.length; i++) {
            obj[headers[i]] = maskSensitivePreviewCell(rowCells[i] ?? '');
          }
          previewRows.push(obj);
        }
      }

      sheets.push({
        sheetIndex: currentIndex,
        sheetName,
        headers,
        estimatedRowCount: rowCount,
        previewRows,
      });
      currentIndex += 1;
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
    throw new ValidationError(
      'Unable to read workbook structure. Ensure the file is a valid, uncorrupted .xlsx Excel workbook.',
    );
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  if (sheets.length === 0) {
    throw new ValidationError(
      'Workbook does not contain any readable worksheets.',
    );
  }

  const chosenIndex =
    input.selectedSheetIndex !== undefined &&
    input.selectedSheetIndex >= 0 &&
    input.selectedSheetIndex < sheets.length
      ? input.selectedSheetIndex
      : 0;

  const chosenSheet = sheets[chosenIndex];
  if (!chosenSheet || chosenSheet.headers.length === 0) {
    throw new ValidationError(
      `Selected worksheet "${chosenSheet?.sheetName ?? chosenIndex}" has no header row.`,
    );
  }

  const summaries: WorksheetSummary[] = sheets.map((s) => ({
    sheetIndex: s.sheetIndex,
    sheetName: s.sheetName,
    estimatedRowCount: s.estimatedRowCount,
    headers: s.headers,
  }));

  return {
    fileId: input.fileId,
    fileName: input.fileName,
    sheets: summaries,
    selectedSheetIndex: chosenSheet.sheetIndex,
    selectedSheetName: chosenSheet.sheetName,
    headers: chosenSheet.headers,
    autoDetectedMapping: autoDetectColumnMapping(chosenSheet.headers),
    previewRows: chosenSheet.previewRows,
  };
}

export async function streamWorkbookMappedChunks(input: {
  openStream: () => Promise<Readable>;
  fileName: string;
  sheetIndex: number;
  mapping: ValidationColumnMappingConfig;
  chunkSize: number;
  onChunk: (
    rows: readonly ParsedValidationRowChunkItem[],
  ) => Promise<{ cancelled?: boolean } | void>;
}): Promise<{
  totalParsedRows: number;
  sheetName: string;
  cancelled: boolean;
}> {
  assertSupportedExcelFileName(input.fileName);

  const stream = await input.openStream();
  let totalParsedRows = 0;
  let sheetName = `Sheet ${input.sheetIndex + 1}`;
  let cancelled = false;
  let foundSheet = false;

  try {
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(stream, {
      entries: 'emit',
      sharedStrings: 'cache',
      hyperlinks: 'ignore',
      styles: 'ignore',
      worksheets: 'emit',
    });

    let currentIndex = 0;
    for await (const worksheetReader of reader) {
      if (currentIndex !== input.sheetIndex) {
        for await (const _row of worksheetReader) {
          // Skip rows of unselected sheets without retaining them in memory
        }
        currentIndex += 1;
        continue;
      }

      foundSheet = true;
      sheetName =
        (worksheetReader as unknown as { name?: string }).name?.trim() ||
        sheetName;

      let headers: string[] = [];
      let accountNumberIdx = -1;
      let accountNameIdx = -1;
      let bankNameIdx = -1;
      let bankCodeIdx = -1;
      let chunk: ParsedValidationRowChunkItem[] = [];
      let dataRowNumber = 0;

      for await (const row of worksheetReader) {
        const rowCells = extractRowValues(row);
        const nonEmpty = rowCells.some((cell) => cell.length > 0);
        if (!nonEmpty) {
          continue;
        }

        if (headers.length === 0) {
          headers = rowCells.map((h, idx) => h || `Column_${idx + 1}`);
          accountNumberIdx = headers.findIndex(
            (h) => h === input.mapping.accountNumberColumn,
          );
          accountNameIdx = headers.findIndex(
            (h) => h === input.mapping.accountNameColumn,
          );
          bankNameIdx = headers.findIndex(
            (h) => h === input.mapping.bankNameColumn,
          );
          bankCodeIdx = input.mapping.bankCodeColumn
            ? headers.findIndex((h) => h === input.mapping.bankCodeColumn)
            : -1;

          if (
            accountNumberIdx === -1 ||
            accountNameIdx === -1 ||
            bankNameIdx === -1
          ) {
            throw new ValidationError(
              'Confirmed column mapping does not match headers present in the selected worksheet.',
            );
          }
          continue;
        }

        dataRowNumber += 1;
        const rawAccountNumber = (rowCells[accountNumberIdx] ?? '').trim();
        const rawAccountName = (rowCells[accountNameIdx] ?? '').trim();
        const rawBankName = (rowCells[bankNameIdx] ?? '').trim();
        const rawBankCode =
          bankCodeIdx >= 0 ? (rowCells[bankCodeIdx] ?? '').trim() || null : null;

        const originalRowData: Record<string, string> = {};
        for (let i = 0; i < headers.length; i++) {
          const h = headers[i];
          const val = rowCells[i] ?? '';
          originalRowData[h] =
            i === accountNumberIdx ? maskAccountNumber(val) : maskSensitivePreviewCell(val);
        }

        chunk.push({
          rowNumber: dataRowNumber,
          originalRowData,
          originalAccountNumberEncrypted: encryptAccountNumber(rawAccountNumber),
          originalAccountNumberMasked: maskAccountNumber(rawAccountNumber),
          currentAccountNumberHash: hashAccountNumber(rawAccountNumber),
          originalAccountName: rawAccountName,
          originalBankName: rawBankName,
          originalBankCode: rawBankCode,
        });
        totalParsedRows += 1;

        if (chunk.length >= input.chunkSize) {
          const outcome = await input.onChunk(chunk);
          chunk = [];
          if (outcome?.cancelled) {
            cancelled = true;
            break;
          }
        }
      }

      if (!cancelled && chunk.length > 0) {
        const outcome = await input.onChunk(chunk);
        if (outcome?.cancelled) {
          cancelled = true;
        }
      }

      break;
    }
  } catch (err) {
    if (err instanceof ValidationError) {
      throw err;
    }
    throw new ValidationError(
      'Workbook streaming parse failed due to malformed or corrupted .xlsx data.',
    );
  } finally {
    if (!stream.destroyed) {
      stream.destroy();
    }
  }

  if (!foundSheet) {
    throw new ValidationError('Selected worksheet index was not found.');
  }

  return {
    totalParsedRows,
    sheetName,
    cancelled,
  };
}
