import { ChevronDown, ChevronUp, Plus, Trash2, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type {
  CollectChoiceOption,
  CollectConditionOperator,
  CollectConditionRule,
  CollectFieldType,
  CollectFormNode,
  CollectFormRecord,
  CollectFormSchema,
  CollectQuestionNode,
  CollectRepeatGroupNode,
  CollectSectionNode,
} from '../../../shared/types/collect.ts';
import { ErrorState } from '../StateViews.tsx';

const FIELD_TYPES: Array<{ value: CollectFieldType; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'textarea', label: 'Long Text' },
  { value: 'number', label: 'Whole Number' },
  { value: 'decimal', label: 'Decimal Number' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date & Time' },
  { value: 'select_one', label: 'Single Choice' },
  { value: 'select_multiple', label: 'Multiple Choice' },
  { value: 'select_list', label: 'Select Dropdown' },
  { value: 'image', label: 'Image Upload' },
  { value: 'file', label: 'File Attachment' },
  { value: 'gps', label: 'GPS Location' },
];

const CONDITION_OPERATORS: Array<{
  value: CollectConditionOperator;
  label: string;
}> = [
  { value: 'eq', label: 'Equals' },
  { value: 'neq', label: 'Does not equal' },
  { value: 'in', label: 'Is in comma-separated list' },
  { value: 'contains', label: 'Contains' },
  { value: 'gt', label: 'Greater than' },
  { value: 'lt', label: 'Less than' },
  { value: 'not_empty', label: 'Is answered' },
  { value: 'is_empty', label: 'Is empty' },
];

function slugifyName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || `field_${Date.now().toString(36)}`;
}

function makeNodeId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultQuestion(index: number): CollectQuestionNode {
  return {
    kind: 'question',
    id: makeNodeId('q'),
    name: `question_${index}`,
    label: `Question ${index}`,
    type: 'text',
    validation: { required: false },
    condition: null,
  };
}

function isChoiceType(t: CollectFieldType): boolean {
  return t === 'select_one' || t === 'select_multiple' || t === 'select_list';
}

function NodeEditor({
  node,
  depth,
  onChange,
  onDelete,
  onMove,
  canMoveUp,
  canMoveDown,
}: {
  node: CollectFormNode;
  depth: number;
  onChange: (next: CollectFormNode) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const [expanded, setExpanded] = useState(true);

  if (node.kind === 'question') {
    const cond = node.condition;
    const optionsText = (node.options ?? [])
      .map((o) => `${o.value}|${o.label}`)
      .join('\n');

    return (
      <div className="border border-slate-200 rounded-lg bg-white p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-mono text-slate-500">Question</span>
            <span className="text-sm font-semibold text-slate-900 truncate">
              {node.label || node.name}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onMove(-1)}
              disabled={!canMoveUp}
              aria-label="Move question up"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 text-slate-600 disabled:opacity-40"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onMove(1)}
              disabled={!canMoveDown}
              aria-label="Move question down"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 text-slate-600 disabled:opacity-40"
            >
              <ChevronDown className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="min-h-[34px] px-2.5 text-xs font-medium rounded border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              {expanded ? 'Collapse' : 'Edit'}
            </button>
            <button
              type="button"
              onClick={onDelete}
              aria-label="Remove question"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-rose-200 text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {expanded ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-xs">
            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Label
              </label>
              <input
                type="text"
                value={node.label}
                onChange={(e) => {
                  const label = e.target.value;
                  onChange({
                    ...node,
                    label,
                    name:
                      node.name.startsWith('question_') || !node.name
                        ? slugifyName(label)
                        : node.name,
                  });
                }}
                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Field Key
              </label>
              <input
                type="text"
                value={node.name}
                onChange={(e) =>
                  onChange({ ...node, name: slugifyName(e.target.value) })
                }
                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Field Type
              </label>
              <select
                value={node.type}
                onChange={(e) => {
                  const nextType = e.target.value as CollectFieldType;
                  onChange({
                    ...node,
                    type: nextType,
                    options:
                      isChoiceType(nextType) &&
                      (!node.options || node.options.length === 0)
                        ? [
                            { value: 'yes', label: 'Yes' },
                            { value: 'no', label: 'No' },
                          ]
                        : node.options,
                  });
                }}
                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900 bg-white"
              >
                {FIELD_TYPES.map((ft) => (
                  <option key={ft.value} value={ft.value}>
                    {ft.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-medium text-slate-600 mb-1">
                Hint (optional)
              </label>
              <input
                type="text"
                value={node.hint ?? ''}
                onChange={(e) =>
                  onChange({ ...node, hint: e.target.value || undefined })
                }
                placeholder="Helper guidance for field enumerators"
                className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
              />
            </div>

            <div className="flex items-end pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer min-h-[38px]">
                <input
                  type="checkbox"
                  checked={Boolean(node.validation?.required)}
                  onChange={(e) =>
                    onChange({
                      ...node,
                      validation: {
                        ...node.validation,
                        required: e.target.checked,
                      },
                    })
                  }
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span>Required field</span>
              </label>
            </div>

            {isChoiceType(node.type) ? (
              <div className="sm:col-span-3">
                <label className="block font-medium text-slate-600 mb-1">
                  Choice Options (one per line: <code>value|Label</code> or just Label)
                </label>
                <textarea
                  rows={3}
                  value={optionsText}
                  onChange={(e) => {
                    const parsed: CollectChoiceOption[] = e.target.value
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(Boolean)
                      .map((line) => {
                        const [val, lbl] = line.includes('|')
                          ? line.split('|', 2)
                          : [slugifyName(line), line];
                        return {
                          value: val.trim() || slugifyName(line),
                          label: (lbl ?? val).trim(),
                        };
                      });
                    onChange({ ...node, options: parsed });
                  }}
                  className="w-full p-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                />
              </div>
            ) : null}

            {node.type === 'number' || node.type === 'decimal' ? (
              <>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Min Value
                  </label>
                  <input
                    type="number"
                    value={node.validation?.min ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        validation: {
                          ...node.validation,
                          min:
                            e.target.value === ''
                              ? undefined
                              : Number(e.target.value),
                        },
                      })
                    }
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Max Value
                  </label>
                  <input
                    type="number"
                    value={node.validation?.max ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        validation: {
                          ...node.validation,
                          max:
                            e.target.value === ''
                              ? undefined
                              : Number(e.target.value),
                        },
                      })
                    }
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
                  />
                </div>
              </>
            ) : null}

            {node.type === 'text' || node.type === 'textarea' ? (
              <>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Regex Pattern (optional)
                  </label>
                  <input
                    type="text"
                    value={node.validation?.pattern ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        validation: {
                          ...node.validation,
                          pattern: e.target.value || undefined,
                        },
                      })
                    }
                    placeholder="e.g. ^[0-9]{10}$"
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Min Length
                  </label>
                  <input
                    type="number"
                    value={node.validation?.minLength ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        validation: {
                          ...node.validation,
                          minLength:
                            e.target.value === ''
                              ? undefined
                              : Number(e.target.value),
                        },
                      })
                    }
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 mb-1">
                    Max Length
                  </label>
                  <input
                    type="number"
                    value={node.validation?.maxLength ?? ''}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        validation: {
                          ...node.validation,
                          maxLength:
                            e.target.value === ''
                              ? undefined
                              : Number(e.target.value),
                        },
                      })
                    }
                    className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 text-sm text-slate-900"
                  />
                </div>
              </>
            ) : null}

            {/* Conditional Skip Logic */}
            <div className="sm:col-span-3 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="font-medium text-slate-700">
                  Conditional Display (Skip Logic)
                </span>
                {cond ? (
                  <button
                    type="button"
                    onClick={() => onChange({ ...node, condition: null })}
                    className="text-xs font-medium text-rose-700 hover:underline"
                  >
                    Clear Condition
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...node,
                        condition: {
                          fieldPath: '',
                          operator: 'eq',
                          value: '',
                        },
                      })
                    }
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    + Add Condition
                  </button>
                )}
              </div>

              {cond ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={cond.fieldPath}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        condition: { ...cond, fieldPath: e.target.value },
                      })
                    }
                    placeholder="Trigger field key"
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                  />
                  <select
                    value={cond.operator}
                    onChange={(e) =>
                      onChange({
                        ...node,
                        condition: {
                          ...cond,
                          operator: e.target.value as CollectConditionOperator,
                        },
                      })
                    }
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900 bg-white"
                  >
                    {CONDITION_OPERATORS.map((op) => (
                      <option key={op.value} value={op.value}>
                        {op.label}
                      </option>
                    ))}
                  </select>
                  {cond.operator !== 'is_empty' &&
                  cond.operator !== 'not_empty' ? (
                    <input
                      type="text"
                      value={String(cond.value ?? '')}
                      onChange={(e) =>
                        onChange({
                          ...node,
                          condition: { ...cond, value: e.target.value },
                        })
                      }
                      placeholder="Comparison value"
                      className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 text-xs text-slate-900"
                    />
                  ) : (
                    <div className="text-xs text-slate-500 flex items-center px-2">
                      No comparison value needed
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  // Section or Repeat Group container (supports infinite nesting!)
  const isRepeat = node.kind === 'repeat_group';
  const children = node.children;

  const updateChild = (idx: number, nextChild: CollectFormNode) => {
    const next = [...children];
    next[idx] = nextChild;
    onChange({ ...node, children: next });
  };

  const removeChild = (idx: number) => {
    onChange({
      ...node,
      children: children.filter((_, i) => i !== idx),
    });
  };

  const moveChild = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= children.length) return;
    const next = [...children];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    onChange({ ...node, children: next });
  };

  const addChildQuestion = () => {
    onChange({
      ...node,
      children: [...children, defaultQuestion(children.length + 1)],
    });
  };

  const addChildRepeat = () => {
    const repeatNode: CollectRepeatGroupNode = {
      kind: 'repeat_group',
      id: makeNodeId('rep'),
      name: `repeat_${children.length + 1}`,
      label: `Nested Repeat Group ${children.length + 1}`,
      children: [defaultQuestion(1)],
    };
    onChange({
      ...node,
      children: [...children, repeatNode],
    });
  };

  return (
    <div
      className={`border rounded-xl p-4 space-y-3 ${
        isRepeat
          ? 'border-blue-200 bg-blue-50/40'
          : 'border-slate-300 bg-slate-50/60'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-mono font-semibold text-blue-800">
            {isRepeat ? `Repeat Group (L${depth + 1})` : 'Section'}
          </span>
          <span className="text-sm font-semibold text-slate-900 truncate">
            {node.label || node.name}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={!canMoveUp}
            aria-label="Move group up"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
          >
            <ChevronUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={!canMoveDown}
            aria-label="Move group down"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-40"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            aria-label="Remove group"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded border border-rose-200 bg-white text-rose-700 hover:bg-rose-50"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div>
          <label className="block font-medium text-slate-600 mb-1">
            Group Label
          </label>
          <input
            type="text"
            value={node.label}
            onChange={(e) => onChange({ ...node, label: e.target.value })}
            className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
          />
        </div>
        <div>
          <label className="block font-medium text-slate-600 mb-1">
            Group Key
          </label>
          <input
            type="text"
            value={node.name}
            onChange={(e) =>
              onChange({ ...node, name: slugifyName(e.target.value) })
            }
            className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white font-mono text-xs text-slate-900"
          />
        </div>
        {isRepeat ? (
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Min Entries
              </label>
              <input
                type="number"
                min={0}
                value={node.minRepeat ?? ''}
                onChange={(e) =>
                  onChange({
                    ...node,
                    minRepeat:
                      e.target.value === '' ? undefined : Number(e.target.value),
                  })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Max Entries
              </label>
              <input
                type="number"
                min={1}
                value={node.maxRepeat ?? ''}
                onChange={(e) =>
                  onChange({
                    ...node,
                    maxRepeat:
                      e.target.value === '' ? undefined : Number(e.target.value),
                  })
                }
                className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900"
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="space-y-2.5 pl-2 sm:pl-4 border-l border-slate-300">
        {children.map((child, idx) => (
          <NodeEditor
            key={child.id}
            node={child}
            depth={depth + 1}
            onChange={(next) => updateChild(idx, next)}
            onDelete={() => removeChild(idx)}
            onMove={(dir) => moveChild(idx, dir)}
            canMoveUp={idx > 0}
            canMoveDown={idx < children.length - 1}
          />
        ))}

        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={addChildQuestion}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Question</span>
          </button>
          <button
            type="button"
            onClick={addChildRepeat}
            className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-white text-xs font-medium text-blue-700 hover:bg-blue-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Nested Repeat Group</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function FormBuilderModal({
  mode,
  initialForm,
  initialSchema,
  onClose,
  onSave,
}: {
  mode: 'create' | 'new_version';
  initialForm?: CollectFormRecord | null;
  initialSchema?: CollectFormSchema | null;
  onClose: () => void;
  onSave: (payload: {
    title: string;
    formCode?: string;
    description: string;
    versionLabel: string;
    changelog: string;
    assignToAllOrgUsers: boolean;
    schema: CollectFormSchema;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState(initialForm?.title ?? 'Household Field Survey');
  const [formCode, setFormCode] = useState(initialForm?.formCode ?? '');
  const [description, setDescription] = useState(
    initialForm?.description ?? '',
  );
  const [versionLabel, setVersionLabel] = useState(
    mode === 'new_version' && initialForm
      ? `v${initialForm.currentVersionNumber + 1}.0`
      : 'v1.0',
  );
  const [changelog, setChangelog] = useState(
    mode === 'new_version' ? 'Updated form structure and rules' : 'Initial release',
  );
  const [assignToAllOrgUsers, setAssignToAllOrgUsers] = useState(true);
  const [nodes, setNodes] = useState<CollectFormNode[]>(() =>
    initialSchema?.nodes && initialSchema.nodes.length > 0
      ? [...initialSchema.nodes]
      : [
          {
            kind: 'question',
            id: makeNodeId('q'),
            name: 'enumerator_name',
            label: 'Enumerator Name',
            type: 'text',
            validation: { required: true },
            condition: null,
          },
          {
            kind: 'question',
            id: makeNodeId('q'),
            name: 'site_location',
            label: 'Site GPS Coordinates',
            type: 'gps',
            validation: { required: false },
            condition: null,
          },
        ],
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addTopQuestion = () => {
    setNodes((prev) => [...prev, defaultQuestion(prev.length + 1)]);
  };

  const addTopSection = () => {
    const sec: CollectSectionNode = {
      kind: 'section',
      id: makeNodeId('sec'),
      name: `section_${nodes.length + 1}`,
      label: `Section ${nodes.length + 1}`,
      children: [defaultQuestion(1)],
    };
    setNodes((prev) => [...prev, sec]);
  };

  const addTopRepeat = () => {
    const rep: CollectRepeatGroupNode = {
      kind: 'repeat_group',
      id: makeNodeId('rep'),
      name: `entries_${nodes.length + 1}`,
      label: `Repeating Group ${nodes.length + 1}`,
      minRepeat: 1,
      children: [defaultQuestion(1)],
    };
    setNodes((prev) => [...prev, rep]);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (title.trim().length < 2) {
      setError('Form title must be at least 2 characters.');
      return;
    }
    if (nodes.length === 0) {
      setError('Add at least one question to the form.');
      return;
    }

    const schema: CollectFormSchema = {
      schemaFormatVersion: 1,
      title: title.trim(),
      description: description.trim() || undefined,
      nodes,
      metadata: {
        sourceType: 'internal',
      },
    };

    setSubmitting(true);
    try {
      await onSave({
        title: title.trim(),
        formCode: formCode.trim() || undefined,
        description: description.trim(),
        versionLabel: versionLabel.trim() || 'v1.0',
        changelog: changelog.trim(),
        assignToAllOrgUsers,
        schema,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save form.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="M2 Collect Visual Form Builder"
    >
      <div className="w-full max-w-4xl max-h-[92vh] bg-white rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {mode === 'new_version'
                ? `Publish New Version — ${initialForm?.title}`
                : 'Visual Form Builder'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Design sections, nested repeat groups, skip logic, GPS, and attachment fields.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close builder"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-5 space-y-5">
          {error ? <ErrorState message={error} /> : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-sm">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Form Title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-slate-900"
              />
            </div>

            {mode === 'create' ? (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Form Code (optional)
                </label>
                <input
                  type="text"
                  value={formCode}
                  onChange={(e) => setFormCode(e.target.value)}
                  placeholder="AUTO"
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
                />
              </div>
            ) : null}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Version Label
              </label>
              <input
                type="text"
                value={versionLabel}
                onChange={(e) => setVersionLabel(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 font-mono text-xs text-slate-900"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Description
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Collection purpose and field guidance"
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-slate-900"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Version Changelog
              </label>
              <input
                type="text"
                value={changelog}
                onChange={(e) => setChangelog(e.target.value)}
                className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 text-slate-900"
              />
            </div>
          </div>

          {mode === 'create' ? (
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={assignToAllOrgUsers}
                onChange={(e) => setAssignToAllOrgUsers(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300"
              />
              <span>Assign immediately to all organization users</span>
            </label>
          ) : null}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Form Structure ({nodes.length} top-level node{nodes.length === 1 ? '' : 's'})
              </h3>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={addTopQuestion}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Question</span>
                </button>
                <button
                  type="button"
                  onClick={addTopSection}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Section</span>
                </button>
                <button
                  type="button"
                  onClick={addTopRepeat}
                  className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-xs font-medium text-blue-800 hover:bg-blue-100"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Repeat Group</span>
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {nodes.map((node, idx) => (
                <NodeEditor
                  key={node.id}
                  node={node}
                  depth={0}
                  onChange={(next) => {
                    setNodes((prev) => {
                      const copy = [...prev];
                      copy[idx] = next;
                      return copy;
                    });
                  }}
                  onDelete={() =>
                    setNodes((prev) => prev.filter((_, i) => i !== idx))
                  }
                  onMove={(dir) => {
                    const target = idx + dir;
                    if (target < 0 || target >= nodes.length) return;
                    setNodes((prev) => {
                      const copy = [...prev];
                      const [item] = copy.splice(idx, 1);
                      copy.splice(target, 0, item);
                      return copy;
                    });
                  }}
                  canMoveUp={idx > 0}
                  canMoveDown={idx < nodes.length - 1}
                />
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-sm font-semibold text-white disabled:opacity-60"
            >
              {submitting
                ? 'Saving...'
                : mode === 'new_version'
                  ? 'Publish New Version'
                  : 'Create & Publish Form'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
