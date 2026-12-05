import crypto from 'node:crypto';
import { getModuleById, type ModuleId } from '../../shared/registry/moduleRegistry.ts';
import type {
  ModulePermissionDomain,
  SubmissionFileRef,
  SubmissionSourceCapability,
  SubmissionType,
} from '../../shared/types/tenant.ts';

export interface SubmissionValidationOutcome {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly summary: Record<string, unknown>;
}

export interface SubmissionSourceAdapter {
  readonly submissionType: SubmissionType;
  readonly sourceModuleId: Extract<
    ModuleId,
    'm2-validation' | 'm2-collect' | 'm2-analysis'
  >;
  readonly permissionDomain: ModulePermissionDomain;
  readonly label: string;
  readonly allowsPostRejectionEdit: boolean;
  getCapability(): SubmissionSourceCapability;
  validateSubmission(input: {
    title: string;
    summary?: string | null;
    payload: Record<string, unknown>;
    fileReferences: readonly SubmissionFileRef[];
  }): SubmissionValidationOutcome;
}

function validateFileRefs(files: readonly SubmissionFileRef[]): string[] {
  const errors: string[] = [];
  for (const file of files) {
    if (!file.fileName || file.fileName.trim().length === 0) {
      errors.push('Attached file reference is missing a valid fileName.');
    }
    if (!file.mimeType || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.mimeType)) {
      errors.push(`File "${file.fileName || file.fileId}" has an invalid MIME type.`);
    }
    if (!Number.isFinite(file.sizeBytes) || file.sizeBytes < 0) {
      errors.push(`File "${file.fileName || file.fileId}" has an invalid byte size.`);
    }
    if (file.storageRef && /^\s*javascript:/i.test(file.storageRef)) {
      errors.push(`File "${file.fileName || file.fileId}" has an unsafe storage reference.`);
    }
  }
  return errors;
}

function buildSourceAdapter(config: {
  submissionType: SubmissionType;
  sourceModuleId: Extract<ModuleId, 'm2-validation' | 'm2-collect' | 'm2-analysis'>;
  permissionDomain: ModulePermissionDomain;
  label: string;
  allowsPostRejectionEdit: boolean;
  requiredHints: readonly string[];
}): SubmissionSourceAdapter {
  return {
    submissionType: config.submissionType,
    sourceModuleId: config.sourceModuleId,
    permissionDomain: config.permissionDomain,
    label: config.label,
    allowsPostRejectionEdit: config.allowsPostRejectionEdit,
    getCapability(): SubmissionSourceCapability {
      const mod = getModuleById(config.sourceModuleId);
      const isOperational = mod?.status === 'operational';
      return {
        submissionType: config.submissionType,
        sourceModuleId: config.sourceModuleId,
        label: config.label,
        integrationState: isOperational
          ? 'active'
          : 'interface_ready_pending_module',
        allowsPostRejectionEdit: config.allowsPostRejectionEdit,
        note: isOperational
          ? `${mod?.displayName ?? config.label} integration active.`
          : `${mod?.displayName ?? config.label} module is registered (foundation_ready); structural workflow interface active while full module runtime is pending.`,
      };
    },
    validateSubmission(input) {
      const errors: string[] = [];
      if (!input.title || input.title.trim().length < 3) {
        errors.push('Submission title must be at least 3 characters.');
      }
      if (
        !input.payload ||
        typeof input.payload !== 'object' ||
        Array.isArray(input.payload) ||
        Object.keys(input.payload).length === 0
      ) {
        errors.push('Submission payload must include at least one structured field.');
      }
      errors.push(...validateFileRefs(input.fileReferences));

      const mod = getModuleById(config.sourceModuleId);
      return {
        valid: errors.length === 0,
        errors,
        summary: {
          adapterType: config.submissionType,
          sourceModuleId: config.sourceModuleId,
          sourceModuleStatus: mod?.status ?? 'unregistered',
          checkedFields: Object.keys(input.payload ?? {}).slice(0, 25),
          fileCount: input.fileReferences.length,
          expectedHints: config.requiredHints,
          validatedAt: new Date().toISOString(),
        },
      };
    },
  };
}

const ADAPTERS: Readonly<Record<SubmissionType, SubmissionSourceAdapter>> = {
  validation_report: buildSourceAdapter({
    submissionType: 'validation_report',
    sourceModuleId: 'm2-validation',
    permissionDomain: 'validation',
    label: 'Validation Report',
    allowsPostRejectionEdit: true,
    requiredHints: ['datasetName', 'rulesChecked', 'passCount'],
  }),
  collect_submission: buildSourceAdapter({
    submissionType: 'collect_submission',
    sourceModuleId: 'm2-collect',
    permissionDomain: 'collect',
    label: 'Collect Submission',
    allowsPostRejectionEdit: true,
    requiredHints: ['formCode', 'recordCount', 'collectionPeriod'],
  }),
  analysis_report: buildSourceAdapter({
    submissionType: 'analysis_report',
    sourceModuleId: 'm2-analysis',
    permissionDomain: 'analysis',
    label: 'Analysis Report',
    allowsPostRejectionEdit: true,
    requiredHints: ['reportScope', 'metricsSummary', 'period'],
  }),
};

export function getSubmissionSourceAdapter(
  submissionType: SubmissionType,
): SubmissionSourceAdapter {
  return ADAPTERS[submissionType];
}

export function listSubmissionSourceCapabilities(): SubmissionSourceCapability[] {
  return (Object.values(ADAPTERS) as SubmissionSourceAdapter[]).map((a) =>
    a.getCapability(),
  );
}

function sortKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysRecursively);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    const sorted: Record<string, unknown> = {};
    for (const [key, val] of entries) {
      sorted[key] = sortKeysRecursively(val);
    }
    return sorted;
  }
  return value;
}

export function computeSubmissionSnapshotHash(input: {
  title: string;
  summary: string | null;
  payloadSnapshot: Record<string, unknown>;
  fileReferences: readonly SubmissionFileRef[];
}): string {
  const canonical = JSON.stringify(
    sortKeysRecursively({
      title: input.title,
      summary: input.summary,
      payloadSnapshot: input.payloadSnapshot,
      fileReferences: input.fileReferences,
    }),
  );
  return crypto.createHash('sha256').update(canonical).digest('hex');
}
