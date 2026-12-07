import ExcelJS from 'exceljs';
import { XMLParser } from 'fast-xml-parser';
import type {
  CollectChoiceOption,
  CollectConditionRule,
  CollectFieldType,
  CollectFormNode,
  CollectFormSchema,
  CollectQuestionNode,
  CollectRepeatGroupNode,
  CollectValidationRule,
} from '../../shared/types/collect.ts';
import { ValidationError } from '../errors/AppError.ts';
import {
  decryptCollectCredentials,
  extractGoogleFormId,
  validateExternalFormSourceUrl,
} from './collectSecurity.ts';

function slugifyFieldName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) {
    return [];
  }
  return Array.isArray(val) ? val : [val];
}

function extractTextLabel(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim();
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj['#text'] === 'string' && obj['#text'].trim()) {
      return obj['#text'].trim();
    }
    if (typeof obj.en === 'string' && obj.en.trim()) {
      return obj.en.trim();
    }
    const firstStr = Object.values(obj).find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    if (firstStr) {
      return firstStr.trim();
    }
  }
  return fallback;
}

function parseSimpleRelevanceExpression(
  expr: string | undefined,
): CollectConditionRule | null {
  if (!expr || !expr.trim()) {
    return null;
  }
  const clean = expr.trim();
  const eqMatch = clean.match(
    /(?:selected\s*\(\s*\$\{([^}]+)\}\s*,\s*['"]([^'"]+)['"]\s*\)|\$\{([^}]+)\}\s*=\s*['"]([^'"]+)['"])/,
  );
  if (eqMatch) {
    const field = (eqMatch[1] ?? eqMatch[3] ?? '').trim();
    const val = (eqMatch[2] ?? eqMatch[4] ?? '').trim();
    if (field) {
      return {
        fieldPath: field,
        operator: eqMatch[1] ? 'contains' : 'eq',
        value: val,
      };
    }
  }
  const neqMatch = clean.match(/\$\{([^}]+)\}\s*!=\s*['"]([^'"]+)['"]/);
  if (neqMatch) {
    return {
      fieldPath: neqMatch[1].trim(),
      operator: 'neq',
      value: neqMatch[2].trim(),
    };
  }
  const gtMatch = clean.match(/\$\{([^}]+)\}\s*>\s*(-?\d+(?:\.\d+)?)/);
  if (gtMatch) {
    return {
      fieldPath: gtMatch[1].trim(),
      operator: 'gt',
      value: Number(gtMatch[2]),
    };
  }
  const ltMatch = clean.match(/\$\{([^}]+)\}\s*<\s*(-?\d+(?:\.\d+)?)/);
  if (ltMatch) {
    return {
      fieldPath: ltMatch[1].trim(),
      operator: 'lt',
      value: Number(ltMatch[2]),
    };
  }
  return null;
}

function mapOdkOrXlsType(
  rawType: string,
  appearance?: string,
): CollectFieldType {
  const clean = rawType.trim().toLowerCase();
  if (clean.startsWith('select_one') || clean === 'select1') {
    return appearance?.includes('minimal') ? 'select_list' : 'select_one';
  }
  if (clean.startsWith('select_multiple') || clean === 'select') {
    return 'select_multiple';
  }
  if (clean === 'int' || clean === 'integer') return 'number';
  if (clean === 'decimal' || clean === 'float') return 'decimal';
  if (clean === 'date') return 'date';
  if (clean === 'datetime' || clean === 'dateTime') return 'datetime';
  if (clean === 'image' || clean === 'binary') return 'image';
  if (clean === 'file') return 'file';
  if (clean === 'geopoint' || clean === 'gps') return 'gps';
  if (appearance?.includes('multiline') || clean === 'textarea') return 'textarea';
  return 'text';
}

export function parseOdkXformXml(
  xmlContent: string,
  fallbackTitle = 'Imported ODK Form',
): CollectFormSchema {
  if (!xmlContent || xmlContent.trim().length < 20) {
    throw new ValidationError('ODK XForm XML content is empty or invalid.');
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    trimValues: true,
  });

  let parsed: Record<string, unknown>;
  try {
    parsed = parser.parse(xmlContent) as Record<string, unknown>;
  } catch (err) {
    throw new ValidationError(
      `Unable to parse ODK XML: ${err instanceof Error ? err.message : 'invalid XML'}`,
    );
  }

  const html = (parsed.html ?? parsed) as Record<string, unknown>;
  const head = (html.head ?? {}) as Record<string, unknown>;
  const body = (html.body ?? {}) as Record<string, unknown>;
  const model = (head.model ?? {}) as Record<string, unknown>;
  const title = extractTextLabel(head.title, fallbackTitle);

  const bindMap = new Map<
    string,
    {
      type: string;
      required: boolean;
      constraint?: string;
      constraintMsg?: string;
      relevant?: string;
    }
  >();

  for (const bind of asArray(model.bind as Record<string, unknown>[])) {
    const nodeset = String(bind['@_nodeset'] ?? '');
    if (!nodeset) continue;
    const leafName = nodeset.split('/').filter(Boolean).pop() ?? nodeset;
    bindMap.set(leafName, {
      type: String(bind['@_type'] ?? 'string'),
      required:
        String(bind['@_required'] ?? '').toLowerCase() === 'true()' ||
        String(bind['@_required'] ?? '').toLowerCase() === 'true',
      constraint:
        typeof bind['@_constraint'] === 'string'
          ? bind['@_constraint']
          : undefined,
      constraintMsg:
        typeof bind['@_constraintMsg'] === 'string'
          ? bind['@_constraintMsg']
          : undefined,
      relevant:
        typeof bind['@_relevant'] === 'string'
          ? bind['@_relevant']
          : undefined,
    });
  }

  const nodes: CollectFormNode[] = [];

  function extractChoices(control: Record<string, unknown>): CollectChoiceOption[] {
    return asArray(control.item as Record<string, unknown>[]).map((item, idx) => ({
      value: String(item.value ?? `opt_${idx + 1}`),
      label: extractTextLabel(item.label, String(item.value ?? `Option ${idx + 1}`)),
    }));
  }

  function convertBodyContainer(
    container: Record<string, unknown>,
    targetList: CollectFormNode[],
  ): void {
    const pushQuestion = (
      control: Record<string, unknown>,
      controlKind: 'input' | 'select1' | 'select' | 'upload',
    ) => {
      const ref = String(control['@_ref'] ?? '');
      const name = slugifyFieldName(
        ref.split('/').filter(Boolean).pop() ?? ref,
        `field_${targetList.length + 1}`,
      );
      const bind = bindMap.get(name);
      const appearance =
        typeof control['@_appearance'] === 'string'
          ? control['@_appearance']
          : undefined;
      const mediatype =
        typeof control['@_mediatype'] === 'string'
          ? control['@_mediatype']
          : undefined;

      let fieldType: CollectFieldType;
      if (controlKind === 'select1') {
        fieldType = appearance?.includes('minimal') ? 'select_list' : 'select_one';
      } else if (controlKind === 'select') {
        fieldType = 'select_multiple';
      } else if (controlKind === 'upload') {
        fieldType = mediatype?.startsWith('image') ? 'image' : 'file';
      } else {
        fieldType = mapOdkOrXlsType(bind?.type ?? 'string', appearance);
      }

      const validation: CollectValidationRule = {
        required: bind?.required ?? false,
      };
      const options =
        fieldType === 'select_one' ||
        fieldType === 'select_list' ||
        fieldType === 'select_multiple'
          ? extractChoices(control)
          : undefined;

      targetList.push({
        kind: 'question',
        id: `q_${name}_${targetList.length + 1}`,
        name,
        label: extractTextLabel(control.label, name),
        hint: control.hint ? extractTextLabel(control.hint, '') : undefined,
        type: fieldType,
        options,
        validation,
        condition: parseSimpleRelevanceExpression(bind?.relevant),
      });
    };

    for (const inputCtrl of asArray(container.input as Record<string, unknown>[])) {
      pushQuestion(inputCtrl, 'input');
    }
    for (const s1Ctrl of asArray(container.select1 as Record<string, unknown>[])) {
      pushQuestion(s1Ctrl, 'select1');
    }
    for (const sCtrl of asArray(container.select as Record<string, unknown>[])) {
      pushQuestion(sCtrl, 'select');
    }
    for (const upCtrl of asArray(container.upload as Record<string, unknown>[])) {
      pushQuestion(upCtrl, 'upload');
    }

    for (const rep of asArray(container.repeat as Record<string, unknown>[])) {
      const ref = String(rep['@_nodeset'] ?? rep['@_ref'] ?? '');
      const name = slugifyFieldName(
        ref.split('/').filter(Boolean).pop() ?? ref,
        `repeat_${targetList.length + 1}`,
      );
      const children: CollectFormNode[] = [];
      convertBodyContainer(rep, children);
      targetList.push({
        kind: 'repeat_group',
        id: `rg_${name}_${targetList.length + 1}`,
        name,
        label: extractTextLabel(rep.label, name),
        children,
      });
    }

    for (const grp of asArray(container.group as Record<string, unknown>[])) {
      if (grp.repeat) {
        const rep = grp.repeat as Record<string, unknown>;
        const ref = String(rep['@_nodeset'] ?? grp['@_ref'] ?? '');
        const name = slugifyFieldName(
          ref.split('/').filter(Boolean).pop() ?? ref,
          `repeat_${targetList.length + 1}`,
        );
        const children: CollectFormNode[] = [];
        convertBodyContainer(rep, children);
        targetList.push({
          kind: 'repeat_group',
          id: `rg_${name}_${targetList.length + 1}`,
          name,
          label: extractTextLabel(grp.label ?? rep.label, name),
          children,
        });
      } else {
        const ref = String(grp['@_ref'] ?? '');
        const name = slugifyFieldName(ref.split('/').filter(Boolean).pop() ?? ref, 'section');
        const children: CollectFormNode[] = [];
        convertBodyContainer(grp, children);
        targetList.push({
          kind: 'section',
          id: `sec_${name}_${targetList.length + 1}`,
          name,
          label: extractTextLabel(grp.label, name),
          children,
        });
      }
    }
  }

  convertBodyContainer(body, nodes);

  return {
    schemaFormatVersion: 1,
    title,
    nodes,
    metadata: {
      sourceType: 'odk',
    },
  };
}

export async function parseXlsFormWorkbook(
  buffer: Buffer,
  fallbackTitle = 'Imported XLSForm',
): Promise<CollectFormSchema> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const surveySheet =
    workbook.getWorksheet('survey') ?? workbook.worksheets[0];
  if (!surveySheet) {
    throw new ValidationError('XLSForm workbook must contain a "survey" worksheet.');
  }

  const readSheetRows = (sheet: ExcelJS.Worksheet | undefined): Record<string, string>[] => {
    if (!sheet) return [];
    const headers: string[] = [];
    const headerRow = sheet.getRow(1);
    headerRow.eachCell((cell, colNum) => {
      headers[colNum] = String(cell.value ?? '').trim().toLowerCase();
    });
    const out: Record<string, string>[] = [];
    for (let r = 2; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r);
      const rec: Record<string, string> = {};
      let hasData = false;
      row.eachCell((cell, colNum) => {
        const key = headers[colNum];
        if (!key) return;
        const val = String(cell.value ?? '').trim();
        if (val) hasData = true;
        rec[key] = val;
      });
      if (hasData) out.push(rec);
    }
    return out;
  };

  const surveyRows = readSheetRows(surveySheet);
  const choicesRows = readSheetRows(workbook.getWorksheet('choices'));
  const settingsRows = readSheetRows(workbook.getWorksheet('settings'));

  const choiceMap = new Map<string, CollectChoiceOption[]>();
  for (const ch of choicesRows) {
    const listName = (ch.list_name ?? ch['list name'] ?? '').trim();
    const val = (ch.name ?? '').trim();
    const label = (ch.label ?? ch['label::english'] ?? val).trim();
    if (!listName || !val) continue;
    const arr = choiceMap.get(listName) ?? [];
    arr.push({ value: val, label: label || val });
    choiceMap.set(listName, arr);
  }

  const title = settingsRows[0]?.form_title || fallbackTitle;
  const rootNodes: CollectFormNode[] = [];
  const stack: Array<{ kind: 'root' | 'repeat_group' | 'section'; children: CollectFormNode[] }> = [
    { kind: 'root', children: rootNodes },
  ];

  for (let i = 0; i < surveyRows.length; i += 1) {
    const row = surveyRows[i];
    const rawType = (row.type ?? '').trim();
    const lowerType = rawType.toLowerCase();
    if (!rawType) continue;

    if (lowerType === 'begin_repeat' || lowerType === 'begin repeat') {
      const name = slugifyFieldName(row.name ?? '', `repeat_${i + 1}`);
      const node: CollectRepeatGroupNode = {
        kind: 'repeat_group',
        id: `rg_${name}_${i + 1}`,
        name,
        label: row.label || row['label::english'] || name,
        condition: parseSimpleRelevanceExpression(row.relevant),
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      stack.push({ kind: 'repeat_group', children: node.children as CollectFormNode[] });
      continue;
    }

    if (lowerType === 'end_repeat' || lowerType === 'end repeat') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    if (lowerType === 'begin_group' || lowerType === 'begin group') {
      const name = slugifyFieldName(row.name ?? '', `group_${i + 1}`);
      const node = {
        kind: 'section' as const,
        id: `sec_${name}_${i + 1}`,
        name,
        label: row.label || row['label::english'] || name,
        condition: parseSimpleRelevanceExpression(row.relevant),
        children: [] as CollectFormNode[],
      };
      stack[stack.length - 1].children.push(node);
      stack.push({ kind: 'section', children: node.children });
      continue;
    }

    if (lowerType === 'end_group' || lowerType === 'end group') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const parts = rawType.split(/\s+/);
    const baseType = parts[0].toLowerCase();
    const listName = parts[1];
    const fieldType = mapOdkOrXlsType(baseType, row.appearance);
    const name = slugifyFieldName(row.name ?? '', `q_${i + 1}`);
    const required = ['yes', 'true', '1'].includes((row.required ?? '').toLowerCase());

    const qNode: CollectQuestionNode = {
      kind: 'question',
      id: `q_${name}_${i + 1}`,
      name,
      label: row.label || row['label::english'] || name,
      hint: row.hint || undefined,
      type: fieldType,
      options: listName ? choiceMap.get(listName) : undefined,
      validation: { required },
      condition: parseSimpleRelevanceExpression(row.relevant),
    };
    stack[stack.length - 1].children.push(qNode);
  }

  return {
    schemaFormatVersion: 1,
    title,
    nodes: rootNodes,
    metadata: { sourceType: 'internal' },
  };
}

export function parseKoboAssetJson(
  asset: Record<string, unknown>,
): CollectFormSchema {
  const title =
    typeof asset.name === 'string' && asset.name.trim()
      ? asset.name.trim()
      : 'Imported Kobo Form';
  const content = (asset.content ?? {}) as Record<string, unknown>;
  const survey = asArray(content.survey as Record<string, unknown>[]);
  const choices = asArray(content.choices as Record<string, unknown>[]);

  const choiceMap = new Map<string, CollectChoiceOption[]>();
  for (const ch of choices) {
    const listName = String(ch.list_name ?? '').trim();
    const val = String(ch.name ?? '').trim();
    const label = extractTextLabel(ch.label, val);
    if (!listName || !val) continue;
    const arr = choiceMap.get(listName) ?? [];
    arr.push({ value: val, label });
    choiceMap.set(listName, arr);
  }

  const rootNodes: CollectFormNode[] = [];
  const stack: Array<{ children: CollectFormNode[] }> = [{ children: rootNodes }];

  for (let i = 0; i < survey.length; i += 1) {
    const row = survey[i];
    const rawType = String(row.type ?? '').trim();
    if (!rawType) continue;

    if (rawType === 'begin_repeat') {
      const name = slugifyFieldName(String(row.name ?? row.$autoname ?? ''), `repeat_${i + 1}`);
      const node: CollectRepeatGroupNode = {
        kind: 'repeat_group',
        id: `rg_${name}_${i + 1}`,
        name,
        label: extractTextLabel(row.label, name),
        condition: parseSimpleRelevanceExpression(
          typeof row.relevant === 'string' ? row.relevant : undefined,
        ),
        children: [],
      };
      stack[stack.length - 1].children.push(node);
      stack.push({ children: node.children as CollectFormNode[] });
      continue;
    }
    if (rawType === 'end_repeat') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (rawType === 'begin_group') {
      const name = slugifyFieldName(String(row.name ?? row.$autoname ?? ''), `group_${i + 1}`);
      const node = {
        kind: 'section' as const,
        id: `sec_${name}_${i + 1}`,
        name,
        label: extractTextLabel(row.label, name),
        children: [] as CollectFormNode[],
      };
      stack[stack.length - 1].children.push(node);
      stack.push({ children: node.children });
      continue;
    }
    if (rawType === 'end_group') {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const name = slugifyFieldName(
      String(row.name ?? row.$autoname ?? ''),
      `q_${i + 1}`,
    );
    const listName =
      typeof row.select_from_list_name === 'string'
        ? row.select_from_list_name
        : rawType.split(/\s+/)[1];
    const fieldType = mapOdkOrXlsType(
      rawType,
      typeof row.appearance === 'string' ? row.appearance : undefined,
    );
    const qNode: CollectQuestionNode = {
      kind: 'question',
      id: `q_${name}_${i + 1}`,
      name,
      label: extractTextLabel(row.label, name),
      hint: row.hint ? extractTextLabel(row.hint, '') : undefined,
      type: fieldType,
      options: listName ? choiceMap.get(listName) : undefined,
      validation: {
        required: row.required === true || row.required === 'true',
      },
      condition: parseSimpleRelevanceExpression(
        typeof row.relevant === 'string' ? row.relevant : undefined,
      ),
    };
    stack[stack.length - 1].children.push(qNode);
  }

  return {
    schemaFormatVersion: 1,
    title,
    nodes: rootNodes,
    metadata: {
      sourceType: 'kobo',
      externalFormId: typeof asset.uid === 'string' ? asset.uid : undefined,
      externalVersion:
        typeof asset.version_id === 'string' ? asset.version_id : undefined,
    },
  };
}

export function parseGoogleFormJson(
  googleForm: Record<string, unknown>,
): CollectFormSchema {
  const info = (googleForm.info ?? {}) as Record<string, unknown>;
  const title =
    typeof info.title === 'string' && info.title.trim()
      ? info.title.trim()
      : 'Imported Google Form';
  const description =
    typeof info.description === 'string' ? info.description.trim() : undefined;

  const items = asArray(googleForm.items as Record<string, unknown>[]);
  const nodes: CollectFormNode[] = [];

  items.forEach((item, idx) => {
    const label =
      typeof item.title === 'string' && item.title.trim()
        ? item.title.trim()
        : `Question ${idx + 1}`;
    const qItem = item.questionItem as Record<string, unknown> | undefined;
    if (!qItem?.question) {
      return;
    }
    const q = qItem.question as Record<string, unknown>;
    const name = slugifyFieldName(
      typeof q.questionId === 'string' ? `${label}_${q.questionId}` : label,
      `gf_q_${idx + 1}`,
    );
    const required = q.required === true;

    let type: CollectFieldType = 'text';
    let options: CollectChoiceOption[] | undefined;

    if (q.textQuestion) {
      const tq = q.textQuestion as Record<string, unknown>;
      type = tq.paragraph === true ? 'textarea' : 'text';
    } else if (q.choiceQuestion) {
      const cq = q.choiceQuestion as Record<string, unknown>;
      const cType = String(cq.type ?? 'RADIO').toUpperCase();
      type =
        cType === 'CHECKBOX'
          ? 'select_multiple'
          : cType === 'DROP_DOWN'
            ? 'select_list'
            : 'select_one';
      options = asArray(cq.options as Record<string, unknown>[]).map((opt, oIdx) => {
        const val = String(opt.value ?? `option_${oIdx + 1}`);
        return { value: val, label: val };
      });
    } else if (q.dateQuestion) {
      const dq = q.dateQuestion as Record<string, unknown>;
      type = dq.includeTime === true ? 'datetime' : 'date';
    } else if (q.scaleQuestion) {
      type = 'number';
    } else if (q.fileUploadQuestion) {
      type = 'file';
    }

    nodes.push({
      kind: 'question',
      id: String(q.questionId ?? `gf_${idx + 1}`),
      name,
      label,
      hint:
        typeof item.description === 'string' ? item.description.trim() : undefined,
      type,
      options,
      validation: { required },
    });
  });

  return {
    schemaFormatVersion: 1,
    title,
    description,
    nodes,
    metadata: {
      sourceType: 'google_forms',
      externalFormId:
        typeof googleForm.formId === 'string' ? googleForm.formId : undefined,
      externalVersion:
        typeof googleForm.revisionId === 'string'
          ? googleForm.revisionId
          : undefined,
    },
  };
}

export interface RemoteFormSummary {
  readonly externalFormId: string;
  readonly title: string;
  readonly versionLabel: string;
  readonly description?: string;
}

function buildAuthHeaders(
  authType: string,
  encryptedCredentials: string | null,
): Record<string, string> {
  const creds = decryptCollectCredentials(encryptedCredentials);
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (authType === 'bearer_token' && typeof creds.token === 'string' && creds.token) {
    headers.Authorization = `Bearer ${creds.token}`;
  } else if (
    authType === 'basic' &&
    typeof creds.username === 'string' &&
    typeof creds.password === 'string'
  ) {
    const basic = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
    headers.Authorization = `Basic ${basic}`;
  } else if (typeof creds.apiToken === 'string' && creds.apiToken) {
    headers.Authorization = `Token ${creds.apiToken}`;
  }
  return headers;
}

export async function testExternalSourceConnection(input: {
  sourceType: 'odk' | 'kobo' | 'google_forms' | 'internal';
  baseUrl: string | null;
  projectIdentifier: string | null;
  authType: string;
  encryptedCredentials: string | null;
  googleAccessToken?: string;
}): Promise<{ ok: boolean; message: string; remoteForms?: RemoteFormSummary[] }> {
  if (input.sourceType === 'internal') {
    return { ok: true, message: 'Internal M2 Report Form Engine is ready.' };
  }

  if (input.sourceType === 'google_forms') {
    const formId = extractGoogleFormId(input.projectIdentifier ?? '');
    if (!input.googleAccessToken) {
      return {
        ok: false,
        message:
          'Google Workspace sign-in token is required to verify live Google Forms access.',
      };
    }
    if (!formId) {
      return {
        ok: true,
        message: 'Google Workspace token accepted. Enter a Google Form URL or Form ID to import.',
      };
    }
    const safeId = encodeURIComponent(formId);
    const res = await fetch(`https://forms.googleapis.com/v1/forms/${safeId}`, {
      headers: { Authorization: `Bearer ${input.googleAccessToken}` },
    });
    if (!res.ok) {
      return {
        ok: false,
        message: `Google Forms API responded with HTTP ${res.status}. Verify form sharing access and permissions.`,
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    const info = (data.info ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      message: `Connected to Google Form "${String(info.title ?? formId)}".`,
      remoteForms: [
        {
          externalFormId: formId,
          title: String(info.title ?? 'Google Form'),
          versionLabel: String(data.revisionId ?? 'v1'),
        },
      ],
    };
  }

  if (!input.baseUrl) {
    return { ok: false, message: 'Server base URL is required.' };
  }
  const urlCheck = validateExternalFormSourceUrl(input.baseUrl);
  if (!urlCheck.valid || !urlCheck.url) {
    return { ok: false, message: urlCheck.reason ?? 'Invalid server URL.' };
  }

  const headers = buildAuthHeaders(input.authType, input.encryptedCredentials);
  if (!headers.Authorization) {
    return {
      ok: false,
      message: `Valid ${input.sourceType.toUpperCase()} API credentials are required before testing connection.`,
    };
  }

  const base = urlCheck.url.toString().replace(/\/+$/, '');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    if (input.sourceType === 'odk') {
      const pid = encodeURIComponent((input.projectIdentifier ?? '1').trim());
      const res = await fetch(`${base}/v1/projects/${pid}/forms`, {
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          ok: false,
          message: `ODK Central API rejected request with HTTP ${res.status}.`,
        };
      }
      const list = (await res.json()) as Array<Record<string, unknown>>;
      const forms: RemoteFormSummary[] = asArray(list).map((f) => ({
        externalFormId: String(f.xmlFormId ?? f.id ?? ''),
        title: String(f.name ?? f.xmlFormId ?? 'ODK Form'),
        versionLabel: String(f.version ?? '1'),
      }));
      return {
        ok: true,
        message: `Connected to ODK Central (${forms.length} form(s) available).`,
        remoteForms: forms,
      };
    }

    // KoboToolbox API v2
    const res = await fetch(`${base}/api/v2/assets.json?limit=25`, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        message: `KoboToolbox API rejected request with HTTP ${res.status}.`,
      };
    }
    const payload = (await res.json()) as { results?: Array<Record<string, unknown>> };
    const forms: RemoteFormSummary[] = asArray(payload.results)
      .filter((a) => !a.asset_type || a.asset_type === 'survey')
      .map((a) => ({
        externalFormId: String(a.uid ?? ''),
        title: String(a.name ?? a.uid ?? 'Kobo Survey'),
        versionLabel: String(a.version_id ?? 'v1'),
      }));
    return {
      ok: true,
      message: `Connected to KoboToolbox (${forms.length} survey(s) available).`,
      remoteForms: forms,
    };
  } catch (err) {
    return {
      ok: false,
      message: `External source connection failed: ${err instanceof Error ? err.message : 'network error'}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchExternalFormSchema(input: {
  sourceType: 'odk' | 'kobo' | 'google_forms';
  baseUrl: string | null;
  projectIdentifier: string | null;
  authType: string;
  encryptedCredentials: string | null;
  externalFormId: string;
  googleAccessToken?: string;
}): Promise<{
  schema: CollectFormSchema;
  externalVersion: string;
  externalUrl: string;
}> {
  if (input.sourceType === 'google_forms') {
    const safeId = encodeURIComponent(extractGoogleFormId(input.externalFormId));
    if (!safeId) {
      throw new ValidationError('A valid Google Form ID or URL is required.');
    }
    if (!input.googleAccessToken) {
      throw new ValidationError(
        'Google Workspace sign-in token is required to fetch Google Form definitions.',
      );
    }
    const endpoint = `https://forms.googleapis.com/v1/forms/${safeId}`;
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${input.googleAccessToken}` },
    });
    if (!res.ok) {
      throw new ValidationError(
        `Google Forms API failed with HTTP ${res.status}. Check Google sign-in and form permissions.`,
      );
    }
    const data = (await res.json()) as Record<string, unknown>;
    const schema = parseGoogleFormJson(data);
    return {
      schema,
      externalVersion: String(data.revisionId ?? 'v1'),
      externalUrl: `https://docs.google.com/forms/d/${safeId}/edit`,
    };
  }

  if (!input.baseUrl) {
    throw new ValidationError('Form source URL is not configured.');
  }
  const urlCheck = validateExternalFormSourceUrl(input.baseUrl);
  if (!urlCheck.valid || !urlCheck.url) {
    throw new ValidationError(urlCheck.reason ?? 'Invalid form source URL.');
  }

  const headers = buildAuthHeaders(input.authType, input.encryptedCredentials);
  if (!headers.Authorization) {
    throw new ValidationError('Form source API credentials are missing.');
  }

  const base = urlCheck.url.toString().replace(/\/+$/, '');
  const safeFormId = encodeURIComponent(input.externalFormId.trim());

  if (input.sourceType === 'odk') {
    const pid = encodeURIComponent((input.projectIdentifier ?? '1').trim());
    const xmlUrl = `${base}/v1/projects/${pid}/forms/${safeFormId}.xml`;
    const res = await fetch(xmlUrl, {
      headers: {
        ...headers,
        Accept: 'application/xml, text/xml',
      },
    });
    if (!res.ok) {
      throw new ValidationError(
        `ODK Central failed to download form "${input.externalFormId}" (HTTP ${res.status}).`,
      );
    }
    const xmlText = await res.text();
    const schema = parseOdkXformXml(xmlText, input.externalFormId);
    return {
      schema: {
        ...schema,
        metadata: {
          sourceType: 'odk',
          externalFormId: input.externalFormId,
        },
      },
      externalVersion: '1',
      externalUrl: xmlUrl,
    };
  }

  const assetUrl = `${base}/api/v2/assets/${safeFormId}.json`;
  const res = await fetch(assetUrl, { headers });
  if (!res.ok) {
    throw new ValidationError(
      `KoboToolbox failed to download survey "${input.externalFormId}" (HTTP ${res.status}).`,
    );
  }
  const asset = (await res.json()) as Record<string, unknown>;
  const schema = parseKoboAssetJson(asset);
  return {
    schema,
    externalVersion: String(asset.version_id ?? 'v1'),
    externalUrl: assetUrl,
  };
}
