export type PayrollExportFormat = 'xlsx' | 'csv' | 'pdf';

export type PayrollExportFieldKey =
  | 'fullName'
  | 'phoneWhatsapp'
  | 'address'
  | 'accountNumber'
  | 'bankName'
  | 'bankAccountName'
  | 'email'
  | 'assignedUid'
  | 'departmentTeam'
  | 'profileUpdatedAt'
  | 'amount'
  | 'paymentNote';

export interface PayrollFieldDefinition {
  readonly key: PayrollExportFieldKey;
  readonly label: string;
  readonly core: boolean;
  readonly defaultSelected: boolean;
}

export const PAYROLL_EXPORT_FIELDS: readonly PayrollFieldDefinition[] = [
  { key: 'fullName', label: 'Full Name', core: true, defaultSelected: true },
  {
    key: 'phoneWhatsapp',
    label: 'Phone / WhatsApp No',
    core: true,
    defaultSelected: true,
  },
  { key: 'address', label: 'Address', core: true, defaultSelected: true },
  {
    key: 'accountNumber',
    label: 'Account Number',
    core: true,
    defaultSelected: true,
  },
  { key: 'bankName', label: 'Bank Name', core: true, defaultSelected: true },
  {
    key: 'bankAccountName',
    label: 'Account Holder Name',
    core: false,
    defaultSelected: false,
  },
  { key: 'email', label: 'Email', core: false, defaultSelected: false },
  {
    key: 'assignedUid',
    label: 'Staff UID',
    core: false,
    defaultSelected: false,
  },
  {
    key: 'departmentTeam',
    label: 'Department / Team',
    core: false,
    defaultSelected: false,
  },
  {
    key: 'profileUpdatedAt',
    label: 'Last Updated',
    core: false,
    defaultSelected: false,
  },
  {
    key: 'amount',
    label: 'Payment Amount',
    core: false,
    defaultSelected: false,
  },
  {
    key: 'paymentNote',
    label: 'Payment Note',
    core: false,
    defaultSelected: false,
  },
] as const;

export const PAYROLL_CORE_FIELD_KEYS: readonly PayrollExportFieldKey[] = [
  'fullName',
  'phoneWhatsapp',
  'address',
  'accountNumber',
  'bankName',
];

export interface PayrollModuleConfig {
  readonly moduleId: 'm2-payroll';
  readonly enabled: boolean;
  readonly version: string;
  readonly schemaVersion: number;
  readonly allowedExportFormats: readonly PayrollExportFormat[];
  readonly defaultSelectedFields: readonly PayrollExportFieldKey[];
  readonly requireCompleteBankDetails: boolean;
  readonly maintenanceNotice: string;
  readonly releaseNotes: string;
  readonly updatedAt: string | null;
  readonly updatedByEmail: string | null;
}

export interface PayrollModuleHistoryEntry {
  readonly id: string;
  readonly fromVersion: string | null;
  readonly toVersion: string;
  readonly status: string;
  readonly releaseNotes: string | null;
  readonly enabled: boolean;
  readonly actorEmail: string | null;
  readonly createdAt: string;
}

export interface PayrollRosterEntry {
  readonly userId: string;
  readonly fullName: string;
  readonly phoneWhatsapp: string | null;
  readonly address: string | null;
  readonly bankName: string | null;
  readonly bankCode: string | null;
  readonly bankAccountName: string | null;
  readonly accountNumber: string | null;
  readonly accountNumberMasked: string | null;
  readonly email: string | null;
  readonly assignedUid: string | null;
  readonly departmentTeam: string | null;
  readonly accountStatus: string;
  readonly profileUpdatedAt: string | null;
  readonly bankUpdatedAt: string | null;
  readonly missingCoreFields: readonly string[];
  readonly hasCompleteCoreDetails: boolean;
}

export interface PayrollRosterSummary {
  readonly totalUsers: number;
  readonly completeCount: number;
  readonly incompleteCount: number;
  readonly bankDetailsCount: number;
}

export interface PayrollRosterResponse {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly config: PayrollModuleConfig;
  readonly items: readonly PayrollRosterEntry[];
  readonly summary: PayrollRosterSummary;
}
