import {
  Calculator,
  Camera,
  CheckCircle2,
  MapPin,
  Paperclip,
  Plus,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  evaluateCollectCondition,
  flattenSchemaQuestions,
  recomputeCollectSchemaAnswers,
  validateCollectSubmissionPayload,
} from '../../../shared/collect/formEngine.ts';
import type {
  CollectAttachmentRef,
  CollectCachedFormVersion,
  CollectFieldValidationError,
  CollectFormNode,
  CollectGpsCoordinate,
  CollectLocalDraft,
  CollectQuestionNode,
  CollectRepeatEntryInput,
  CollectRepeatGroupNode,
} from '../../../shared/types/collect.ts';
import {
  createStagedAttachment,
} from '../../lib/collectAttachmentHelpers.ts';

function generateEntryKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rep_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function findFieldError(
  errors: readonly CollectFieldValidationError[],
  fullPath: string,
  repeatEntryKey: string | null,
): string | null {
  const hit = errors.find(
    (e) =>
      e.path === fullPath && (e.repeatEntryKey ?? null) === (repeatEntryKey ?? null),
  );
  return hit ? hit.message : null;
}

export function CollectFormRenderer({
  cachedForm,
  initialDraft,
  organizationId,
  userId,
  onSaveDraft,
  onQueueAndSync,
  onCancel,
}: {
  cachedForm: CollectCachedFormVersion;
  initialDraft: CollectLocalDraft;
  organizationId: string;
  userId: string;
  onSaveDraft: (draft: CollectLocalDraft) => Promise<void>;
  onQueueAndSync: (draft: CollectLocalDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(initialDraft.title);
  const [initialComputed] = useState(() =>
    recomputeCollectSchemaAnswers({
      schema: cachedForm.schema,
      rootAnswers: initialDraft.rootAnswers,
      repeatEntries: initialDraft.repeatEntries,
    }),
  );
  const [rootAnswers, setRootAnswers] = useState<Record<string, unknown>>(
    initialComputed.rootAnswers,
  );
  const [repeatEntries, setRepeatEntries] = useState<CollectRepeatEntryInput[]>(
    initialComputed.repeatEntries.map((r) => ({ ...r })),
  );
  const [attachments, setAttachments] = useState<CollectAttachmentRef[]>([
    ...initialDraft.attachments,
  ]);
  const [gps, setGps] = useState<CollectGpsCoordinate>(initialDraft.gps);
  const [gpsBusy, setGpsBusy] = useState(false);

  const [validationErrors, setValidationErrors] = useState<
    CollectFieldValidationError[]
  >([]);
  const [saving, setSaving] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    return () => {
      Object.values(previewUrls).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [previewUrls]);

  // Auto-populate device submission_date and submission_time fields once on mount (never server_timestamp)
  useEffect(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const localDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const localTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const rootQs = flattenSchemaQuestions(cachedForm.schema).filter(
      (f) => f.groupPath === null,
    );
    const updates: Record<string, unknown> = {};
    for (const item of rootQs) {
      const q = item.node;
      if (q.captureMode === 'manual') continue;
      if (
        q.type === 'submission_date' &&
        (rootAnswers[q.name] === undefined || rootAnswers[q.name] === '')
      ) {
        updates[q.name] = localDate;
      } else if (
        q.type === 'submission_time' &&
        (rootAnswers[q.name] === undefined || rootAnswers[q.name] === '')
      ) {
        updates[q.name] = localTime;
      }
    }
    if (Object.keys(updates).length > 0) {
      setRootAnswers((prev) => ({ ...prev, ...updates }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cachedForm.formVersionId]);

  const buildDraftPayload = (
    syncState: CollectLocalDraft['syncState'],
    overrideComputed?: {
      rootAnswers: Record<string, unknown>;
      repeatEntries: CollectRepeatEntryInput[];
    },
  ): CollectLocalDraft => {
    const computed =
      overrideComputed ??
      recomputeCollectSchemaAnswers({
        schema: cachedForm.schema,
        rootAnswers,
        repeatEntries,
      });
    return {
      ...initialDraft,
      organizationId,
      userId,
      formId: cachedForm.formId,
      formCode: cachedForm.formCode,
      formTitle: cachedForm.title,
      formVersionId: cachedForm.formVersionId,
      formVersionNumber: cachedForm.versionNumber,
      title: title.trim() || `${cachedForm.title} Entry`,
      rootAnswers: computed.rootAnswers,
      repeatEntries: computed.repeatEntries,
      attachments,
      gps,
      syncState,
      updatedAt: new Date().toISOString(),
    };
  };

  const handleSaveDraftClick = async () => {
    setSaving(true);
    setStatusNote(null);
    try {
      const computed = recomputeCollectSchemaAnswers({
        schema: cachedForm.schema,
        rootAnswers,
        repeatEntries,
      });
      setRootAnswers(computed.rootAnswers);
      setRepeatEntries(computed.repeatEntries);

      const result = validateCollectSubmissionPayload({
        schema: cachedForm.schema,
        rootAnswers: computed.rootAnswers,
        repeatEntries: computed.repeatEntries,
        attachments,
        gps,
      });
      setValidationErrors(result.errors);
      await onSaveDraft(buildDraftPayload('DRAFT', computed));
      setStatusNote(
        result.valid
          ? 'Draft saved safely in offline device storage.'
          : 'Draft saved locally. Complete highlighted required fields before final submit.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleQueueSyncClick = async () => {
    const computed = recomputeCollectSchemaAnswers({
      schema: cachedForm.schema,
      rootAnswers,
      repeatEntries,
    });
    setRootAnswers(computed.rootAnswers);
    setRepeatEntries(computed.repeatEntries);

    const result = validateCollectSubmissionPayload({
      schema: cachedForm.schema,
      rootAnswers: computed.rootAnswers,
      repeatEntries: computed.repeatEntries,
      attachments,
      gps,
    });
    setValidationErrors(result.errors);
    if (!result.valid) {
      setStatusNote(
        `Please fix ${result.errors.length} validation issue(s) before submitting.`,
      );
      return;
    }

    setSaving(true);
    setStatusNote(null);
    try {
      await onQueueAndSync(buildDraftPayload('PENDING', computed));
    } finally {
      setSaving(false);
    }
  };

  const applyGpsToCompanionFields = (coord: CollectGpsCoordinate) => {
    const rootQs = flattenSchemaQuestions(cachedForm.schema).filter(
      (f) => f.groupPath === null,
    );
    const updates: Record<string, unknown> = {};
    for (const { node } of rootQs) {
      if (node.type === 'latitude' && coord.latitude !== null) {
        updates[node.name] = coord.latitude;
      } else if (node.type === 'longitude' && coord.longitude !== null) {
        updates[node.name] = coord.longitude;
      } else if (
        node.type === 'location_accuracy' &&
        coord.accuracyMeters !== null
      ) {
        updates[node.name] = coord.accuracyMeters;
      }
    }
    if (Object.keys(updates).length > 0) {
      setRootAnswers((prev) => ({ ...prev, ...updates }));
    }
  };

  const handleCaptureGps = (onResult?: (coord: CollectGpsCoordinate) => void) => {
    const timezone =
      typeof Intl !== 'undefined'
        ? Intl.DateTimeFormat().resolvedOptions().timeZone ?? null
        : null;

    if (
      typeof navigator === 'undefined' ||
      !('geolocation' in navigator)
    ) {
      const next: CollectGpsCoordinate = {
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        status: 'unavailable',
        capturedAt: new Date().toISOString(),
        timezone,
      };
      setGps(next);
      onResult?.(next);
      return;
    }

    setGpsBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next: CollectGpsCoordinate = {
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracyMeters: Math.round(pos.coords.accuracy),
          status: 'captured',
          capturedAt: new Date().toISOString(),
          timezone,
        };
        setGps(next);
        applyGpsToCompanionFields(next);
        onResult?.(next);
        setGpsBusy(false);
      },
      (err) => {
        const next: CollectGpsCoordinate = {
          latitude: null,
          longitude: null,
          accuracyMeters: null,
          status: err.code === 1 ? 'denied' : 'unavailable',
          capturedAt: new Date().toISOString(),
          timezone,
        };
        setGps(next);
        onResult?.(next);
        setGpsBusy(false);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const handleFilePicked = async (input: {
    file: File;
    fullPath: string;
    repeatEntryKey: string | null;
    updateAnswer: (val: string) => void;
  }) => {
    const stagedRef = await createStagedAttachment({
      localDraftId: initialDraft.localId,
      organizationId,
      fieldPath: input.fullPath,
      repeatEntryKey: input.repeatEntryKey,
      file: input.file,
    });

    setAttachments((prev) => [
      ...prev.filter(
        (a) =>
          !(
            a.fieldPath === input.fullPath &&
            (a.repeatEntryKey ?? null) === (input.repeatEntryKey ?? null)
          ),
      ),
      stagedRef,
    ]);
    input.updateAnswer(input.file.name);

    if (input.file.type.startsWith('image/')) {
      const url = URL.createObjectURL(input.file);
      setPreviewUrls((prev) => ({ ...prev, [stagedRef.attachmentKey]: url }));
    }
  };

  const addRepeatEntry = (
    groupNode: CollectRepeatGroupNode,
    groupPath: string,
    parentEntryKey: string | null,
    depth: number,
  ) => {
    const siblings = repeatEntries.filter(
      (e) =>
        e.groupPath === groupPath &&
        (e.parentEntryKey ?? null) === (parentEntryKey ?? null),
    );
    if (groupNode.maxRepeat && siblings.length >= groupNode.maxRepeat) {
      return;
    }

    const nextEntry: CollectRepeatEntryInput = {
      entryKey: generateEntryKey(),
      parentEntryKey,
      groupPath,
      groupLabel: groupNode.label,
      repeatIndex: siblings.length,
      depth,
      answers: {},
    };
    setRepeatEntries((prev) => [...prev, nextEntry]);
  };

  const removeRepeatEntryTree = (entryKeyToRemove: string) => {
    setRepeatEntries((prev) => {
      const toRemove = new Set<string>([entryKeyToRemove]);
      let added = true;
      while (added) {
        added = false;
        for (const item of prev) {
          if (item.parentEntryKey && toRemove.has(item.parentEntryKey) && !toRemove.has(item.entryKey)) {
            toRemove.add(item.entryKey);
            added = true;
          }
        }
      }
      setAttachments((attPrev) =>
        attPrev.filter((a) => !a.repeatEntryKey || !toRemove.has(a.repeatEntryKey)),
      );
      return prev.filter((e) => !toRemove.has(e.entryKey));
    });
  };

  const updateRootAnswer = (fieldName: string, value: unknown) => {
    const nextRoot = { ...rootAnswers, [fieldName]: value };
    const computed = recomputeCollectSchemaAnswers({
      schema: cachedForm.schema,
      rootAnswers: nextRoot,
      repeatEntries,
    });
    setRootAnswers(computed.rootAnswers);
    setRepeatEntries(computed.repeatEntries);
  };

  const updateRepeatAnswer = (
    entryKey: string,
    fieldName: string,
    value: unknown,
  ) => {
    const nextRepeats = repeatEntries.map((entry) =>
      entry.entryKey === entryKey
        ? {
            ...entry,
            answers: { ...entry.answers, [fieldName]: value },
          }
        : entry,
    );
    const computed = recomputeCollectSchemaAnswers({
      schema: cachedForm.schema,
      rootAnswers,
      repeatEntries: nextRepeats,
    });
    setRootAnswers(computed.rootAnswers);
    setRepeatEntries(computed.repeatEntries);
  };

  const renderQuestion = (
    q: CollectQuestionNode,
    scopeAnswers: Record<string, unknown>,
    setAnswer: (fieldName: string, val: unknown) => void,
    instancePrefix: string,
    repeatEntryKey: string | null,
  ) => {
    const fullPath = instancePrefix ? `${instancePrefix}.${q.name}` : q.name;
    const errMsg = findFieldError(validationErrors, fullPath, repeatEntryKey);
    const val = scopeAnswers[q.name];
    const inputId = `field-${fullPath}-${repeatEntryKey ?? 'root'}`;

    const linkedAtt = attachments.find(
      (a) =>
        a.fieldPath === fullPath &&
        (a.repeatEntryKey ?? null) === (repeatEntryKey ?? null),
    );

    if (q.hidden) {
      return null;
    }

    return (
      <div
        key={`${q.id}-${repeatEntryKey ?? 'root'}`}
        className="space-y-1.5"
      >
        <label
          htmlFor={inputId}
          className="block text-sm font-medium text-slate-800"
        >
          {q.questionNumber ? (
            <span className="inline-flex items-center font-mono text-[11px] font-bold text-blue-800 bg-blue-50 border border-blue-200 rounded px-1.5 py-0.5 mr-2 align-middle">
              Q{q.questionNumber}
            </span>
          ) : null}
          <span>{q.label}</span>
          {q.validation?.required ? (
            <span className="text-rose-600 ml-1" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
        {q.hint ? <p className="text-xs text-slate-500">{q.hint}</p> : null}

        {q.type === 'textarea' ? (
          <textarea
            id={inputId}
            rows={3}
            value={String(val ?? '')}
            onChange={(e) => setAnswer(q.name, e.target.value)}
            className="w-full p-3 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
          />
        ) : q.type === 'select_one' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(q.options ?? []).map((opt) => {
              const checked = String(val ?? '') === opt.value;
              return (
                <label
                  key={opt.value}
                  className={`min-h-[44px] px-3 py-2 rounded-lg border text-sm flex items-center gap-2.5 cursor-pointer transition-colors ${
                    checked
                      ? 'border-blue-600 bg-blue-50 text-blue-900 font-medium'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name={inputId}
                    value={opt.value}
                    checked={checked}
                    onChange={() => setAnswer(q.name, opt.value)}
                    className="w-4 h-4 text-blue-700"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        ) : q.type === 'select_multiple' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(q.options ?? []).map((opt) => {
              const selectedArr = Array.isArray(val)
                ? val.map(String)
                : typeof val === 'string' && val
                  ? val.split(',').map((s) => s.trim())
                  : [];
              const checked = selectedArr.includes(opt.value);
              return (
                <label
                  key={opt.value}
                  className={`min-h-[44px] px-3 py-2 rounded-lg border text-sm flex items-center gap-2.5 cursor-pointer transition-colors ${
                    checked
                      ? 'border-blue-600 bg-blue-50 text-blue-900 font-medium'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...selectedArr, opt.value]
                        : selectedArr.filter((v) => v !== opt.value);
                      setAnswer(q.name, next);
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-blue-700"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        ) : q.type === 'select_list' ? (
          <select
            id={inputId}
            value={String(val ?? '')}
            onChange={(e) => setAnswer(q.name, e.target.value)}
            className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
          >
            <option value="">Select an option...</option>
            {(q.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        ) : q.type === 'image' || q.type === 'file' ? (
          <div className="border border-dashed border-slate-300 rounded-lg p-3.5 bg-slate-50 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={inputId}
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                {q.type === 'image' ? (
                  <Camera className="w-4 h-4 text-slate-600" />
                ) : (
                  <Paperclip className="w-4 h-4 text-slate-600" />
                )}
                <span>
                  {linkedAtt ? 'Replace File' : q.type === 'image' ? 'Capture / Choose Image' : 'Choose Attachment'}
                </span>
              </label>
              <input
                id={inputId}
                type="file"
                accept={q.type === 'image' ? 'image/*' : undefined}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleFilePicked({
                      file,
                      fullPath,
                      repeatEntryKey,
                      updateAnswer: (nameVal) => setAnswer(q.name, nameVal),
                    });
                  }
                }}
                className="sr-only"
              />
              {linkedAtt ? (
                <div className="text-xs text-slate-700 font-mono tabular-nums">
                  {linkedAtt.fileName} ({Math.round(linkedAtt.sizeBytes / 1024)} KB ·{' '}
                  {linkedAtt.uploadStatus === 'UPLOADED'
                    ? 'Uploaded'
                    : 'Staged Offline'}
                  )
                </div>
              ) : null}
            </div>
            {linkedAtt && previewUrls[linkedAtt.attachmentKey] ? (
              <img
                src={previewUrls[linkedAtt.attachmentKey]}
                alt={linkedAtt.fileName}
                className="max-h-36 rounded-lg border border-slate-200 object-cover"
              />
            ) : null}
          </div>
        ) : q.type === 'gps' ? (
          <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50 space-y-3">
            <p className="text-xs text-slate-700 leading-relaxed">
              {q.consentReason?.trim() ||
                'Location is requested once when you press Capture to verify the collection point. No background tracking is performed.'}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={gpsBusy}
                onClick={() =>
                  handleCaptureGps((coord) => {
                    setAnswer(q.name, coord);
                  })
                }
                className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-60"
              >
                <MapPin className="w-4 h-4" />
                <span>
                  {gpsBusy
                    ? 'Acquiring GPS...'
                    : gps.status === 'denied' || gps.status === 'unavailable'
                      ? 'Retry GPS Location'
                      : 'Allow & Capture GPS Location'}
                </span>
              </button>
              <span className="text-xs font-mono text-slate-600">
                Status: {gps.status}
                {gps.accuracyMeters !== null ? ` (±${gps.accuracyMeters}m)` : ''}
              </span>
            </div>

            {gps.status === 'denied' ? (
              <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {q.validation?.required
                  ? 'Location permission was denied. This field is required — enable location permission in your browser/device settings and press Retry.'
                  : 'Location permission was denied. No coordinates were recorded, and you can continue submitting this optional-location form.'}
              </p>
            ) : gps.status === 'unavailable' ? (
              <p className="text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2">
                GPS is unavailable right now. Move near an open window or retry
                {q.validation?.required ? ' before submitting.' : ', or continue without GPS.'}
              </p>
            ) : null}

            {gps.capturedAt ? (
              <p className="text-[11px] font-mono text-slate-500">
                Device capture: {gps.capturedAt}
                {gps.timezone ? ` · ${gps.timezone}` : ''}
              </p>
            ) : null}

            {q.captureMode === 'manual' ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div>
                  <label className="block text-slate-600 mb-1">Latitude</label>
                  <input
                    type="number"
                    step="any"
                    value={gps.latitude ?? ''}
                    onChange={(e) => {
                      const nextGps: CollectGpsCoordinate = {
                        ...gps,
                        latitude:
                          e.target.value === '' ? null : Number(e.target.value),
                        status: e.target.value === '' ? 'none' : 'manual',
                      };
                      setGps(nextGps);
                      applyGpsToCompanionFields(nextGps);
                      setAnswer(q.name, nextGps);
                    }}
                    placeholder="-90 to 90"
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Longitude</label>
                  <input
                    type="number"
                    step="any"
                    value={gps.longitude ?? ''}
                    onChange={(e) => {
                      const nextGps: CollectGpsCoordinate = {
                        ...gps,
                        longitude:
                          e.target.value === '' ? null : Number(e.target.value),
                        status: e.target.value === '' ? 'none' : 'manual',
                      };
                      setGps(nextGps);
                      applyGpsToCompanionFields(nextGps);
                      setAnswer(q.name, nextGps);
                    }}
                    placeholder="-180 to 180"
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 mb-1">Accuracy (m)</label>
                  <input
                    type="number"
                    step="any"
                    value={gps.accuracyMeters ?? ''}
                    onChange={(e) => {
                      const nextGps: CollectGpsCoordinate = {
                        ...gps,
                        accuracyMeters:
                          e.target.value === '' ? null : Number(e.target.value),
                      };
                      setGps(nextGps);
                      applyGpsToCompanionFields(nextGps);
                      setAnswer(q.name, nextGps);
                    }}
                    placeholder="meters"
                    className="w-full min-h-[40px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs"
                  />
                </div>
              </div>
            ) : gps.latitude !== null && gps.longitude !== null ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono bg-white border border-slate-200 rounded-lg px-3 py-2">
                <div>Lat: {gps.latitude}</div>
                <div>Lng: {gps.longitude}</div>
                <div>Accuracy: ±{gps.accuracyMeters ?? '—'}m</div>
              </div>
            ) : null}
          </div>
        ) : q.type === 'server_timestamp' ? (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">
              Authoritative Server Timestamp (UTC):{' '}
            </span>
            {val ? String(val) : 'Stamped automatically by server on submission receipt'}
          </div>
        ) : q.type === 'latitude' ||
          q.type === 'longitude' ||
          q.type === 'location_accuracy' ? (
          <input
            id={inputId}
            type="number"
            step="any"
            readOnly={q.captureMode !== 'manual'}
            value={
              val !== undefined && val !== null && val !== ''
                ? String(val)
                : q.type === 'latitude'
                  ? gps.latitude ?? ''
                  : q.type === 'longitude'
                    ? gps.longitude ?? ''
                    : gps.accuracyMeters ?? ''
            }
            onChange={(e) =>
              setAnswer(
                q.name,
                e.target.value === '' ? '' : Number(e.target.value),
              )
            }
            placeholder={
              q.type === 'latitude'
                ? 'Captured from GPS (-90 to 90)'
                : q.type === 'longitude'
                  ? 'Captured from GPS (-180 to 180)'
                  : 'Captured accuracy in meters'
            }
            className={`w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono text-slate-900 ${
              q.captureMode === 'manual' ? 'bg-white' : 'bg-slate-50'
            }`}
          />
        ) : q.type === 'submission_date' || q.type === 'submission_time' ? (
          <input
            id={inputId}
            type={q.type === 'submission_date' ? 'date' : 'time'}
            readOnly={q.captureMode !== 'manual'}
            value={String(val ?? '')}
            onChange={(e) => setAnswer(q.name, e.target.value)}
            className={`w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm font-mono text-slate-900 ${
              q.captureMode === 'manual' ? 'bg-white' : 'bg-slate-50'
            }`}
          />
        ) : q.type === 'calculation' ? (() => {
          const allFormQuestions = flattenSchemaQuestions(cachedForm.schema);
          const qByName = new Map(
            allFormQuestions.map((item) => [item.node.name, item.node]),
          );
          const opSymbol =
            q.calculation?.operation === 'subtract'
              ? '−'
              : q.calculation?.operation === 'multiply'
                ? '×'
                : q.calculation?.operation === 'average'
                  ? 'avg'
                  : '+';
          const sourceLabels = (q.calculation?.sourceFieldNames ?? []).map(
            (name) => {
              const ref = qByName.get(name);
              if (!ref) return name;
              return ref.questionNumber
                ? `Q${ref.questionNumber} (${ref.label})`
                : ref.label;
            },
          );
          const formulaText =
            sourceLabels.length > 0
              ? q.calculation?.operation === 'average'
                ? `avg(${sourceLabels.join(', ')})`
                : sourceLabels.join(` ${opSymbol} `)
              : 'none';
          return (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Calculator className="w-4 h-4 text-blue-700 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-blue-800">
                    Total Result (Auto-Calculated)
                  </p>
                  <p className="text-xs text-slate-600 font-mono truncate">
                    = {formulaText}
                  </p>
                </div>
              </div>
              <span
                id={inputId}
                className="text-lg font-mono font-bold tabular-nums text-blue-900 shrink-0"
              >
                {val === null || val === undefined || val === ''
                  ? '—'
                  : String(val)}
              </span>
            </div>
          );
        })() : (
          <input
            id={inputId}
            type={
              q.type === 'number' || q.type === 'decimal'
                ? 'number'
                : q.type === 'date'
                  ? 'date'
                  : q.type === 'datetime'
                    ? 'datetime-local'
                    : 'text'
            }
            step={q.type === 'decimal' ? 'any' : q.type === 'number' ? '1' : undefined}
            value={String(val ?? '')}
            onChange={(e) =>
              setAnswer(
                q.name,
                q.type === 'number' || q.type === 'decimal'
                  ? e.target.value === ''
                    ? ''
                    : Number(e.target.value)
                  : e.target.value,
              )
            }
            className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
          />
        )}

        {errMsg ? (
          <p className="text-xs font-medium text-rose-700">{errMsg}</p>
        ) : null}
      </div>
    );
  };

  const renderNodes = (
    nodes: readonly CollectFormNode[],
    scopeAnswers: Record<string, unknown>,
    setAnswer: (fieldName: string, val: unknown) => void,
    schemaGroupPrefix: string,
    instancePrefix: string,
    parentEntryKey: string | null,
    depth: number,
  ) => {
    return nodes.map((node) => {
      if (!evaluateCollectCondition(node.condition, scopeAnswers, rootAnswers)) {
        return null;
      }

      if (node.kind === 'question') {
        return renderQuestion(
          node,
          scopeAnswers,
          setAnswer,
          instancePrefix,
          parentEntryKey,
        );
      }

      if (node.kind === 'section') {
        return (
          <fieldset
            key={`${node.id}-${parentEntryKey ?? 'root'}`}
            className="border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 bg-white"
          >
            <legend className="px-2 text-sm font-semibold text-slate-900">
              {node.label}
            </legend>
            {node.description ? (
              <p className="text-xs text-slate-500">{node.description}</p>
            ) : null}
            {renderNodes(
              node.children,
              scopeAnswers,
              setAnswer,
              schemaGroupPrefix,
              instancePrefix,
              parentEntryKey,
              depth,
            )}
          </fieldset>
        );
      }

      // Repeat Group (arbitrary nesting!)
      const nextGroupPath = schemaGroupPrefix
        ? `${schemaGroupPrefix}.${node.name}`
        : node.name;
      const entries = repeatEntries
        .filter(
          (e) =>
            e.groupPath === nextGroupPath &&
            (e.parentEntryKey ?? null) === (parentEntryKey ?? null),
        )
        .sort((a, b) => a.repeatIndex - b.repeatIndex);

      const groupErr = findFieldError(
        validationErrors,
        instancePrefix ? `${instancePrefix}.${node.name}` : node.name,
        parentEntryKey,
      );

      return (
        <div
          key={`${node.id}-${parentEntryKey ?? 'root'}`}
          className="border border-blue-200 rounded-xl p-4 space-y-3 bg-blue-50/30"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900">
                {node.label}{' '}
                <span className="font-mono text-xs font-normal text-slate-500 tabular-nums">
                  ({entries.length}
                  {node.maxRepeat ? ` / max ${node.maxRepeat}` : ''})
                </span>
              </h4>
              {node.hint ? (
                <p className="text-xs text-slate-500">{node.hint}</p>
              ) : null}
            </div>
            <button
              type="button"
              disabled={
                node.maxRepeat !== undefined && entries.length >= node.maxRepeat
              }
              onClick={() =>
                addRepeatEntry(node, nextGroupPath, parentEntryKey, depth + 1)
              }
              className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-300 bg-white text-xs font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              <span>Add {node.label}</span>
            </button>
          </div>

          {groupErr ? (
            <p className="text-xs font-medium text-rose-700">{groupErr}</p>
          ) : null}

          {entries.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              No entries added yet. Tap &ldquo;Add {node.label}&rdquo; to record an item.
            </p>
          ) : (
            <div className="space-y-3">
              {entries.map((entry, idx) => {
                const nextInstancePrefix = instancePrefix
                  ? `${instancePrefix}.${node.name}[${idx}]`
                  : `${node.name}[${idx}]`;
                return (
                  <div
                    key={entry.entryKey}
                    className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                      <span className="text-xs font-mono font-semibold text-slate-700">
                        {node.label} #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeRepeatEntryTree(entry.entryKey)}
                        className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-rose-200 text-xs font-medium text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>
                    <div className="space-y-4">
                      {renderNodes(
                        node.children,
                        entry.answers,
                        (fieldName, value) =>
                          updateRepeatAnswer(entry.entryKey, fieldName, value),
                        nextGroupPath,
                        nextInstancePrefix,
                        entry.entryKey,
                        depth + 1,
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    });
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
        <div>
          <p className="text-xs font-mono text-slate-500">
            {cachedForm.formCode} · Pinned v{cachedForm.versionNumber} (
            {cachedForm.versionLabel})
          </p>
          <h2 className="text-lg font-semibold text-slate-900">
            {cachedForm.title}
          </h2>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <X className="w-4 h-4" />
          <span>Close Form</span>
        </button>
      </div>

      <div className="p-5 sm:p-6 space-y-5">
        {statusNote ? (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{statusNote}</span>
          </div>
        ) : null}

        <div>
          <label
            htmlFor="collect-record-title"
            className="block text-sm font-medium text-slate-800 mb-1"
          >
            Record Label / Summary Title
          </label>
          <input
            id="collect-record-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white"
          />
        </div>

        <div className="space-y-4">
          {renderNodes(
            cachedForm.schema.nodes,
            rootAnswers,
            updateRootAnswer,
            '',
            '',
            null,
            0,
          )}
        </div>

        <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            Submitting sends the report to your Organization Admin and archives a copy to organization storage.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveDraftClick()}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
            >
              <Save className="w-4 h-4" />
              <span>Save Offline Draft</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleQueueSyncClick()}
              className="min-h-[44px] inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-sm font-semibold text-white disabled:opacity-60 whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              <span>Submit & Send to Admin</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
