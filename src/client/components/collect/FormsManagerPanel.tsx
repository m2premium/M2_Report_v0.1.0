import {
  CheckCircle2,
  CloudDownload,
  Download,
  History,
  Link2,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { PaginatedResult } from '../../../shared/types/common.ts';
import type {
  CollectFormAssignmentRecord,
  CollectFormRecord,
  CollectFormReleaseResultItem,
  CollectFormSchema,
  CollectFormSourceRecord,
  CollectFormSourceType,
  CollectFormVersionRecord,
  SuperAdminCollectTargetOrg,
  SuperAdminPlatformFormSummary,
} from '../../../shared/types/collect.ts';
import type {
  ExportJobRecord,
  OrganizationMemberRecord,
} from '../../../shared/types/tenant.ts';
import { usePlatform } from '../../context/PlatformContext.tsx';
import { ErrorState, SuccessBanner } from '../StateViews.tsx';
import { FormBuilderModal } from './FormBuilderModal.tsx';

export function FormsManagerPanel({
  forms,
  sources,
  onReload,
  onDownloadOffline,
  onOpenCollectForm,
}: {
  forms: readonly CollectFormRecord[];
  sources: readonly CollectFormSourceRecord[];
  onReload: () => Promise<void>;
  onDownloadOffline: (formId: string) => Promise<void>;
  onOpenCollectForm: (formId: string) => Promise<void>;
}) {
  const {
    apiClient,
    activeOrganizationId,
    effectiveRole,
    permissions,
    googleFormsAccessToken,
    googleFormsConnectedEmail,
    connectGoogleFormsWorkspace,
    disconnectGoogleFormsWorkspace,
  } = usePlatform();
  const isSuperAdminNoOrg =
    effectiveRole === 'super_admin' && !activeOrganizationId;
  const canExport = permissions.includes('org:exports:create');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Builder Modal state
  const [builderState, setBuilderState] = useState<{
    mode: 'create' | 'new_version';
    form?: CollectFormRecord | null;
    platformForm?: SuperAdminPlatformFormSummary | null;
    schema?: CollectFormSchema | null;
  } | null>(null);

  // Super Admin Platform Forms Registry
  const isSuperAdmin = effectiveRole === 'super_admin';
  const [platformForms, setPlatformForms] = useState<
    SuperAdminPlatformFormSummary[]
  >([]);
  const [loadingPlatformForms, setLoadingPlatformForms] = useState(false);
  const [deployModalForm, setDeployModalForm] =
    useState<SuperAdminPlatformFormSummary | null>(null);
  const [deployTargetOrgs, setDeployTargetOrgs] = useState<
    SuperAdminCollectTargetOrg[]
  >([]);
  const [deploySelectedOrgIds, setDeploySelectedOrgIds] = useState<string[]>(
    [],
  );

  const loadPlatformForms = useCallback(async () => {
    if (!isSuperAdmin) return;
    setLoadingPlatformForms(true);
    try {
      const res = await apiClient.get<{ items: SuperAdminPlatformFormSummary[] }>(
        '/collect/admin/forms',
      );
      setPlatformForms(res.data.items);
    } catch {
      // Non-blocking; error displayed when user triggers actions
    } finally {
      setLoadingPlatformForms(false);
    }
  }, [apiClient, isSuperAdmin]);

  useEffect(() => {
    void loadPlatformForms();
  }, [loadPlatformForms]);

  const openDeployModal = async (pf: SuperAdminPlatformFormSummary) => {
    setError(null);
    setDeployModalForm(pf);
    const deployedIds = new Set(pf.deployments.map((d) => d.organizationId));
    try {
      const res = await apiClient.get<{ items: SuperAdminCollectTargetOrg[] }>(
        '/collect/admin/organizations',
      );
      const remaining = res.data.items.filter((o) => !deployedIds.has(o.id));
      setDeployTargetOrgs(remaining);
      setDeploySelectedOrgIds(remaining.map((o) => o.id));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load available organizations.',
      );
    }
  };

  const handleConfirmDeployMoreOrgs = async (e: FormEvent) => {
    e.preventDefault();
    if (!deployModalForm || deploySelectedOrgIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<{
        totalOrganizations: number;
        released: CollectFormReleaseResultItem[];
      }>(
        `/collect/admin/forms/${encodeURIComponent(deployModalForm.formCode)}/deploy`,
        {
          targetOrganizationIds: deploySelectedOrgIds.map(Number),
          assignToAllOrgUsers: true,
        },
      );
      setNotice(
        `Connected "${deployModalForm.title}" to ${res.data.totalOrganizations} additional organization(s).`,
      );
      setDeployModalForm(null);
      await Promise.all([loadPlatformForms(), onReload()]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to connect form to organizations.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePlatformFormStatus = async (
    pf: SuperAdminPlatformFormSummary,
  ) => {
    setBusy(true);
    setError(null);
    try {
      const nextStatus = pf.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
      await apiClient.patch(
        `/collect/admin/forms/${encodeURIComponent(pf.formCode)}/status`,
        { status: nextStatus },
      );
      setNotice(
        `"${pf.title}" marked ${nextStatus} across all connected organizations.`,
      );
      await Promise.all([loadPlatformForms(), onReload()]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to update form status.',
      );
    } finally {
      setBusy(false);
    }
  };

  // Source Connector Modal state
  const [showSourceModal, setShowSourceModal] = useState(false);
  const [srcName, setSrcName] = useState('');
  const [srcType, setSrcType] = useState<CollectFormSourceType>('odk');
  const [srcBaseUrl, setSrcBaseUrl] = useState('');
  const [srcProjectId, setSrcProjectId] = useState('');
  const [srcAuthType, setSrcAuthType] = useState<
    'none' | 'bearer_token' | 'basic' | 'google_oauth'
  >('bearer_token');
  const [srcToken, setSrcToken] = useState('');
  const [srcUsername, setSrcUsername] = useState('');
  const [srcPassword, setSrcPassword] = useState('');

  // Remote Import Form Modal
  const [importFromSource, setImportFromSource] =
    useState<CollectFormSourceRecord | null>(null);
  const [remoteFormIdInput, setRemoteFormIdInput] = useState('');
  const [remoteFormsList, setRemoteFormsList] = useState<
    Array<{ externalFormId: string; title: string }>
  >([]);

  // File / Schema Import Modal (ODK XML, XLSForm, Google Forms JSON, Kobo JSON)
  const [showSchemaImportModal, setShowSchemaImportModal] = useState(false);
  const [importFormat, setImportFormat] = useState<
    'xlsform_xlsx' | 'odk_xml' | 'google_forms_json' | 'kobo_json'
  >('xlsform_xlsx');
  const [importTitle, setImportTitle] = useState('');
  const [importRawText, setImportRawText] = useState('');
  const [importXlsxFile, setImportXlsxFile] = useState<File | null>(null);

  // Assignments Modal
  const [assignModalForm, setAssignModalForm] =
    useState<CollectFormRecord | null>(null);
  const [assignAllUsers, setAssignAllUsers] = useState(true);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [orgMembers, setOrgMembers] = useState<OrganizationMemberRecord[]>([]);

  // Version History Modal
  const [versionsModal, setVersionsModal] = useState<{
    form: CollectFormRecord;
    versions: CollectFormVersionRecord[];
  } | null>(null);

  const googleHeaders = googleFormsAccessToken
    ? { 'x-google-access-token': googleFormsAccessToken }
    : undefined;

  const handleCreateSource = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const credentials: Record<string, string> = {};
      if (srcAuthType === 'bearer_token' && srcToken.trim()) {
        credentials.token = srcToken.trim();
      } else if (srcAuthType === 'basic') {
        if (srcUsername.trim()) credentials.username = srcUsername.trim();
        if (srcPassword.trim()) credentials.password = srcPassword.trim();
      }

      const res = await apiClient.post<{
        source: CollectFormSourceRecord;
        testResult?: {
          ok: boolean;
          message: string;
          remoteForms?: Array<{ externalFormId: string; title: string }>;
        };
      }>(
        '/collect/sources',
        {
          name: srcName.trim(),
          sourceType: srcType,
          baseUrl: srcBaseUrl.trim() || null,
          projectIdentifier: srcProjectId.trim() || null,
          authType: srcType === 'google_forms' ? 'google_oauth' : srcAuthType,
          credentials: Object.keys(credentials).length > 0 ? credentials : null,
          testImmediately: srcType !== 'internal',
        },
        googleHeaders,
      );

      setNotice(
        res.data.testResult
          ? `${res.data.source.name}: ${res.data.testResult.message}`
          : `Source "${res.data.source.name}" saved.`,
      );
      setShowSourceModal(false);
      setSrcName('');
      setSrcBaseUrl('');
      setSrcProjectId('');
      setSrcToken('');
      setSrcUsername('');
      setSrcPassword('');
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect form source.');
    } finally {
      setBusy(false);
    }
  };

  const handleTestSource = async (src: CollectFormSourceRecord) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiClient.post<{
        source: CollectFormSourceRecord;
        testResult: {
          ok: boolean;
          message: string;
          remoteForms?: Array<{ externalFormId: string; title: string }>;
        };
      }>(`/collect/sources/${src.id}/test`, {}, googleHeaders);

      setNotice(`${src.name}: ${res.data.testResult.message}`);
      if (res.data.testResult.remoteForms) {
        setRemoteFormsList(res.data.testResult.remoteForms);
      }
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSource = async (src: CollectFormSourceRecord) => {
    setError(null);
    setBusy(true);
    try {
      await apiClient.delete(`/collect/sources/${src.id}`);
      setNotice(`Source "${src.name}" removed.`);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete source.');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFromConnectedSource = async (e: FormEvent) => {
    e.preventDefault();
    if (!importFromSource || !remoteFormIdInput.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiClient.post<{
        form: CollectFormRecord;
        version: CollectFormVersionRecord;
      }>(
        `/collect/sources/${importFromSource.id}/import`,
        {
          externalFormId: remoteFormIdInput.trim(),
          assignToAllOrgUsers: true,
        },
        googleHeaders,
      );
      setNotice(
        `Imported "${res.data.form.title}" (${res.data.form.formCode} v${res.data.version.versionNumber}).`,
      );
      setImportFromSource(null);
      setRemoteFormIdInput('');
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remote form import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSchemaFileImport = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (importFormat === 'xlsform_xlsx') {
        if (!importXlsxFile) {
          throw new Error('Select an XLSForm .xlsx workbook file.');
        }
        const buf = await importXlsxFile.arrayBuffer();
        const res = await apiClient.uploadBinary<{
          form: CollectFormRecord;
          version: CollectFormVersionRecord;
        }>('/collect/forms/import-xlsform', buf, {
          ...(importTitle.trim() ? { 'X-Form-Title': importTitle.trim() } : {}),
          'X-Assign-All-Org-Users': 'true',
        });
        setNotice(
          `Imported XLSForm "${res.data.form.title}" (v${res.data.version.versionNumber}).`,
        );
      } else {
        const res = await apiClient.post<{
          form: CollectFormRecord;
          version: CollectFormVersionRecord;
        }>('/collect/forms/import', {
          format: importFormat,
          title: importTitle.trim() || undefined,
          rawText: importRawText.trim(),
          assignToAllOrgUsers: true,
        });
        setNotice(
          `Imported "${res.data.form.title}" (${res.data.form.formCode} v${res.data.version.versionNumber}).`,
        );
      }
      setShowSchemaImportModal(false);
      setImportTitle('');
      setImportRawText('');
      setImportXlsxFile(null);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to import form schema.');
    } finally {
      setBusy(false);
    }
  };

  const openAssignmentsModal = async (form: CollectFormRecord) => {
    setError(null);
    setAssignModalForm(form);
    try {
      const [detailRes, membersRes] = await Promise.all([
        apiClient.get<{
          form: CollectFormRecord;
          assignments: CollectFormAssignmentRecord[];
        }>(`/collect/forms/${form.id}`),
        activeOrganizationId
          ? apiClient.get<PaginatedResult<OrganizationMemberRecord>>(
              '/org/users?page=1&limit=100',
            )
          : Promise.resolve(null),
      ]);
      const assigns = detailRes.data.assignments;
      const hasAll = assigns.some((a) => a.assignmentScope === 'all_org_users');
      setAssignAllUsers(hasAll || assigns.length === 0);
      setSelectedUserIds(
        assigns
          .filter((a) => a.assignmentScope === 'user' && a.userId)
          .map((a) => String(a.userId)),
      );
      if (membersRes) {
        setOrgMembers(
          membersRes.data.items.filter((m) => m.membershipStatus === 'active'),
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load form assignments.');
    }
  };

  const handleSaveAssignments = async (e: FormEvent) => {
    e.preventDefault();
    if (!assignModalForm) return;
    setError(null);
    setBusy(true);
    try {
      await apiClient.put(`/collect/forms/${assignModalForm.id}/assignments`, {
        assignAllOrgUsers: assignAllUsers,
        userIds: assignAllUsers ? [] : selectedUserIds.map(Number),
      });
      setNotice(`Updated assignments for "${assignModalForm.title}".`);
      setAssignModalForm(null);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update assignments.');
    } finally {
      setBusy(false);
    }
  };

  const openVersionsModal = async (form: CollectFormRecord) => {
    setError(null);
    try {
      const res = await apiClient.get<{
        form: CollectFormRecord;
        versions: CollectFormVersionRecord[];
      }>(`/collect/forms/${form.id}`);
      setVersionsModal({ form, versions: res.data.versions });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load form versions.');
    }
  };

  const openEditNewVersion = async (form: CollectFormRecord) => {
    setError(null);
    try {
      const res = await apiClient.get<{
        form: CollectFormRecord;
        versions: CollectFormVersionRecord[];
      }>(`/collect/forms/${form.id}`);
      const latest = res.data.versions[0];
      setBuilderState({
        mode: 'new_version',
        form: res.data.form,
        schema: latest?.schema ?? null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open form editor.');
    }
  };

  const handleToggleFormStatus = async (form: CollectFormRecord) => {
    setError(null);
    setBusy(true);
    try {
      const nextStatus = form.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
      await apiClient.patch(`/collect/forms/${form.id}/status`, {
        status: nextStatus,
      });
      setNotice(`"${form.title}" marked ${nextStatus}.`);
      await onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to change form status.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadFormData = async (
    form: CollectFormRecord,
    format: 'xlsx' | 'csv' | 'pdf',
  ) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const jobRes = await apiClient.post<ExportJobRecord>('/collect/exports', {
        format,
        formId: Number(form.id),
        processImmediately: true,
      });
      const job = jobRes.data;
      if (job.status === 'COMPLETED') {
        const { blob, fileName } = await apiClient.downloadBlob(
          `/org/exports/${job.id}/download`,
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download =
          fileName ||
          `${form.formCode.toLowerCase()}-data.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setNotice(
          `Downloaded "${form.title}" data as ${format.toUpperCase()} (${job.exportCode}).`,
        );
      } else {
        setNotice(
          `Export job ${job.exportCode} queued (${job.status}). View status under Exports.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to download form data.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {/* Google Workspace Forms OAuth & Admin Actions Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-slate-900">
            Admin Form Studio & External Connectors
          </h3>
          <p className="text-xs text-slate-600">
            Create internal forms visually, import ODK XML / XLSForm / Kobo / Google Forms schemas, or connect authorized ODK Central, KoboToolbox, and Google Workspace servers.
          </p>
          {googleFormsConnectedEmail ? (
            <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5 pt-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                Google Forms connected ({googleFormsConnectedEmail}) ·{' '}
                <button
                  type="button"
                  onClick={disconnectGoogleFormsWorkspace}
                  className="text-slate-600 underline hover:text-slate-900"
                >
                  Disconnect
                </button>
              </span>
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isSuperAdminNoOrg && !googleFormsAccessToken ? (
            <button
              type="button"
              onClick={() => {
                setError(null);
                void connectGoogleFormsWorkspace()
                  .then(() =>
                    setNotice(
                      'Google Forms read-only permission granted in memory for this session.',
                    ),
                  )
                  .catch((err) =>
                    setError(
                      err instanceof Error
                        ? err.message
                        : 'Google Forms authorization was cancelled.',
                    ),
                  );
              }}
              className="min-h-[40px] inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 shadow-2xs whitespace-nowrap"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
              </svg>
              <span>Sign in with Google Forms</span>
            </button>
          ) : null}

          {!isSuperAdminNoOrg ? (
            <>
              <button
                type="button"
                onClick={() => setShowSourceModal(true)}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Connect Server</span>
              </button>

              <button
                type="button"
                onClick={() => setShowSchemaImportModal(true)}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Import Schema</span>
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => setBuilderState({ mode: 'create' })}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Form</span>
          </button>
        </div>
      </section>

      {isSuperAdmin ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Platform Forms Connected to Organizations ({platformForms.length})
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Forms created here automatically appear inside Team Admin &amp; User Collect dashboards under Capture &amp; Forms.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadPlatformForms()}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${loadingPlatformForms ? 'animate-spin' : ''}`}
                />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                onClick={() => setBuilderState({ mode: 'create' })}
                className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded bg-blue-700 hover:bg-blue-800 text-xs font-semibold text-white"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Create Field Form</span>
              </button>
            </div>
          </div>

          {platformForms.length === 0 ? (
            <div className="p-6 text-center space-y-2 text-xs text-slate-600">
              <p className="font-semibold text-slate-900 text-sm">
                No platform collection forms released yet
              </p>
              <p>
                Click <span className="font-semibold text-blue-700">Create Field Form</span> to build your first data collection form and connect it to Team Admin and User dashboards.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-medium">Form</th>
                    <th className="px-4 py-3 font-medium">Code</th>
                    <th className="px-4 py-3 font-medium">Version</th>
                    <th className="px-4 py-3 font-medium">Connected Orgs</th>
                    <th className="px-4 py-3 font-medium text-right">Records</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {platformForms.map((pf) => (
                    <tr key={pf.formCode} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{pf.title}</p>
                        <p className="text-[11px] text-slate-500">
                          {pf.fieldCount} field{pf.fieldCount === 1 ? '' : 's'}
                          {pf.hasRepeatGroups ? ' · Repeat groups' : ''}
                        </p>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {pf.formCode}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-900">
                        v{pf.currentVersionNumber}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-800">
                          {pf.totalOrganizations} organization{pf.totalOrganizations === 1 ? '' : 's'}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate max-w-[220px]">
                          {pf.deployments.map((d) => d.organizationName).join(', ')}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800">
                        {pf.totalRecords}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium ${
                            pf.status === 'ACTIVE'
                              ? 'text-emerald-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {pf.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            setBuilderState({
                              mode: 'new_version',
                              platformForm: pf,
                              schema: pf.latestSchema,
                              form: {
                                id: pf.deployments[0]?.formId ?? '',
                                organizationId:
                                  pf.deployments[0]?.organizationId ?? '',
                                formCode: pf.formCode,
                                title: pf.title,
                                description: pf.description,
                                sourceType: pf.sourceType,
                                sourceId: null,
                                externalFormId: null,
                                externalUrl: null,
                                status: pf.status,
                                currentVersionNumber: pf.currentVersionNumber,
                                latestVersionId: null,
                                allowAnonymousGps: true,
                                assignedToCurrentUser: true,
                                assignmentCount: pf.totalOrganizations,
                                recordCount: pf.totalRecords,
                                createdByUserId: null,
                                createdAt: pf.updatedAt,
                                updatedAt: pf.updatedAt,
                              },
                            })
                          }
                          className="min-h-[34px] px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                        >
                          Edit v+1
                        </button>
                        <button
                          type="button"
                          onClick={() => void openDeployModal(pf)}
                          className="min-h-[34px] px-2.5 rounded border border-blue-300 bg-blue-50 text-blue-800 hover:bg-blue-100"
                        >
                          Add Orgs
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTogglePlatformFormStatus(pf)}
                          className="min-h-[34px] px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                        >
                          {pf.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* Connected External Form Sources */}
      {sources.length > 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Connected Form Sources ({sources.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Source</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Endpoint / Project</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sources.map((src) => (
                  <tr key={src.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {src.name}
                    </td>
                    <td className="px-4 py-3 font-mono uppercase text-slate-600">
                      {src.sourceType}
                    </td>
                    <td className="px-4 py-3 text-slate-600 max-w-xs truncate">
                      {src.baseUrl || src.projectIdentifier || 'Workspace OAuth / Internal'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-medium ${
                          src.status === 'CONNECTED'
                            ? 'text-emerald-700'
                            : src.status === 'ERROR'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {src.status}
                      </span>
                      {src.lastError ? (
                        <p className="text-[11px] text-rose-600 truncate max-w-xs">
                          {src.lastError}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      {src.sourceType !== 'internal' ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleTestSource(src)}
                            className="min-h-[34px] px-2.5 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                          >
                            Test
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setImportFromSource(src);
                              setRemoteFormIdInput('');
                            }}
                            className="min-h-[34px] px-2.5 rounded bg-slate-900 text-white hover:bg-slate-800"
                          >
                            Fetch Form
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteSource(src)}
                        className="min-h-[34px] px-2 rounded border border-rose-200 text-rose-700 hover:bg-rose-50"
                        title="Remove Source"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Organization Forms Registry */}
      {!isSuperAdminNoOrg ? (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Organization Forms ({forms.length})
            </h3>
            <button
              type="button"
              onClick={() => void onReload()}
              className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 rounded border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Code</th>
                  <th className="px-4 py-3 font-medium">Form Title</th>
                  <th className="px-4 py-3 font-medium">Source</th>
                  <th className="px-4 py-3 font-medium">Version</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Records</th>
                  <th className="px-4 py-3 font-medium text-right">Download Data</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {forms.map((form) => (
                  <tr key={form.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-slate-700">
                      {form.formCode}
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{form.title}</p>
                      {form.description ? (
                        <p className="text-slate-500 truncate max-w-xs">
                          {form.description}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 font-mono uppercase text-slate-600">
                      {form.sourceType}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-900">
                      v{form.currentVersionNumber}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-medium ${
                          form.status === 'ACTIVE'
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {form.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {form.recordCount}
                    </td>
                    <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                      {canExport ? (
                        <>
                          <button
                            type="button"
                            disabled={busy || form.recordCount === 0}
                            onClick={() => void handleDownloadFormData(form, 'xlsx')}
                            title="Download Excel (.xlsx) data anytime"
                            className="min-h-[34px] inline-flex items-center gap-1 px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                          >
                            <Download className="w-3 h-3" />
                            <span>Excel</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy || form.recordCount === 0}
                            onClick={() => void handleDownloadFormData(form, 'csv')}
                            title="Download CSV data anytime"
                            className="min-h-[34px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                          >
                            CSV
                          </button>
                          <button
                            type="button"
                            disabled={busy || form.recordCount === 0}
                            onClick={() => void handleDownloadFormData(form, 'pdf')}
                            title="Download PDF report anytime"
                            className="min-h-[34px] px-2 rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                          >
                            PDF
                          </button>
                        </>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                      {form.status === 'ACTIVE' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void onOpenCollectForm(form.id)}
                            className="min-h-[34px] px-2.5 rounded bg-blue-700 text-white font-medium hover:bg-blue-800"
                          >
                            Fill
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDownloadOffline(form.id)}
                            className="min-h-[34px] px-2 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                            title="Cache form for offline use"
                          >
                            <CloudDownload className="w-3.5 h-3.5 inline" />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => void openEditNewVersion(form)}
                        className="min-h-[34px] px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                      >
                        Edit v+1
                      </button>
                      <button
                        type="button"
                        onClick={() => void openAssignmentsModal(form)}
                        className="min-h-[34px] px-2 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                        title="Assign users"
                      >
                        <Users className="w-3.5 h-3.5 inline" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void openVersionsModal(form)}
                        className="min-h-[34px] px-2 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                        title="Version history"
                      >
                        <History className="w-3.5 h-3.5 inline" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleFormStatus(form)}
                        className="min-h-[34px] px-2.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                      >
                        {form.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Builder Modal */}
      {builderState ? (
        <FormBuilderModal
          mode={builderState.mode}
          initialForm={builderState.form}
          initialSchema={builderState.schema}
          releaseSummaryNote={
            builderState.platformForm
              ? `Publishing this update will push v${builderState.platformForm.currentVersionNumber + 1} to all ${builderState.platformForm.totalOrganizations} connected organization(s).`
              : null
          }
          onClose={() => setBuilderState(null)}
          onReleaseToOrgs={
            effectiveRole === 'super_admin' && builderState.mode === 'create'
              ? async (payload) => {
                  const res = await apiClient.post<{
                    totalOrganizations: number;
                    released: CollectFormReleaseResultItem[];
                  }>('/collect/admin/release-form', {
                    formCode: payload.formCode,
                    title: payload.title,
                    description: payload.description,
                    schema: payload.schema,
                    versionLabel: payload.versionLabel,
                    changelog: payload.changelog,
                    assignToAllOrgUsers: payload.assignToAllOrgUsers,
                    targetOrganizationIds: payload.targetOrganizationIds,
                  });
                  const orgNames = res.data.released
                    .map((r) => r.organizationName)
                    .join(', ');
                  setNotice(
                    `Released "${payload.title}" to ${res.data.totalOrganizations} organization(s): ${orgNames}.`,
                  );
                  setBuilderState(null);
                  await Promise.all([
                    loadPlatformForms(),
                    activeOrganizationId ? onReload() : Promise.resolve(),
                  ]);
                }
              : undefined
          }
          onSave={async (payload) => {
            if (builderState.mode === 'new_version' && builderState.platformForm) {
              const res = await apiClient.post<{
                totalOrganizations: number;
              }>(
                `/collect/admin/forms/${encodeURIComponent(builderState.platformForm.formCode)}/version`,
                {
                  title: payload.title,
                  description: payload.description,
                  schema: payload.schema,
                  versionLabel: payload.versionLabel,
                  changelog: payload.changelog,
                },
              );
              setNotice(
                `Published ${payload.versionLabel} of "${payload.title}" to ${res.data.totalOrganizations} connected organization(s).`,
              );
            } else if (builderState.mode === 'new_version' && builderState.form) {
              await apiClient.post(
                `/collect/forms/${builderState.form.id}/versions`,
                {
                  title: payload.title,
                  description: payload.description,
                  schema: payload.schema,
                  versionLabel: payload.versionLabel,
                  changelog: payload.changelog,
                },
              );
              setNotice(`Published new version (${payload.versionLabel}) for "${payload.title}".`);
            } else {
              await apiClient.post('/collect/forms', {
                formCode: payload.formCode,
                title: payload.title,
                description: payload.description,
                schema: payload.schema,
                versionLabel: payload.versionLabel,
                changelog: payload.changelog,
                assignToAllOrgUsers: payload.assignToAllOrgUsers,
              });
              setNotice(`Created and published "${payload.title}".`);
            }
            setBuilderState(null);
            await Promise.all([loadPlatformForms(), onReload()]);
          }}
        />
      ) : null}

      {/* Connect Existing Platform Form to More Organizations Modal */}
      {deployModalForm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={(e) => void handleConfirmDeployMoreOrgs(e)}
            className="m2-blue-card w-full max-w-lg rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl"
          >
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Connect &ldquo;{deployModalForm.title}&rdquo; to Organizations
              </h3>
              <button
                type="button"
                onClick={() => setDeployModalForm(null)}
                aria-label="Close deploy modal"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              {deployTargetOrgs.length === 0 ? (
                <p className="text-slate-600">
                  This form is already connected to every active organization.
                </p>
              ) : (
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {deployTargetOrgs.map((org) => {
                    const checked = deploySelectedOrgIds.includes(org.id);
                    return (
                      <label
                        key={org.id}
                        className="flex items-center gap-2.5 p-2.5 rounded-lg border border-slate-200 cursor-pointer hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setDeploySelectedOrgIds((prev) =>
                              e.target.checked
                                ? [...prev, org.id]
                                : prev.filter((id) => id !== org.id),
                            )
                          }
                          className="w-4 h-4 rounded border-slate-300"
                        />
                        <span className="font-semibold text-slate-900">
                          {org.name}
                        </span>
                        <span className="font-mono text-slate-500 ml-auto">
                          {org.orgUid || org.code}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeployModalForm(null)}
                  className="min-h-[38px] px-4 rounded-lg border border-slate-300 font-medium text-slate-700"
                >
                  Cancel
                </button>
                {deployTargetOrgs.length > 0 ? (
                  <button
                    type="submit"
                    disabled={busy || deploySelectedOrgIds.length === 0}
                    className="min-h-[38px] px-4 rounded-lg bg-blue-700 text-white font-semibold hover:bg-blue-800 disabled:opacity-50"
                  >
                    {busy
                      ? 'Connecting...'
                      : `Connect to ${deploySelectedOrgIds.length} Org${deploySelectedOrgIds.length === 1 ? '' : 's'}`}
                  </button>
                ) : null}
              </div>
            </div>
          </form>
        </div>
      ) : null}

      {/* Connect Source Modal */}
      {showSourceModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={(e) => void handleCreateSource(e)}
            className="m2-blue-card w-full max-w-lg rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl"
          >
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Connect External Form Server
              </h3>
              <button
                type="button"
                onClick={() => setShowSourceModal(false)}
                aria-label="Close connect source dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Source Name
                </label>
                <input
                  type="text"
                  required
                  value={srcName}
                  onChange={(e) => setSrcName(e.target.value)}
                  placeholder="e.g. Country ODK Central"
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Connector Type
                </label>
                <select
                  value={srcType}
                  onChange={(e) =>
                    setSrcType(e.target.value as CollectFormSourceType)
                  }
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="odk">ODK Central</option>
                  <option value="kobo">KoboToolbox / Kobo Collect</option>
                  <option value="google_forms">Google Forms (Workspace OAuth)</option>
                </select>
              </div>

              {srcType === 'odk' || srcType === 'kobo' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Server Base URL (HTTPS)
                    </label>
                    <input
                      type="url"
                      required
                      value={srcBaseUrl}
                      onChange={(e) => setSrcBaseUrl(e.target.value)}
                      placeholder={
                        srcType === 'odk'
                          ? 'https://central.example.org'
                          : 'https://kf.kobotoolbox.org'
                      }
                      className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300"
                    />
                  </div>
                  {srcType === 'odk' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        ODK Project ID
                      </label>
                      <input
                        type="text"
                        required
                        value={srcProjectId}
                        onChange={(e) => setSrcProjectId(e.target.value)}
                        placeholder="e.g. 1"
                        className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 font-mono text-xs"
                      />
                    </div>
                  ) : null}
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Authentication Type
                    </label>
                    <select
                      value={srcAuthType}
                      onChange={(e) =>
                        setSrcAuthType(
                          e.target.value as 'none' | 'bearer_token' | 'basic',
                        )
                      }
                      className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
                    >
                      <option value="bearer_token">API Token / Bearer Token</option>
                      <option value="basic">Basic Auth (Email / Password)</option>
                      <option value="none">None (Public Endpoint)</option>
                    </select>
                  </div>
                  {srcAuthType === 'bearer_token' ? (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        API Token (encrypted at rest)
                      </label>
                      <input
                        type="password"
                        required
                        value={srcToken}
                        onChange={(e) => setSrcToken(e.target.value)}
                        className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 font-mono text-xs"
                      />
                    </div>
                  ) : srcAuthType === 'basic' ? (
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={srcUsername}
                        onChange={(e) => setSrcUsername(e.target.value)}
                        placeholder="Username / Email"
                        className="min-h-[40px] px-3 rounded-lg border border-slate-300"
                      />
                      <input
                        type="password"
                        required
                        value={srcPassword}
                        onChange={(e) => setSrcPassword(e.target.value)}
                        placeholder="Password"
                        className="min-h-[40px] px-3 rounded-lg border border-slate-300"
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                  {googleFormsAccessToken
                    ? `Signed in with Google Forms (${googleFormsConnectedEmail ?? 'authorized'}). Ready to verify and fetch forms.`
                    : 'Sign in with Google Forms first (top bar), or use Import Schema → Google Forms JSON fallback if offline.'}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSourceModal(false)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800 disabled:opacity-60"
              >
                {busy ? 'Testing...' : 'Save & Test Connection'}
              </button>
            </div>
            </div>
          </form>
        </div>
      ) : null}

      {/* Fetch Form From Connected Source Modal */}
      {importFromSource ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={(e) => void handleImportFromConnectedSource(e)}
            className="m2-blue-card w-full max-w-md rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl"
          >
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Fetch Form from {importFromSource.name}
              </h3>
              <button
                type="button"
                onClick={() => setImportFromSource(null)}
                aria-label="Close fetch form dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">

            {remoteFormsList.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-slate-600">
                  Detected remote forms:
                </p>
                <div className="max-h-36 overflow-y-auto space-y-1 border border-slate-200 rounded-lg p-2">
                  {remoteFormsList.map((rf) => (
                    <button
                      key={rf.externalFormId}
                      type="button"
                      onClick={() => setRemoteFormIdInput(rf.externalFormId)}
                      className="w-full text-left px-2 py-1.5 rounded text-xs hover:bg-blue-50 flex justify-between gap-2"
                    >
                      <span className="font-medium text-slate-800 truncate">
                        {rf.title}
                      </span>
                      <span className="font-mono text-slate-500">
                        {rf.externalFormId}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {importFromSource.sourceType === 'google_forms'
                  ? 'Google Form ID or URL'
                  : importFromSource.sourceType === 'odk'
                    ? 'ODK xmlFormId'
                    : 'Kobo Asset UID'}
              </label>
              <input
                type="text"
                required
                value={remoteFormIdInput}
                onChange={(e) => setRemoteFormIdInput(e.target.value)}
                placeholder="Enter external form ID or paste URL"
                className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 font-mono text-xs"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportFromSource(null)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800"
              >
                {busy ? 'Importing...' : 'Import Form'}
              </button>
            </div>
            </div>
          </form>
        </div>
      ) : null}

      {/* Schema File / JSON Import Modal */}
      {showSchemaImportModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={(e) => void handleSchemaFileImport(e)}
            className="m2-blue-card w-full max-w-lg rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl"
          >
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Import Form Schema (XLSForm / XML / JSON)
              </h3>
              <button
                type="button"
                onClick={() => setShowSchemaImportModal(false)}
                aria-label="Close schema import dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">

            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Schema Format
                </label>
                <select
                  value={importFormat}
                  onChange={(e) =>
                    setImportFormat(
                      e.target.value as
                        | 'xlsform_xlsx'
                        | 'odk_xml'
                        | 'google_forms_json'
                        | 'kobo_json',
                    )
                  }
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white"
                >
                  <option value="xlsform_xlsx">XLSForm Workbook (.xlsx)</option>
                  <option value="odk_xml">ODK XForm (.xml)</option>
                  <option value="google_forms_json">Google Forms JSON Export</option>
                  <option value="kobo_json">KoboToolbox Asset JSON</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Title Override (optional)
                </label>
                <input
                  type="text"
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  className="w-full min-h-[40px] px-3 rounded-lg border border-slate-300"
                />
              </div>

              {importFormat === 'xlsform_xlsx' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Select XLSForm (.xlsx with survey/choices sheets)
                  </label>
                  <input
                    type="file"
                    accept=".xlsx"
                    required
                    onChange={(e) =>
                      setImportXlsxFile(e.target.files?.[0] ?? null)
                    }
                    className="w-full text-xs text-slate-700"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Paste {importFormat.toUpperCase()} Payload
                  </label>
                  <textarea
                    rows={7}
                    required
                    value={importRawText}
                    onChange={(e) => setImportRawText(e.target.value)}
                    placeholder="Paste XML or JSON form definition here..."
                    className="w-full p-2.5 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSchemaImportModal(false)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold hover:bg-blue-800"
              >
                {busy ? 'Importing...' : 'Import & Publish'}
              </button>
            </div>
            </div>
          </form>
        </div>
      ) : null}

      {/* Assignments Modal */}
      {assignModalForm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={(e) => void handleSaveAssignments(e)}
            className="m2-blue-card w-full max-w-md rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl"
          >
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Assign Users — {assignModalForm.title}
              </h3>
              <button
                type="button"
                onClick={() => setAssignModalForm(null)}
                aria-label="Close assign users dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">

            <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <input
                type="checkbox"
                checked={assignAllUsers}
                onChange={(e) => setAssignAllUsers(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300"
              />
              <span>Assign to all active organization members</span>
            </label>

            {!assignAllUsers ? (
              <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {orgMembers.map((m) => {
                  const checked = selectedUserIds.includes(m.userId);
                  return (
                    <label
                      key={m.userId}
                      className="flex items-center gap-3 px-3 py-2 text-xs cursor-pointer hover:bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedUserIds((prev) =>
                            e.target.checked
                              ? [...prev, m.userId]
                              : prev.filter((id) => id !== m.userId),
                          )
                        }
                        className="w-4 h-4 rounded border-slate-300"
                      />
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 truncate">
                          {m.displayName || m.email}
                        </p>
                        <p className="text-slate-500 truncate">{m.email}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            ) : null}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAssignModalForm(null)}
                className="min-h-[40px] px-4 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[40px] px-4 rounded-lg bg-blue-700 text-white text-xs font-semibold"
              >
                Save Assignments
              </button>
            </div>
            </div>
          </form>
        </div>
      ) : null}

      {/* Version History Modal */}
      {versionsModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="m2-blue-card w-full max-w-lg rounded-xl bg-white border-[1.5px] overflow-hidden shadow-xl">
            <div className="m2-gradient-section-header px-6 py-4 flex items-center justify-between">
              <h3 className="text-base font-bold">
                Version History — {versionsModal.form.title}
              </h3>
              <button
                type="button"
                onClick={() => setVersionsModal(null)}
                aria-label="Close version history dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
            <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto text-xs">
              {versionsModal.versions.map((ver) => (
                <li key={ver.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-semibold text-slate-900">
                      v{ver.versionNumber} ({ver.versionLabel})
                    </span>
                    <span className="text-slate-500">
                      {new Date(ver.publishedAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-slate-600">
                    {ver.fieldCount} fields
                    {ver.hasRepeatGroups ? ' · includes repeat groups' : ''}
                    {ver.changelog ? ` · ${ver.changelog}` : ''}
                  </p>
                </li>
              ))}
            </ul>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
