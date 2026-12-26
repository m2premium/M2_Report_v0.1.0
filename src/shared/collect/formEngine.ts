import type {
  CollectAttachmentRef,
  CollectCalculationRule,
  CollectConditionRule,
  CollectFieldType,
  CollectFieldValidationError,
  CollectFormNode,
  CollectFormSchema,
  CollectGpsCoordinate,
  CollectQuestionNode,
  CollectRepeatEntryInput,
  CollectRepeatGroupNode,
} from '../types/collect.ts';

function isValueEmpty(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value === 'string') {
    return value.trim().length === 0;
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  return false;
}

function resolveScopedFieldValue(
  fieldPath: string,
  scopeAnswers: Record<string, unknown>,
  rootAnswers: Record<string, unknown>,
): unknown {
  if (Object.prototype.hasOwnProperty.call(scopeAnswers, fieldPath)) {
    return scopeAnswers[fieldPath];
  }
  if (Object.prototype.hasOwnProperty.call(rootAnswers, fieldPath)) {
    return rootAnswers[fieldPath];
  }
  const clean = fieldPath.replace(/^root\./, '');
  if (Object.prototype.hasOwnProperty.call(rootAnswers, clean)) {
    return rootAnswers[clean];
  }
  return undefined;
}

export function evaluateCollectCondition(
  condition: CollectConditionRule | null | undefined,
  scopeAnswers: Record<string, unknown>,
  rootAnswers: Record<string, unknown>,
): boolean {
  if (!condition) {
    return true;
  }

  if (condition.rules && condition.rules.length > 0) {
    const mode = condition.combinator ?? 'and';
    if (mode === 'or') {
      return condition.rules.some((r) =>
        evaluateCollectCondition(r, scopeAnswers, rootAnswers),
      );
    }
    return condition.rules.every((r) =>
      evaluateCollectCondition(r, scopeAnswers, rootAnswers),
    );
  }

  const actual = resolveScopedFieldValue(
    condition.fieldPath,
    scopeAnswers,
    rootAnswers,
  );
  const expected = condition.value;

  switch (condition.operator) {
    case 'is_empty':
      return isValueEmpty(actual);
    case 'not_empty':
      return !isValueEmpty(actual);
    case 'eq':
      if (Array.isArray(actual)) {
        return actual.includes(expected);
      }
      return String(actual ?? '') === String(expected ?? '');
    case 'neq':
      if (Array.isArray(actual)) {
        return !actual.includes(expected);
      }
      return String(actual ?? '') !== String(expected ?? '');
    case 'in': {
      const list = Array.isArray(expected) ? expected.map(String) : [String(expected ?? '')];
      if (Array.isArray(actual)) {
        return actual.some((v) => list.includes(String(v)));
      }
      return list.includes(String(actual ?? ''));
    }
    case 'contains': {
      if (Array.isArray(actual)) {
        return actual.map(String).includes(String(expected ?? ''));
      }
      return String(actual ?? '')
        .toLowerCase()
        .includes(String(expected ?? '').toLowerCase());
    }
    case 'gt': {
      const numA = Number(actual);
      const numB = Number(expected);
      return Number.isFinite(numA) && Number.isFinite(numB) && numA > numB;
    }
    case 'lt': {
      const numA = Number(actual);
      const numB = Number(expected);
      return Number.isFinite(numA) && Number.isFinite(numB) && numA < numB;
    }
    default:
      return true;
  }
}

export function inspectSchemaMetrics(schema: CollectFormSchema): {
  fieldCount: number;
  hasRepeatGroups: boolean;
  repeatGroupPaths: string[];
} {
  let fieldCount = 0;
  let hasRepeatGroups = false;
  const repeatGroupPaths: string[] = [];

  function walk(nodes: readonly CollectFormNode[], groupPrefix: string): void {
    for (const node of nodes) {
      if (node.kind === 'question') {
        fieldCount += 1;
      } else if (node.kind === 'section') {
        walk(node.children, groupPrefix);
      } else if (node.kind === 'repeat_group') {
        hasRepeatGroups = true;
        const path = groupPrefix ? `${groupPrefix}.${node.name}` : node.name;
        repeatGroupPaths.push(path);
        walk(node.children, path);
      }
    }
  }

  walk(schema.nodes, '');
  return { fieldCount, hasRepeatGroups, repeatGroupPaths };
}

export function flattenSchemaQuestions(
  schema: CollectFormSchema,
): Array<{
  node: CollectQuestionNode;
  groupPath: string | null;
}> {
  const result: Array<{ node: CollectQuestionNode; groupPath: string | null }> = [];

  function walk(nodes: readonly CollectFormNode[], groupPath: string | null): void {
    for (const node of nodes) {
      if (node.kind === 'question') {
        result.push({ node, groupPath });
      } else if (node.kind === 'section') {
        walk(node.children, groupPath);
      } else if (node.kind === 'repeat_group') {
        const nextPath = groupPath ? `${groupPath}.${node.name}` : node.name;
        walk(node.children, nextPath);
      }
    }
  }

  walk(schema.nodes, null);
  return result;
}

function normalizePositiveQuestionNumber(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 1 || num > 9999) return null;
  return num;
}

function getNodeSortKey(node: CollectFormNode): number {
  if (node.kind === 'question') {
    const qn = normalizePositiveQuestionNumber(node.questionNumber);
    return qn !== null ? qn : Number.POSITIVE_INFINITY;
  }
  let minKey = Number.POSITIVE_INFINITY;
  for (const child of node.children) {
    const k = getNodeSortKey(child);
    if (k < minKey) minKey = k;
  }
  return minKey;
}

export function sortNodesByQuestionNumber(
  nodes: readonly CollectFormNode[],
): CollectFormNode[] {
  const sortedChildren = nodes.map((node, originalIndex) => {
    const updated: CollectFormNode =
      node.kind === 'question'
        ? {
            ...node,
            questionNumber: normalizePositiveQuestionNumber(node.questionNumber),
          }
        : {
            ...node,
            children: sortNodesByQuestionNumber(node.children),
          };
    return {
      node: updated,
      sortKey: getNodeSortKey(updated),
      originalIndex,
    };
  });

  sortedChildren.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    return a.originalIndex - b.originalIndex;
  });

  return sortedChildren.map((item) => item.node);
}

export function sortSchemaByQuestionNumbers(
  schema: CollectFormSchema,
): CollectFormSchema {
  return {
    ...schema,
    nodes: sortNodesByQuestionNumber(schema.nodes),
  };
}

export function findDuplicateQuestionNumbers(
  nodes: readonly CollectFormNode[],
): number[] {
  const duplicates = new Set<number>();

  function scanScope(list: readonly CollectFormNode[]): void {
    const seen = new Set<number>();
    for (const node of list) {
      if (node.kind === 'question') {
        const qn = normalizePositiveQuestionNumber(node.questionNumber);
        if (qn !== null) {
          if (seen.has(qn)) {
            duplicates.add(qn);
          } else {
            seen.add(qn);
          }
        }
      } else {
        scanScope(node.children);
      }
    }
  }

  scanScope(nodes);
  return Array.from(duplicates).sort((a, b) => a - b);
}

function validateSingleQuestion(input: {
  question: CollectQuestionNode;
  rawValue: unknown;
  pathPrefix: string;
  repeatEntryKey: string | null;
  attachments: readonly CollectAttachmentRef[];
  gps?: CollectGpsCoordinate;
}): CollectFieldValidationError | null {
  const { question, rawValue, pathPrefix, repeatEntryKey, attachments, gps } = input;
  const fullPath = pathPrefix ? `${pathPrefix}.${question.name}` : question.name;
  const rules = question.validation ?? {};

  const pushError = (message: string): CollectFieldValidationError => ({
    path: fullPath,
    fieldName: question.name,
    label: question.label,
    repeatEntryKey,
    message,
  });

  if (question.type === 'image' || question.type === 'file') {
    const linkedAttachments = attachments.filter(
      (a) =>
        a.fieldPath === fullPath &&
        (a.repeatEntryKey ?? null) === (repeatEntryKey ?? null),
    );
    const hasValue = linkedAttachments.length > 0 || !isValueEmpty(rawValue);
    if (rules.required && !hasValue) {
      return pushError(`${question.label} requires an attachment.`);
    }
    for (const att of linkedAttachments) {
      if (
        rules.maxFileSizeBytes &&
        att.sizeBytes > rules.maxFileSizeBytes
      ) {
        return pushError(
          `${question.label} exceeds max file size (${Math.round(rules.maxFileSizeBytes / 1024)} KB).`,
        );
      }
      if (rules.allowedExtensions && rules.allowedExtensions.length > 0) {
        const ext = att.fileName.split('.').pop()?.toLowerCase() ?? '';
        const allowed = rules.allowedExtensions.map((e) => e.toLowerCase());
        if (!allowed.includes(ext)) {
          return pushError(
            `${question.label} file type ".${ext}" is not permitted.`,
          );
        }
      }
    }
    return null;
  }

  if (question.type === 'server_timestamp') {
    // Authoritative UTC timestamp is always stamped server-side on receipt.
    return null;
  }

  if (question.type === 'gps') {
    const coord = (rawValue && typeof rawValue === 'object'
      ? rawValue
      : gps) as Partial<CollectGpsCoordinate> | undefined;
    const hasCoords =
      coord &&
      typeof coord.latitude === 'number' &&
      Number.isFinite(coord.latitude) &&
      typeof coord.longitude === 'number' &&
      Number.isFinite(coord.longitude);
    if (rules.required && !hasCoords) {
      return pushError(
        `${question.label} requires valid GPS coordinates (allow location permission and retry).`,
      );
    }
    if (hasCoords) {
      if (
        coord.latitude! < -90 ||
        coord.latitude! > 90 ||
        coord.longitude! < -180 ||
        coord.longitude! > 180
      ) {
        return pushError(`${question.label} coordinates are out of valid range.`);
      }
    }
    return null;
  }

  if (question.type === 'latitude') {
    const effectiveVal = isValueEmpty(rawValue) ? gps?.latitude : rawValue;
    if (rules.required && isValueEmpty(effectiveVal)) {
      return pushError(`${question.label} is required.`);
    }
    if (!isValueEmpty(effectiveVal)) {
      const lat = Number(effectiveVal);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return pushError(`${question.label} must be between -90 and 90.`);
      }
    }
    return null;
  }

  if (question.type === 'longitude') {
    const effectiveVal = isValueEmpty(rawValue) ? gps?.longitude : rawValue;
    if (rules.required && isValueEmpty(effectiveVal)) {
      return pushError(`${question.label} is required.`);
    }
    if (!isValueEmpty(effectiveVal)) {
      const lng = Number(effectiveVal);
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return pushError(`${question.label} must be between -180 and 180.`);
      }
    }
    return null;
  }

  if (question.type === 'location_accuracy') {
    const effectiveVal = isValueEmpty(rawValue) ? gps?.accuracyMeters : rawValue;
    if (rules.required && isValueEmpty(effectiveVal)) {
      return pushError(`${question.label} is required.`);
    }
    if (!isValueEmpty(effectiveVal)) {
      const acc = Number(effectiveVal);
      if (!Number.isFinite(acc) || acc < 0) {
        return pushError(`${question.label} must be a non-negative number in meters.`);
      }
    }
    return null;
  }

  if (rules.required && isValueEmpty(rawValue)) {
    return pushError(`${question.label} is required.`);
  }

  if (isValueEmpty(rawValue)) {
    return null;
  }

  if (question.type === 'calculation') {
    if (isValueEmpty(rawValue)) {
      return null;
    }
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return pushError(`${question.label} calculated result must be a finite number.`);
    }
    return null;
  }

  if (question.type === 'number' || question.type === 'decimal') {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return pushError(`${question.label} must be a valid number.`);
    }
    if (question.type === 'number' && !Number.isInteger(num)) {
      return pushError(`${question.label} must be a whole number.`);
    }
    if (rules.min !== undefined && num < rules.min) {
      return pushError(`${question.label} must be at least ${rules.min}.`);
    }
    if (rules.max !== undefined && num > rules.max) {
      return pushError(`${question.label} must be at most ${rules.max}.`);
    }
    return null;
  }

  if (
    question.type === 'date' ||
    question.type === 'datetime' ||
    question.type === 'submission_date'
  ) {
    const parsed = new Date(String(rawValue));
    if (Number.isNaN(parsed.getTime())) {
      return pushError(`${question.label} must be a valid date.`);
    }
    return null;
  }

  if (question.type === 'submission_time') {
    const timeText = String(rawValue).trim();
    if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(timeText) && Number.isNaN(new Date(timeText).getTime())) {
      return pushError(`${question.label} must be a valid time (HH:MM).`);
    }
    return null;
  }

  if (question.type === 'select_one' || question.type === 'select_list') {
    const valStr = String(rawValue);
    if (
      question.options &&
      question.options.length > 0 &&
      !question.options.some((opt) => opt.value === valStr)
    ) {
      return pushError(`${question.label} contains an invalid selection.`);
    }
    return null;
  }

  if (question.type === 'select_multiple') {
    const values = Array.isArray(rawValue)
      ? rawValue.map(String)
      : typeof rawValue === 'string'
        ? rawValue
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : [];
    if (rules.required && values.length === 0) {
      return pushError(`${question.label} requires at least one selection.`);
    }
    if (question.options && question.options.length > 0) {
      const allowed = new Set(question.options.map((o) => o.value));
      if (values.some((v) => !allowed.has(v))) {
        return pushError(`${question.label} contains an unsupported choice.`);
      }
    }
    return null;
  }

  const textVal = String(rawValue);
  if (rules.minLength !== undefined && textVal.length < rules.minLength) {
    return pushError(
      `${question.label} must be at least ${rules.minLength} characters.`,
    );
  }
  if (rules.maxLength !== undefined && textVal.length > rules.maxLength) {
    return pushError(
      `${question.label} must not exceed ${rules.maxLength} characters.`,
    );
  }
  if (rules.pattern) {
    try {
      const regex = new RegExp(rules.pattern);
      if (!regex.test(textVal)) {
        return pushError(
          rules.patternMessage?.trim() ||
            `${question.label} does not match the required format.`,
        );
      }
    } catch {
      // Ignore invalid regex in legacy schemas
    }
  }

  return null;
}

export function validateCollectSubmissionPayload(input: {
  schema: CollectFormSchema;
  rootAnswers: Record<string, unknown>;
  repeatEntries: readonly CollectRepeatEntryInput[];
  attachments?: readonly CollectAttachmentRef[];
  gps?: CollectGpsCoordinate;
}): {
  valid: boolean;
  errors: CollectFieldValidationError[];
} {
  const errors: CollectFieldValidationError[] = [];
  const attachments = input.attachments ?? [];

  function walkNodes(
    nodes: readonly CollectFormNode[],
    scopeAnswers: Record<string, unknown>,
    parentEntryKey: string | null,
    schemaGroupPrefix: string,
    instancePathPrefix: string,
  ): void {
    for (const node of nodes) {
      if (!evaluateCollectCondition(node.condition, scopeAnswers, input.rootAnswers)) {
        continue;
      }

      if (node.kind === 'question') {
        const err = validateSingleQuestion({
          question: node,
          rawValue: scopeAnswers[node.name],
          pathPrefix: instancePathPrefix,
          repeatEntryKey: parentEntryKey,
          attachments,
          gps: input.gps,
        });
        if (err) {
          errors.push(err);
        }
      } else if (node.kind === 'section') {
        walkNodes(
          node.children,
          scopeAnswers,
          parentEntryKey,
          schemaGroupPrefix,
          instancePathPrefix,
        );
      } else if (node.kind === 'repeat_group') {
        const nextGroupPath = schemaGroupPrefix
          ? `${schemaGroupPrefix}.${node.name}`
          : node.name;
        const matchingEntries = input.repeatEntries
          .filter(
            (e) =>
              e.groupPath === nextGroupPath &&
              (e.parentEntryKey ?? null) === (parentEntryKey ?? null),
          )
          .sort((a, b) => a.repeatIndex - b.repeatIndex);

        if (
          node.minRepeat !== undefined &&
          matchingEntries.length < node.minRepeat
        ) {
          errors.push({
            path: instancePathPrefix
              ? `${instancePathPrefix}.${node.name}`
              : node.name,
            fieldName: node.name,
            label: node.label,
            repeatEntryKey: parentEntryKey,
            message: `${node.label} requires at least ${node.minRepeat} entry(s).`,
          });
        }
        if (
          node.maxRepeat !== undefined &&
          matchingEntries.length > node.maxRepeat
        ) {
          errors.push({
            path: instancePathPrefix
              ? `${instancePathPrefix}.${node.name}`
              : node.name,
            fieldName: node.name,
            label: node.label,
            repeatEntryKey: parentEntryKey,
            message: `${node.label} allows at most ${node.maxRepeat} entry(s).`,
          });
        }

        matchingEntries.forEach((entry, idx) => {
          const nextInstancePrefix = instancePathPrefix
            ? `${instancePathPrefix}.${node.name}[${idx}]`
            : `${node.name}[${idx}]`;
          walkNodes(
            node.children,
            entry.answers,
            entry.entryKey,
            nextGroupPath,
            nextInstancePrefix,
          );
        });
      }
    }
  }

  walkNodes(input.schema.nodes, input.rootAnswers, null, '', '');

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function migrateDraftAnswersToVersion(input: {
  rootAnswers: Record<string, unknown>;
  repeatEntries: readonly CollectRepeatEntryInput[];
  targetSchema: CollectFormSchema;
}): {
  rootAnswers: Record<string, unknown>;
  repeatEntries: CollectRepeatEntryInput[];
  preservedFieldCount: number;
  droppedKeys: string[];
} {
  const flatQuestions = flattenSchemaQuestions(input.targetSchema);
  const rootAllowed = new Set(
    flatQuestions.filter((q) => q.groupPath === null).map((q) => q.node.name),
  );
  const groupQuestionsMap = new Map<string, Set<string>>();
  for (const q of flatQuestions) {
    if (q.groupPath) {
      const existing = groupQuestionsMap.get(q.groupPath) ?? new Set<string>();
      existing.add(q.node.name);
      groupQuestionsMap.set(q.groupPath, existing);
    }
  }

  const droppedKeys: string[] = [];
  let preservedFieldCount = 0;

  const nextRoot: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input.rootAnswers)) {
    if (rootAllowed.has(k)) {
      nextRoot[k] = v;
      preservedFieldCount += 1;
    } else {
      droppedKeys.push(k);
    }
  }

  const nextRepeats: CollectRepeatEntryInput[] = [];
  for (const entry of input.repeatEntries) {
    const allowed = groupQuestionsMap.get(entry.groupPath);
    if (!allowed) {
      droppedKeys.push(`${entry.groupPath}[]`);
      continue;
    }
    const nextAns: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry.answers)) {
      if (allowed.has(k)) {
        nextAns[k] = v;
        preservedFieldCount += 1;
      } else {
        droppedKeys.push(`${entry.groupPath}.${k}`);
      }
    }
    nextRepeats.push({
      ...entry,
      answers: nextAns,
    });
  }

  return {
    rootAnswers: nextRoot,
    repeatEntries: nextRepeats,
    preservedFieldCount,
    droppedKeys,
  };
}

export function buildDefaultCollectFormSchema(title: string): CollectFormSchema {
  return {
    schemaFormatVersion: 1,
    title,
    nodes: [],
  };
}

export function findRepeatGroupNodeByPath(
  schema: CollectFormSchema,
  targetGroupPath: string,
): CollectRepeatGroupNode | null {
  function walk(
    nodes: readonly CollectFormNode[],
    prefix: string,
  ): CollectRepeatGroupNode | null {
    for (const node of nodes) {
      if (node.kind === 'section') {
        const hit = walk(node.children, prefix);
        if (hit) return hit;
      } else if (node.kind === 'repeat_group') {
        const path = prefix ? `${prefix}.${node.name}` : node.name;
        if (path === targetGroupPath) {
          return node;
        }
        const nested = walk(node.children, path);
        if (nested) return nested;
      }
    }
    return null;
  }
  return walk(schema.nodes, '');
}

function parseFiniteNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function evaluateCollectCalculation(
  rule: CollectCalculationRule | null | undefined,
  scopeAnswers: Record<string, unknown>,
  rootAnswers: Record<string, unknown>,
): number | null {
  if (!rule || !Array.isArray(rule.sourceFieldNames) || rule.sourceFieldNames.length === 0) {
    return null;
  }

  const values: number[] = [];
  for (const fieldName of rule.sourceFieldNames) {
    const raw = resolveScopedFieldValue(fieldName, scopeAnswers, rootAnswers);
    const num = parseFiniteNumber(raw);
    if (num !== null) {
      values.push(num);
    }
  }

  if (values.length === 0) {
    return null;
  }

  if (rule.operation === 'subtract') {
    const firstRaw = resolveScopedFieldValue(
      rule.sourceFieldNames[0],
      scopeAnswers,
      rootAnswers,
    );
    if (parseFiniteNumber(firstRaw) === null) {
      return null;
    }
  }

  let computed = 0;
  switch (rule.operation) {
    case 'sum':
      computed = values.reduce((acc, v) => acc + v, 0);
      break;
    case 'subtract':
      computed = values.reduce((acc, v, idx) => (idx === 0 ? v : acc - v), 0);
      break;
    case 'multiply':
      computed = values.reduce((acc, v) => acc * v, 1);
      break;
    case 'average':
      computed = values.reduce((acc, v) => acc + v, 0) / values.length;
      break;
    default:
      computed = values.reduce((acc, v) => acc + v, 0);
  }

  if (!Number.isFinite(computed)) {
    return null;
  }
  const decimals =
    typeof rule.decimalPlaces === 'number' && rule.decimalPlaces >= 0
      ? Math.min(6, Math.floor(rule.decimalPlaces))
      : 2;
  const factor = Math.pow(10, decimals);
  return Math.round((computed + Number.EPSILON) * factor) / factor;
}

export function recomputeCollectSchemaAnswers(input: {
  schema: CollectFormSchema;
  rootAnswers: Record<string, unknown>;
  repeatEntries: readonly CollectRepeatEntryInput[];
}): {
  rootAnswers: Record<string, unknown>;
  repeatEntries: CollectRepeatEntryInput[];
} {
  const nextRoot: Record<string, unknown> = { ...input.rootAnswers };
  const nextRepeats: CollectRepeatEntryInput[] = input.repeatEntries.map((entry) => ({
    ...entry,
    answers: { ...entry.answers },
  }));

  const flat = flattenSchemaQuestions(input.schema);
  const rootCalcNodes = flat
    .filter((f) => f.groupPath === null && f.node.type === 'calculation' && f.node.calculation)
    .map((f) => f.node);

  // Up to 5 passes supports chained calculation columns safely
  for (let pass = 0; pass < 5; pass += 1) {
    let changed = false;
    for (const q of rootCalcNodes) {
      const val = evaluateCollectCalculation(q.calculation, nextRoot, nextRoot);
      const nextVal = val === null ? '' : val;
      if (nextRoot[q.name] !== nextVal) {
        nextRoot[q.name] = nextVal;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const repeatCalcByGroup = new Map<string, CollectQuestionNode[]>();
  for (const f of flat) {
    if (f.groupPath && f.node.type === 'calculation' && f.node.calculation) {
      const list = repeatCalcByGroup.get(f.groupPath) ?? [];
      list.push(f.node);
      repeatCalcByGroup.set(f.groupPath, list);
    }
  }

  for (const entry of nextRepeats) {
    const calcNodes = repeatCalcByGroup.get(entry.groupPath) ?? [];
    if (calcNodes.length === 0) continue;
    for (let pass = 0; pass < 5; pass += 1) {
      let changed = false;
      for (const q of calcNodes) {
        const val = evaluateCollectCalculation(q.calculation, entry.answers, nextRoot);
        const nextVal = val === null ? '' : val;
        if (entry.answers[q.name] !== nextVal) {
          entry.answers[q.name] = nextVal;
          changed = true;
        }
      }
      if (!changed) break;
    }
  }

  return {
    rootAnswers: nextRoot,
    repeatEntries: nextRepeats,
  };
}

export interface CollectFlatFormColumn {
  readonly name: string;
  readonly label: string;
  readonly sectionLabel: string | null;
  readonly type: CollectFieldType;
  readonly groupPath: string | null;
  readonly calculation?: CollectCalculationRule | null;
}

export function extractFlatFormColumns(
  schema: CollectFormSchema,
): CollectFlatFormColumn[] {
  const columns: CollectFlatFormColumn[] = [];

  function walk(
    nodes: readonly CollectFormNode[],
    sectionLabel: string | null,
    groupPath: string | null,
  ): void {
    for (const node of nodes) {
      if (node.kind === 'question') {
        columns.push({
          name: node.name,
          label: node.label,
          sectionLabel,
          type: node.type,
          groupPath,
          calculation: node.calculation ?? null,
        });
      } else if (node.kind === 'section') {
        walk(node.children, node.label, groupPath);
      } else if (node.kind === 'repeat_group') {
        const nextPath = groupPath ? `${groupPath}.${node.name}` : node.name;
        walk(node.children, sectionLabel, nextPath);
      }
    }
  }

  walk(schema.nodes, null, null);
  return columns;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) {
    return '';
  }
  const text = Array.isArray(val)
    ? val.join('; ')
    : typeof val === 'object'
      ? JSON.stringify(val)
      : String(val);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function formatCsvReportForCollectRecord(input: {
  formTitle: string;
  formCode: string;
  recordCode: string;
  title: string;
  collectorLabel: string;
  submittedAt: string;
  columns: readonly CollectFlatFormColumn[];
  rootAnswers: Record<string, unknown>;
}): string {
  const rootCols = input.columns.filter((c) => c.groupPath === null);
  const headers = [
    'Record Code',
    'Form Code',
    'Form Title',
    'Submission Title',
    'Collector',
    'Submitted At',
    ...rootCols.map((c) => (c.sectionLabel ? `${c.sectionLabel} - ${c.label}` : c.label)),
  ];
  const values = [
    input.recordCode,
    input.formCode,
    input.formTitle,
    input.title,
    input.collectorLabel,
    input.submittedAt,
    ...rootCols.map((c) => input.rootAnswers[c.name] ?? ''),
  ];
  return (
    headers.map(escapeCsvCell).join(',') +
    '\n' +
    values.map(escapeCsvCell).join(',') +
    '\n'
  );
}

