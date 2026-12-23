import { CheckCircle2, Clock, FileText, Plus, Send } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type {
  TermsAdminMonitoringOverview,
  TermsSectionRecord,
  TermsVersionRecord,
} from '../../shared/types/tenant.ts';
import { ErrorState, LoadingState, SuccessBanner } from '../components/StateViews.tsx';
import { usePlatform } from '../context/PlatformContext.tsx';

export default function AdminTermsView() {
  const { apiClient } = usePlatform();

  const [overview, setOverview] = useState<TermsAdminMonitoringOverview | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<'monitoring' | 'editor' | 'history'>('monitoring');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Draft creation / editing state
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [versionCode, setVersionCode] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [privacyPolicyVersion, setPrivacyPolicyVersion] = useState('M2-PRIV-2026-V1');
  const [locationPolicyVersion, setLocationPolicyVersion] = useState('M2-LOC-2026-V1');
  const [isMandatory, setIsMandatory] = useState(true);
  const [sections, setSections] = useState<TermsSectionRecord[]>([]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<TermsAdminMonitoringOverview>(
        '/admin/terms/overview',
      );
      setOverview(res.data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Terms & Conditions overview.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const startNewDraftFromActive = () => {
    const base = overview?.activeVersion;
    setEditingDraftId(null);
    setVersionCode(`M2-TC-${new Date().getUTCFullYear()}-V${(overview?.versions.length ?? 1) + 1}`);
    setTitle(base?.title ?? 'M2 Report Terms & Conditions');
    setSummary(base?.summary ?? '');
    setPrivacyPolicyVersion(base?.privacyPolicyVersion ?? 'M2-PRIV-2026-V1');
    setLocationPolicyVersion(base?.locationPolicyVersion ?? 'M2-LOC-2026-V1');
    setIsMandatory(true);
    setSections(
      base?.sections
        ? base.sections.map((s, idx) => ({ ...s, order: idx + 1 }))
        : [
            {
              id: 'section-1',
              order: 1,
              heading: '1. Service Terms',
              body: 'Enter section content here.',
            },
          ],
    );
    setTab('editor');
  };

  const loadDraftIntoEditor = (ver: TermsVersionRecord) => {
    setEditingDraftId(ver.id);
    setVersionCode(ver.versionCode);
    setTitle(ver.title);
    setSummary(ver.summary ?? '');
    setPrivacyPolicyVersion(ver.privacyPolicyVersion);
    setLocationPolicyVersion(ver.locationPolicyVersion);
    setIsMandatory(ver.isMandatory);
    setSections(ver.sections.map((s, idx) => ({ ...s, order: idx + 1 })));
    setTab('editor');
  };

  const handleSaveDraft = async (e: FormEvent) => {
    e.preventDefault();
    setBusyId('save-draft');
    setError(null);
    setNotice(null);
    try {
      const normalizedSections = sections.map((s, idx) => ({
        id: s.id.trim() || `section-${idx + 1}`,
        order: idx + 1,
        heading: s.heading.trim(),
        body: s.body.trim(),
      }));

      if (editingDraftId) {
        await apiClient.patch(`/admin/terms/versions/${editingDraftId}`, {
          title: title.trim(),
          summary: summary.trim() || null,
          isMandatory,
          privacyPolicyVersion: privacyPolicyVersion.trim(),
          locationPolicyVersion: locationPolicyVersion.trim(),
          sections: normalizedSections,
        });
        setNotice(`Draft ${versionCode} updated.`);
      } else {
        await apiClient.post('/admin/terms/versions', {
          versionCode: versionCode.trim().toUpperCase(),
          title: title.trim(),
          summary: summary.trim() || null,
          isMandatory,
          privacyPolicyVersion: privacyPolicyVersion.trim(),
          locationPolicyVersion: locationPolicyVersion.trim(),
          sections: normalizedSections,
        });
        setNotice(`Draft ${versionCode.trim().toUpperCase()} created.`);
      }
      await loadOverview();
      setTab('history');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save Terms draft.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handlePublish = async (ver: TermsVersionRecord) => {
    setBusyId(ver.id);
    setError(null);
    setNotice(null);
    try {
      await apiClient.post(`/admin/terms/versions/${ver.id}/publish`, {});
      setNotice(
        `Version ${ver.versionCode} published. Team Admins will be required to review and accept the updated version before entering their dashboard.`,
      );
      await loadOverview();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to publish Terms version.',
      );
    } finally {
      setBusyId(null);
    }
  };

  if (loading && !overview) {
    return <LoadingState label="Loading Terms & Conditions management..." rows={3} />;
  }

  return (
    <div className="space-y-6">
      <header className="m2-gradient-header rounded-2xl border-[1.5px] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
            Terms &amp; Conditions Governance
          </h1>
          <p className="mt-1 text-xs sm:text-sm text-white/85">
            Manage versioned M2 legal policies, publish mandatory updates, and monitor Team Admin acceptances.
          </p>
        </div>
        <button
          type="button"
          onClick={startNewDraftFromActive}
          className="m2-tactile-btn inline-flex items-center gap-1.5 min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>New Draft Version</span>
        </button>
      </header>

      {error ? <ErrorState message={error} onRetry={() => void loadOverview()} /> : null}
      {notice ? (
        <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />
      ) : null}

      {overview ? (
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Active Published Version</p>
            <p className="mt-2 text-lg font-bold font-mono text-slate-900">
              {overview.activeVersion?.versionCode ?? 'None'}
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {overview.activeVersion?.publishedAt
                ? `Published ${new Date(overview.activeVersion.publishedAt).toLocaleDateString()}`
                : 'Not yet published'}
            </p>
          </div>
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Organizations Accepted</p>
            <p className="mt-2 text-2xl font-bold font-mono text-emerald-700 tabular-nums">
              {overview.acceptedCount}
            </p>
          </div>
          <div className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5">
            <p className="text-xs font-medium text-slate-500">Pending Acceptance</p>
            <p className="mt-2 text-2xl font-bold font-mono text-amber-700 tabular-nums">
              {overview.pendingCount}
            </p>
          </div>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {(
          [
            { id: 'monitoring', label: 'Acceptance Monitoring' },
            { id: 'history', label: 'Versions & History' },
            { id: 'editor', label: editingDraftId ? 'Edit Draft' : 'Create Draft' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.id === 'editor' && sections.length === 0) {
                startNewDraftFromActive();
              } else {
                setTab(item.id);
              }
            }}
            className={`min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg border cursor-pointer ${
              tab === item.id
                ? 'bg-blue-700 text-white border-blue-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'monitoring' && overview ? (
        <section className="m2-blue-card bg-white border-[1.5px] rounded-xl overflow-hidden">
          <div className="m2-gradient-section-header px-5 py-3.5">
            <h2 className="text-sm font-bold">
              Organization Team Admin Acceptance Status
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-semibold">Organization</th>
                  <th className="px-4 py-3 font-semibold">Team Admin</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Version Accepted</th>
                  <th className="px-4 py-3 font-semibold">Accepted At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.organizations.map((row) => (
                  <tr key={row.organizationId}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {row.organizationName}
                      <span className="block text-[11px] font-mono text-slate-500">
                        {row.orgUid ?? row.organizationCode}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      {row.teamAdminDisplayName ?? row.teamAdminEmail ?? 'Unassigned'}
                    </td>
                    <td className="px-4 py-3">
                      {row.acceptanceStatus === 'ACCEPTED' ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Accepted
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                          Pending
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700">
                      {row.acceptedVersionCode ?? '—'}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-600">
                      {row.acceptedAt
                        ? new Date(row.acceptedAt).toLocaleString()
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {tab === 'history' && overview ? (
        <section className="space-y-4">
          {overview.versions.map((ver) => (
            <div
              key={ver.id}
              className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-700" aria-hidden="true" />
                  <h3 className="text-sm font-bold text-slate-900 font-mono">
                    {ver.versionCode}
                  </h3>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-bold rounded ${
                      ver.status === 'PUBLISHED'
                        ? 'bg-emerald-100 text-emerald-900'
                        : ver.status === 'DRAFT'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {ver.status}
                  </span>
                </div>
                <p className="text-xs font-medium text-slate-700">{ver.title}</p>
                <p className="text-[11px] font-mono text-slate-500">
                  {ver.sections.length} sections · Privacy {ver.privacyPolicyVersion} · Location {ver.locationPolicyVersion}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {ver.status === 'DRAFT' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => loadDraftIntoEditor(ver)}
                      className="min-h-[38px] px-3 py-1.5 text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-50 rounded-lg cursor-pointer"
                    >
                      Edit Draft
                    </button>
                    <button
                      type="button"
                      disabled={busyId === ver.id}
                      onClick={() => void handlePublish(ver)}
                      className="m2-tactile-btn inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Publish Version</span>
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          ))}
        </section>
      ) : null}

      {tab === 'editor' ? (
        <form
          onSubmit={(e) => void handleSaveDraft(e)}
          className="m2-blue-card bg-white border-[1.5px] rounded-xl p-5 space-y-4"
        >
          <h2 className="text-sm font-bold text-slate-900">
            {editingDraftId ? `Edit Draft: ${versionCode}` : 'Create New Terms Draft'}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Version Code
              </label>
              <input
                type="text"
                required
                disabled={Boolean(editingDraftId)}
                value={versionCode}
                onChange={(e) => setVersionCode(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-slate-50 border border-slate-300 rounded-lg disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Document Title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Privacy Policy Version
              </label>
              <input
                type="text"
                required
                value={privacyPolicyVersion}
                onChange={(e) => setPrivacyPolicyVersion(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Location Policy Version
              </label>
              <input
                type="text"
                required
                value={locationPolicyVersion}
                onChange={(e) => setLocationPolicyVersion(e.target.value)}
                className="w-full min-h-[40px] px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Summary
            </label>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-800">
            <input
              type="checkbox"
              checked={isMandatory}
              onChange={(e) => setIsMandatory(e.target.checked)}
              className="h-4 w-4 accent-blue-700"
            />
            <span>Require Team Admins to review and accept this version when published</span>
          </label>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-slate-800">Sections ({sections.length})</p>
              <button
                type="button"
                onClick={() =>
                  setSections((prev) => [
                    ...prev,
                    {
                      id: `section-${prev.length + 1}`,
                      order: prev.length + 1,
                      heading: `${prev.length + 1}. New Section`,
                      body: '',
                    },
                  ])
                }
                className="px-3 py-1.5 text-xs font-semibold border border-slate-300 rounded-lg bg-white hover:bg-slate-50 cursor-pointer"
              >
                + Add Section
              </button>
            </div>
            {sections.map((sec, idx) => (
              <div
                key={sec.id + '-' + idx}
                className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2"
              >
                <input
                  type="text"
                  required
                  value={sec.heading}
                  onChange={(e) =>
                    setSections((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, heading: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Section heading"
                  className="w-full px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg"
                />
                <textarea
                  rows={3}
                  required
                  value={sec.body}
                  onChange={(e) =>
                    setSections((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, body: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Section content..."
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setTab('history')}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg bg-white cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyId === 'save-draft'}
              className="m2-tactile-btn min-h-[40px] px-5 py-2 text-xs font-bold rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {busyId === 'save-draft' ? 'Saving...' : 'Save Draft'}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
