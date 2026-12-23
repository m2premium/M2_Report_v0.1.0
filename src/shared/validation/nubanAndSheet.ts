export interface NigerianBankEntry {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly accountNumberLength: number;
  readonly checkDigitType: 'cbn_nuban' | 'length_only';
}

export const NIGERIAN_BANKS: readonly NigerianBankEntry[] = [
  {
    code: '044',
    name: 'Access Bank',
    aliases: ['access', 'access bank', 'accessbank', 'diamond', 'diamond bank', '044'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '023',
    name: 'Citibank Nigeria',
    aliases: ['citibank', 'citi', 'citibank nigeria', '023'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '050',
    name: 'Ecobank Nigeria',
    aliases: ['ecobank', 'eco bank', 'ecobank nigeria', 'eco', '050'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '214',
    name: 'First City Monument Bank (FCMB)',
    aliases: ['fcmb', 'first city monument', 'first city monument bank', '214'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '070',
    name: 'Fidelity Bank',
    aliases: ['fidelity', 'fidelity bank', 'fidelity bridge', '070'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '011',
    name: 'First Bank of Nigeria',
    aliases: [
      'first bank',
      'firstbank',
      'first bank of nigeria',
      'first bank nigeria',
      'fbn',
      'first national',
      '011',
    ],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '058',
    name: 'Guaranty Trust Bank (GTBank)',
    aliases: [
      'gtbank',
      'gtb',
      'gt bank',
      'guaranty trust',
      'guaranty trust bank',
      'gtco',
      'apex commercial',
      '058',
    ],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '030',
    name: 'Heritage Bank',
    aliases: ['heritage', 'heritage bank', '030'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '301',
    name: 'Jaiz Bank',
    aliases: ['jaiz', 'jaiz bank', '301'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '082',
    name: 'Keystone Bank',
    aliases: ['keystone', 'keystone bank', '082'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '303',
    name: 'Lotus Bank',
    aliases: ['lotus', 'lotus bank', '303'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '076',
    name: 'Polaris Bank',
    aliases: ['polaris', 'polaris bank', 'skye', 'skye bank', '076'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '101',
    name: 'Providus Bank',
    aliases: ['providus', 'providus bank', '101'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '221',
    name: 'Stanbic IBTC Bank',
    aliases: ['stanbic', 'stanbic ibtc', 'stanbic ibtc bank', 'ibtc', '221'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '068',
    name: 'Standard Chartered Bank',
    aliases: ['standard chartered', 'scb', 'standard chartered bank', '068'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '232',
    name: 'Sterling Bank',
    aliases: ['sterling', 'sterling bank', '232'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '100',
    name: 'Suntrust Bank',
    aliases: ['suntrust', 'suntrust bank', '100'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '302',
    name: 'TAJ Bank',
    aliases: ['taj', 'taj bank', 'tajbank', '302'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '102',
    name: 'Titan Trust Bank',
    aliases: ['titan', 'titan trust', 'titan trust bank', '102'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '032',
    name: 'Union Bank of Nigeria',
    aliases: ['union', 'union bank', 'union bank of nigeria', 'ubn', '032'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '033',
    name: 'United Bank for Africa (UBA)',
    aliases: [
      'uba',
      'united bank for africa',
      'united bank',
      'united metro',
      '033',
    ],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '215',
    name: 'Unity Bank',
    aliases: ['unity', 'unity bank', '215'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '035',
    name: 'Wema Bank',
    aliases: ['wema', 'wema bank', 'alat', 'alat by wema', '035'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '057',
    name: 'Zenith Bank',
    aliases: ['zenith', 'zenith bank', 'zenithbank', 'civic savings', '057'],
    accountNumberLength: 10,
    checkDigitType: 'cbn_nuban',
  },
  {
    code: '50211',
    name: 'Kuda Bank',
    aliases: ['kuda', 'kuda bank', 'kuda mfb', '50211'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
  {
    code: '999992',
    name: 'OPay Digital Services',
    aliases: ['opay', 'o-pay', 'paycom', 'opay digital', '999992'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
  {
    code: '999991',
    name: 'PalmPay',
    aliases: ['palmpay', 'palm pay', '999991'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
  {
    code: '50515',
    name: 'Moniepoint MFB',
    aliases: ['moniepoint', 'monie point', 'teamapt', 'moniepoint mfb', '50515'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
  {
    code: '565',
    name: 'Carbon',
    aliases: ['carbon', 'paylater', '565'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
  {
    code: '50115',
    name: 'FairMoney MFB',
    aliases: ['fairmoney', 'fair money', '50115'],
    accountNumberLength: 10,
    checkDigitType: 'length_only',
  },
];

const NUBAN_WEIGHTS = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3] as const;

export function computeCbnNubanCheckDigit(
  bankCode3: string,
  serial9: string,
): number | null {
  const code = bankCode3.trim();
  const serial = serial9.trim();
  if (!/^\d{3}$/.test(code) || !/^\d{9}$/.test(serial)) {
    return null;
  }
  const combined = `${code}${serial}`;
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(combined[i]) * NUBAN_WEIGHTS[i];
  }
  const mod = sum % 10;
  return mod === 0 ? 0 : 10 - mod;
}

export function isValidNubanForBank(
  accountNumber: string,
  bankCode: string,
): boolean {
  const cleanAcct = accountNumber.trim();
  const cleanCode = bankCode.trim();
  if (!/^\d{10}$/.test(cleanAcct)) return false;
  if (!/^\d{3}$/.test(cleanCode)) return true; // OFI / MFB 5-6 digit codes use length-only
  const expectedCheck = computeCbnNubanCheckDigit(
    cleanCode,
    cleanAcct.slice(0, 9),
  );
  if (expectedCheck === null) return false;
  return expectedCheck === Number(cleanAcct[9]);
}

export function findMatchingBanksForNuban(
  accountNumber: string,
): NigerianBankEntry[] {
  const cleanAcct = accountNumber.trim();
  if (!/^\d{10}$/.test(cleanAcct)) return [];
  return NIGERIAN_BANKS.filter(
    (b) =>
      b.checkDigitType === 'cbn_nuban' &&
      isValidNubanForBank(cleanAcct, b.code),
  );
}

export function resolveNigerianBankByName(
  rawName: string,
): NigerianBankEntry | null {
  const lower = rawName.trim().toLowerCase();
  if (!lower) return null;
  const exact = NIGERIAN_BANKS.find(
    (b) => b.name.toLowerCase() === lower || b.aliases.includes(lower),
  );
  if (exact) return exact;
  return (
    NIGERIAN_BANKS.find((b) =>
      b.aliases.some(
        (alias) => alias.length >= 3 && !/^\d+$/.test(alias) && lower.includes(alias),
      ),
    ) ?? null
  );
}

export function resolveNigerianBankByCode(
  rawCode: string,
): NigerianBankEntry | null {
  const clean = rawCode.trim();
  if (!clean) return null;
  const padded = /^\d{1,2}$/.test(clean) ? clean.padStart(3, '0') : clean;
  return (
    NIGERIAN_BANKS.find((b) => b.code === clean || b.code === padded) ?? null
  );
}

export interface SheetCellIssue {
  readonly rowIndex: number;
  readonly rowNumber: number;
  readonly column: string;
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'MISSING_ACCOUNT_NUMBER'
    | 'INVALID_ACCOUNT_CHARACTERS'
    | 'INCOMPLETE_ACCOUNT_NUMBER'
    | 'ACCOUNT_BANK_MISMATCH'
    | 'MISSING_ACCOUNT_NAME'
    | 'MISSING_BANK'
    | 'UNRECOGNIZED_BANK'
    | 'BANK_NAME_CODE_MISMATCH'
    | 'DUPLICATE_ACCOUNT_NUMBER'
    | 'INVALID_EMAIL'
    | 'INVALID_PHONE';
  readonly message: string;
  readonly suggestion?: string;
}

export interface SheetMappingSelection {
  accountNumberColumn: string;
  accountNameColumn: string;
  bankNameColumn: string;
  bankCodeColumn: string;
}

export interface InteractiveValidationResult {
  readonly totalRows: number;
  readonly validRowCount: number;
  readonly issueRowCount: number;
  readonly totalIssues: number;
  readonly issues: SheetCellIssue[];
  readonly rowIssuesMap: Record<number, SheetCellIssue[]>;
  readonly cellIssuesMap: Record<string, SheetCellIssue[]>;
  readonly summaryByCode: Record<string, number>;
}

export function autoDetectSheetMapping(
  headers: readonly string[],
): SheetMappingSelection {
  const find = (patterns: RegExp[]): string => {
    for (const p of patterns) {
      const match = headers.find((h) => p.test(h.trim().toLowerCase()));
      if (match) return match;
    }
    return '';
  };

  return {
    accountNumberColumn: find([
      /^account[_\s-]*number$/,
      /^acct[_\s-]*(no|num|number)$/,
      /account.*(num|no)/,
      /^nuban$/,
      /acct/,
    ]),
    accountNameColumn: find([
      /^account[_\s-]*name$/,
      /^(beneficiary|holder|customer|full)[_\s-]*name$/,
      /account.*name/,
      /^name$/,
    ]),
    bankNameColumn: find([
      /^bank[_\s-]*name$/,
      /^(bank|institution|financial[_\s-]*institution)$/,
      /bank.*name/,
      /bank/,
    ]),
    bankCodeColumn: find([
      /^bank[_\s-]*code$/,
      /^(routing|sort|cbn)[_\s-]*code$/,
      /bank.*code/,
    ]),
  };
}

export function validateInteractiveSheetRows(
  rows: readonly Record<string, string>[],
  headers: readonly string[],
  mapping: SheetMappingSelection,
): InteractiveValidationResult {
  const issues: SheetCellIssue[] = [];
  const rowIssuesMap: Record<number, SheetCellIssue[]> = {};
  const cellIssuesMap: Record<string, SheetCellIssue[]> = {};
  const summaryByCode: Record<string, number> = {};

  const pushIssue = (issue: SheetCellIssue) => {
    issues.push(issue);
    if (!rowIssuesMap[issue.rowIndex]) rowIssuesMap[issue.rowIndex] = [];
    rowIssuesMap[issue.rowIndex].push(issue);
    const cellKey = `${issue.rowIndex}::${issue.column}`;
    if (!cellIssuesMap[cellKey]) cellIssuesMap[cellKey] = [];
    cellIssuesMap[cellKey].push(issue);
    summaryByCode[issue.code] = (summaryByCode[issue.code] ?? 0) + 1;
  };

  const emailCol = headers.find((h) => /e[-_\s]?mail/i.test(h)) ?? '';
  const phoneCol = headers.find((h) => /(phone|mobile|tel|gsm)/i.test(h)) ?? '';

  // Track duplicates across account numbers
  const acctOccurrences = new Map<string, number[]>();
  if (mapping.accountNumberColumn) {
    rows.forEach((row, idx) => {
      const clean = String(row[mapping.accountNumberColumn] ?? '')
        .replace(/\s+/g, '')
        .trim();
      if (/^\d{10}$/.test(clean)) {
        const list = acctOccurrences.get(clean) ?? [];
        list.push(idx);
        acctOccurrences.set(clean, list);
      }
    });
  }

  rows.forEach((row, rowIndex) => {
    const rowNumber = rowIndex + 1;
    const rawAcct = mapping.accountNumberColumn
      ? String(row[mapping.accountNumberColumn] ?? '').trim()
      : '';
    const cleanAcct = rawAcct.replace(/\s+/g, '');
    const rawName = mapping.accountNameColumn
      ? String(row[mapping.accountNameColumn] ?? '').trim()
      : '';
    const rawBankName = mapping.bankNameColumn
      ? String(row[mapping.bankNameColumn] ?? '').trim()
      : '';
    const rawBankCode = mapping.bankCodeColumn
      ? String(row[mapping.bankCodeColumn] ?? '').trim()
      : '';

    const bankByName = rawBankName
      ? resolveNigerianBankByName(rawBankName)
      : null;
    const bankByCode = rawBankCode
      ? resolveNigerianBankByCode(rawBankCode)
      : null;
    const resolvedBank = bankByName ?? bankByCode;

    // 1. Account Number Checks
    if (mapping.accountNumberColumn) {
      if (!cleanAcct) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: mapping.accountNumberColumn,
          severity: 'error',
          code: 'MISSING_ACCOUNT_NUMBER',
          message: 'Account number is missing.',
        });
      } else if (!/^\d+$/.test(cleanAcct)) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: mapping.accountNumberColumn,
          severity: 'error',
          code: 'INVALID_ACCOUNT_CHARACTERS',
          message: `Account number "${rawAcct}" must contain digits only.`,
        });
      } else if (cleanAcct.length !== (resolvedBank?.accountNumberLength ?? 10)) {
        const expected = resolvedBank?.accountNumberLength ?? 10;
        pushIssue({
          rowIndex,
          rowNumber,
          column: mapping.accountNumberColumn,
          severity: 'error',
          code: 'INCOMPLETE_ACCOUNT_NUMBER',
          message:
            cleanAcct.length < expected
              ? `Incomplete account number: ${cleanAcct.length} of ${expected} digits.`
              : `Account number too long: ${cleanAcct.length} digits (expected ${expected}).`,
        });
      } else {
        // Duplicate check
        const dupRows = acctOccurrences.get(cleanAcct) ?? [];
        if (dupRows.length > 1) {
          pushIssue({
            rowIndex,
            rowNumber,
            column: mapping.accountNumberColumn,
            severity: 'error',
            code: 'DUPLICATE_ACCOUNT_NUMBER',
            message: `Duplicate account number (also on row ${dupRows
              .filter((r) => r !== rowIndex)
              .map((r) => r + 1)
              .join(', ')}).`,
          });
        }

        // CBN NUBAN check: Does account number match the specified Bank?
        if (
          resolvedBank &&
          resolvedBank.checkDigitType === 'cbn_nuban' &&
          !isValidNubanForBank(cleanAcct, resolvedBank.code)
        ) {
          const suggestions = findMatchingBanksForNuban(cleanAcct)
            .slice(0, 3)
            .map((b) => `${b.name} (${b.code})`);
          pushIssue({
            rowIndex,
            rowNumber,
            column: mapping.accountNumberColumn,
            severity: 'error',
            code: 'ACCOUNT_BANK_MISMATCH',
            message: `Account number does not match ${resolvedBank.name} (${resolvedBank.code}).`,
            suggestion:
              suggestions.length > 0
                ? `Check digit matches: ${suggestions.join(', ')}`
                : 'Verify account number digits or selected bank.',
          });
        }
      }
    }

    // 2. Account Name Checks
    if (mapping.accountNameColumn) {
      if (!rawName || rawName.length < 2) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: mapping.accountNameColumn,
          severity: 'error',
          code: 'MISSING_ACCOUNT_NAME',
          message: 'Account holder name is missing or too short.',
        });
      }
    }

    // 3. Bank Name & Code Checks
    if (mapping.bankNameColumn || mapping.bankCodeColumn) {
      const bankCol = mapping.bankNameColumn || mapping.bankCodeColumn;
      if (!rawBankName && !rawBankCode) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: bankCol,
          severity: 'error',
          code: 'MISSING_BANK',
          message: 'Bank name or bank code is missing.',
        });
      } else if (!resolvedBank) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: bankCol,
          severity: 'error',
          code: 'UNRECOGNIZED_BANK',
          message: `Unrecognized bank "${rawBankName || rawBankCode}".`,
          suggestion: 'Use a standard bank name (e.g. Access Bank, GTBank, First Bank, UBA, Zenith, Fidelity, OPay, Kuda).',
        });
      } else if (bankByName && bankByCode && bankByName.code !== bankByCode.code) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: mapping.bankNameColumn || mapping.bankCodeColumn,
          severity: 'error',
          code: 'BANK_NAME_CODE_MISMATCH',
          message: `Bank name (${bankByName.name} / ${bankByName.code}) does not match Bank Code (${rawBankCode} / ${bankByCode.name}).`,
        });
      }
    }

    // 4. Optional auto-detected Email check
    if (emailCol) {
      const email = String(row[emailCol] ?? '').trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: emailCol,
          severity: 'error',
          code: 'INVALID_EMAIL',
          message: `Invalid email address "${email}".`,
        });
      }
    }

    // 5. Optional auto-detected Phone check
    if (phoneCol) {
      const phone = String(row[phoneCol] ?? '').trim();
      const digits = phone.replace(/[^\d]/g, '');
      if (phone && (digits.length < 10 || digits.length > 15)) {
        pushIssue({
          rowIndex,
          rowNumber,
          column: phoneCol,
          severity: 'error',
          code: 'INVALID_PHONE',
          message: `Invalid phone number "${phone}" (${digits.length} digits).`,
        });
      }
    }
  });

  const issueRowCount = Object.keys(rowIssuesMap).length;
  return {
    totalRows: rows.length,
    validRowCount: Math.max(0, rows.length - issueRowCount),
    issueRowCount,
    totalIssues: issues.length,
    issues,
    rowIssuesMap,
    cellIssuesMap,
    summaryByCode,
  };
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function detectDelimiter(sampleLine: string): string {
  const counts = [
    { d: '\t', c: (sampleLine.match(/\t/g) ?? []).length },
    { d: ',', c: (sampleLine.match(/,/g) ?? []).length },
    { d: ';', c: (sampleLine.match(/;/g) ?? []).length },
    { d: '|', c: (sampleLine.match(/\|/g) ?? []).length },
  ];
  counts.sort((a, b) => b.c - a.c);
  return counts[0].c > 0 ? counts[0].d : ',';
}

export function parseTextFileToEditableSheet(
  rawText: string,
  fileName: string,
): { headers: string[]; rows: Record<string, string>[] } {
  const cleanText = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleanText) {
    return { headers: [], rows: [] };
  }

  const lower = fileName.toLowerCase();

  // JSON parser (supports array of objects, or { data/items/records/rows: [...] })
  if (lower.endsWith('.json') || cleanText.startsWith('[') || cleanText.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleanText) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? (['records', 'items', 'data', 'rows'] as const)
              .map((k) => (parsed as Record<string, unknown>)[k])
              .find((v) => Array.isArray(v)) ?? [parsed]
          : [];
      const objRows = (arr as unknown[]).filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === 'object' && !Array.isArray(item),
      );
      if (objRows.length > 0) {
        const headerSet = new Set<string>();
        for (const obj of objRows) {
          Object.keys(obj).forEach((k) => headerSet.add(k));
        }
        const headers = Array.from(headerSet);
        const rows = objRows.map((obj) => {
          const rec: Record<string, string> = {};
          for (const h of headers) {
            const v = obj[h];
            rec[h] =
              v === null || v === undefined
                ? ''
                : typeof v === 'object'
                  ? JSON.stringify(v)
                  : String(v);
          }
          return rec;
        });
        return { headers, rows };
      }
    } catch {
      // Fall through to delimited parser
    }
  }

  // XML basic table parser
  if (lower.endsWith('.xml') || cleanText.startsWith('<')) {
    try {
      const rowMatches = Array.from(
        cleanText.matchAll(/<(row|record|item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi),
      );
      if (rowMatches.length > 0) {
        const headerSet = new Set<string>();
        const rows: Record<string, string>[] = [];
        for (const match of rowMatches) {
          const body = match[2];
          const rec: Record<string, string> = {};
          const fieldMatches = Array.from(
            body.matchAll(/<([a-zA-Z0-9_:-]+)>([^<]*)<\/\1>/g),
          );
          for (const fm of fieldMatches) {
            headerSet.add(fm[1]);
            rec[fm[1]] = fm[2].trim();
          }
          rows.push(rec);
        }
        const headers = Array.from(headerSet);
        if (headers.length > 0) {
          return {
            headers,
            rows: rows.map((r) => {
              const out: Record<string, string> = {};
              for (const h of headers) out[h] = r[h] ?? '';
              return out;
            }),
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // Delimited text parser (CSV, TSV, semicolon, pipe, plain TXT)
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const delimiter = lower.endsWith('.tsv')
    ? '\t'
    : lower.endsWith('.csv')
      ? ','
      : detectDelimiter(lines[0]);

  const rawHeaders = parseDelimitedLine(lines[0], delimiter);
  const headers = rawHeaders.map((h, i) => h || `Column_${i + 1}`);
  const rows = lines.slice(1).map((line) => {
    const cells = parseDelimitedLine(line, delimiter);
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      rec[h] = cells[i] ?? '';
    });
    return rec;
  });

  return { headers, rows };
}

export function exportSheetRowsToCsv(
  headers: readonly string[],
  rows: readonly Record<string, string>[],
): string {
  const safeCell = (raw: string): string => {
    const val = String(raw ?? '');
    // Neutralize CSV formula injection in spreadsheet tools
    const guarded = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
    if (/[",\r\n]/.test(guarded)) {
      return `"${guarded.replace(/"/g, '""')}"`;
    }
    return guarded;
  };
  const headerLine = headers.map(safeCell).join(',');
  const dataLines = rows.map((r) =>
    headers.map((h) => safeCell(r[h] ?? '')).join(','),
  );
  return [headerLine, ...dataLines].join('\r\n');
}
