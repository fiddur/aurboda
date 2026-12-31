import type { DeductionRuleMode } from '@aurboda/api-spec'

/**
 * Handles both editing existing rules and creating new ones (/deduction-rules/new).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { formatISO } from 'date-fns'
import { useLocation, useRoute } from 'preact-iso'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'

import type { DeductionRule, DeductionRuleCondition } from '../../state/api'

import { ActivityTypePicker } from '../../components/ActivityTypePicker'
import { ConditionBuilder } from '../../components/ConditionBuilder'
import { ConfirmButton } from '../../components/ConfirmButton'
import { SaveStatusIndicator, useSaveStatus } from '../../components/SaveStatusIndicator'
import { WithPicker } from '../../components/WithPicker'
import {
  createDeductionRule,
  deleteDeductionRule,
  fetchDeductionRules,
  previewDeductionRule,
  updateDeductionRule,
} from '../../state/api'
import { auth } from '../../state/auth'
import { useHeldPage } from '../../state/page-hold'
import { usePageTitle } from '../../utils/pageTitle'
import {
  defaultFields,
  fieldsToBuildBody,
  isOutputCategoryInvalid,
  modeChangeBody,
  type RuleFormFields,
  ruleToFields,
  toOutputMediaField,
  toOutputCategory,
  toOutputTitleField,
} from './ruleForm'
import '../../components/page-layout.css'
import './style.css'

function TextField({
  label,
  value,
  onChange,
  onBlur,
  placeholder,
  type = 'text',
}: {
  label: string
  value: string
  onChange: (v: string) => void
  onBlur?: () => void
  placeholder?: string
  type?: string
}) {
  return (
    <div class="rule-field">
      <span class="rule-field-label">{label}</span>
      <input
        type={type}
        value={value}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
        onBlur={onBlur}
        placeholder={placeholder}
        class="rule-field-input"
      />
    </div>
  )
}

function OutputActivityTypePicker({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div class="rule-field">
      <span class="rule-field-label">{label}</span>
      <ActivityTypePicker value={value} onChange={onChange} placeholder="Search activity types..." />
    </div>
  )
}

function OutputDataEditor({
  data,
  onChange,
}: {
  data: Record<string, unknown>
  onChange: (data: Record<string, unknown>) => void
}) {
  const entries = Object.entries(data)

  const updateKey = (oldKey: string, newKey: string) => {
    const next: Record<string, unknown> = {}
    for (const [k, v] of entries) {
      next[k === oldKey ? newKey : k] = v
    }
    onChange(next)
  }

  const updateValue = (key: string, value: string) => {
    onChange({ ...data, [key]: value })
  }

  const removeEntry = (key: string) => {
    const next = { ...data }
    delete next[key]
    onChange(next)
  }

  const addEntry = () => {
    onChange({ ...data, '': '' })
  }

  return (
    <div class="rule-field">
      <span class="rule-field-label">Output Data</span>
      <div class="output-data-entries">
        {entries.map(([key, value], i) => (
          <div class="output-data-row" key={i}>
            <input
              type="text"
              value={key}
              onInput={(e) => updateKey(key, (e.target as HTMLInputElement).value)}
              placeholder="key"
              class="rule-field-input output-data-key"
            />
            <input
              type="text"
              value={String(value ?? '')}
              onInput={(e) => updateValue(key, (e.target as HTMLInputElement).value)}
              placeholder="value"
              class="rule-field-input output-data-value"
            />
            <button type="button" class="condition-remove-btn" onClick={() => removeEntry(key)}>
              &#x2715;
            </button>
          </div>
        ))}
      </div>
      <button type="button" class="note-action-btn" onClick={addEntry} style={{ marginTop: '0.25rem' }}>
        + Add Field
      </button>
    </div>
  )
}

const modeVerb: Record<DeductionRuleMode, string> = {
  create: 'creates',
  enrich: 'enriches',
  retype: 'retypes',
}

// eslint-disable-next-line complexity -- unified form handling create + edit modes
function RuleForm({ id, rule }: { id?: string; rule?: DeductionRule }) {
  const isNew = !rule
  const { route } = useLocation()
  const queryClient = useQueryClient()
  const [saveStatus, setSaveStatus] = useSaveStatus(3000)

  const [fields, setFields] = useState<RuleFormFields>(rule ? ruleToFields(rule) : defaultFields)
  const [conditionsDirty, setConditionsDirty] = useState(false)
  useHeldPage(isNew || conditionsDirty)
  const [previewResult, setPreviewResult] = useState<{
    would_affect: number
    sample_days: number
  } | null>(null)

  // Track previous rule values for auto-save field-change detection
  const prevRule = useRef(rule)

  // Sync local state when server data refreshes (edit mode)
  useEffect(() => {
    if (rule) {
      setFields(ruleToFields(rule))
      setConditionsDirty(false)
      prevRule.current = rule
    }
  }, [rule])

  const updateMutation = useMutation({
    mutationFn: (body: Parameters<typeof updateDeductionRule>[1]) => updateDeductionRule(id!, body),
    onMutate: () => setSaveStatus({ status: 'saving' }),
    onSuccess: () => {
      setSaveStatus({ status: 'saved' })
      queryClient.invalidateQueries({ queryKey: ['deductionRules'] })
    },
    onError: () => setSaveStatus({ status: 'error' }),
  })

  const createMutation = useMutation({
    mutationFn: () => createDeductionRule(fieldsToBuildBody(fields)),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ['deductionRules'] })
      route(`/deduction-rules/${created.id}`)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteDeductionRule(id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deductionRules'] })
      route('/deduction-rules')
    },
  })

  const previewMutation = useMutation({
    mutationFn: () => previewDeductionRule({ ...fieldsToBuildBody(fields), rule_id: rule?.id }),
    onSuccess: (result) => setPreviewResult(result),
  })

  const autoSave = useCallback(
    (body: Parameters<typeof updateDeductionRule>[1]) => {
      if (!isNew) updateMutation.mutate(body)
    },
    [isNew, updateMutation.mutate],
  )

  const updateField = <K extends keyof RuleFormFields>(key: K, value: RuleFormFields[K]) => {
    setFields((prev) => ({ ...prev, [key]: value }))
  }

  const handleConditionsChange = useCallback((newConditions: DeductionRuleCondition[]) => {
    setFields((prev) => ({ ...prev, conditions: newConditions }))
    setConditionsDirty(true)
  }, [])

  const saveConditions = useCallback(() => {
    autoSave({ conditions: fields.conditions })
    setConditionsDirty(false)
  }, [fields.conditions, autoSave])

  const saveMediaField = () => {
    if (isNew) return
    const next = toOutputMediaField(fields) ?? null
    if (JSON.stringify(next) !== JSON.stringify(rule?.output_media_field ?? null)) {
      autoSave({ output_media_field: next })
    }
  }

  const saveTitleField = () => {
    if (isNew) return
    const next = toOutputTitleField(fields) ?? null
    if (next !== (rule?.output_title_field ?? null)) autoSave({ output_title_field: next })
  }

  const saveCategory = () => {
    if (isOutputCategoryInvalid(fields)) return
    const next = toOutputCategory(fields) ?? null
    if (next && next !== fields.category) updateField('category', next)
    if (isNew) return
    if (next !== (rule?.output_category ?? null)) autoSave({ output_category: next })
  }

  const title = isNew ? 'New Deduction Rule' : fields.name
  usePageTitle(title)
  const canSubmit = Boolean(fields.name && fields.outputType) && !isOutputCategoryInvalid(fields)

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <div class="rule-header-row">
          <h1>{title}</h1>
          {!isNew && <SaveStatusIndicator state={saveStatus} variant="compact" />}
        </div>
        {!isNew && (
          <a href="/deduction-rules" class="rule-back-link">
            Back to rules
          </a>
        )}
      </div>

      <div class="rule-detail">
        <section class="rule-section">
          <TextField
            label="Name"
            value={fields.name}
            onChange={(v) => updateField('name', v)}
            onBlur={() => !isNew && fields.name !== rule?.name && autoSave({ name: fields.name })}
            placeholder="Rule name"
          />

          <div class="rule-field">
            <span class="rule-field-label">Mode</span>
            <select
              value={fields.mode}
              onChange={(e) => {
                const v = (e.target as HTMLSelectElement).value as DeductionRuleMode
                updateField('mode', v)
                autoSave(modeChangeBody(v, rule))
              }}
              class="rule-field-select"
            >
              <option value="create">Create new activities</option>
              <option value="enrich">Enrich existing activities</option>
              <option value="retype">Change type of matching activities</option>
            </select>
          </div>

          {fields.mode === 'retype' && (
            <p class="rule-field-hint">
              Needs exactly one Activity condition: the activities it matches (where the other conditions also
              hold) change to the new type. Output Title, if set, replaces their title; Output Data only fills
              missing fields. Deleting the rule does not change them back.
            </p>
          )}

          <OutputActivityTypePicker
            label={fields.mode === 'retype' ? 'New Activity Type' : 'Output Activity Type'}
            value={fields.outputType}
            onChange={(v) => {
              updateField('outputType', v)
              autoSave({ output_activity_type: v })
            }}
          />

          <OutputDataEditor
            data={fields.outputData}
            onChange={(data) => {
              updateField('outputData', data)
              autoSave({ output_data: Object.keys(data).length > 0 ? data : null })
            }}
          />

          <div class="rule-field">
            <label class="rule-field-label" for="rule-with-picker">
              With
            </label>
            <WithPicker
              id="rule-with-picker"
              value={fields.people}
              onChange={(ids) => {
                updateField('people', ids)
                autoSave({ output_people: ids.length > 0 ? ids : null })
              }}
            />
          </div>
          <p class="rule-field-hint">
            Adds these people to each activity the rule {modeVerb[fields.mode]}, once: a person taken off by
            hand stays off, and an activity whose people were set by hand is left alone. Removing one here
            does not take them off activities the rule already touched.
          </p>

          {fields.mode === 'enrich' && (
            <>
              <TextField
                label="Copy play title into field"
                value={fields.mediaField}
                onChange={(v) => updateField('mediaField', v)}
                onBlur={saveMediaField}
                placeholder="e.g. session_name (needs a Media play condition)"
              />
              <TextField
                label="Strip from title (regex)"
                value={fields.mediaStripPattern}
                onChange={(v) => updateField('mediaStripPattern', v)}
                onBlur={saveMediaField}
                placeholder="e.g. \s*—\s*True Naked Yoga$"
              />
              <TextField
                label="Copy data field into title"
                value={fields.titleField}
                onChange={(v) => updateField('titleField', v)}
                onBlur={saveTitleField}
                placeholder="e.g. session_name"
              />
              <p class="rule-field-hint">
                Replaces a blank title, the type name, or a title this rule wrote; a title typed by hand is
                kept.
              </p>
              <TextField
                label="Output category"
                value={fields.category}
                onChange={(v) => updateField('category', v)}
                onBlur={saveCategory}
                placeholder="e.g. low_hr"
              />
              {isOutputCategoryInvalid(fields) && (
                <p class="rule-field-error">
                  A category is snake_case: letters, digits and _, starting with a letter (e.g. low_hr).
                </p>
              )}
              <p class="rule-field-hint">
                Adds this category to the run's categories (data.run_categories) while the rule matches.
              </p>
            </>
          )}

          <TextField
            label="Output Title"
            value={fields.outputTitle}
            onChange={(v) => updateField('outputTitle', v)}
            onBlur={() =>
              !isNew &&
              fields.outputTitle !== (rule?.output_title ?? '') &&
              autoSave({ output_title: fields.outputTitle || null })
            }
            placeholder="Optional title"
          />

          <TextField
            label="Merge Gap (minutes)"
            value={fields.mergeGapMinutes}
            onChange={(v) => updateField('mergeGapMinutes', v)}
            onBlur={() => {
              if (isNew) return
              const current = fields.mergeGapMinutes ? Number(fields.mergeGapMinutes) * 60 : null
              const prev = rule?.merge_gap_seconds ?? null
              if (current !== prev) autoSave({ merge_gap_seconds: current })
            }}
            placeholder="e.g. 5"
            type="number"
          />

          <div class="rule-field">
            <span class="rule-field-label">Priority</span>
            <select
              value={fields.priority}
              onChange={(e) => {
                const v = Number((e.target as HTMLSelectElement).value)
                updateField('priority', v)
                autoSave({ priority: v })
              }}
              class="rule-field-select"
            >
              <option value={0}>0 - Low</option>
              <option value={1}>1 - Normal</option>
              <option value={2}>2 - High</option>
            </select>
          </div>

          <div class="rule-field">
            <label class="rule-checkbox">
              <input
                type="checkbox"
                checked={fields.enabled}
                onChange={() => {
                  const v = !fields.enabled
                  updateField('enabled', v)
                  autoSave({ enabled: v })
                }}
              />
              <span>Enabled</span>
            </label>
          </div>
        </section>

        <section class="rule-section">
          <h2>Conditions</h2>
          <ConditionBuilder conditions={fields.conditions} onChange={handleConditionsChange} />
          {!isNew && conditionsDirty && (
            <button
              type="button"
              class="note-action-btn"
              onClick={saveConditions}
              disabled={updateMutation.isPending}
            >
              {updateMutation.isPending ? 'Saving...' : 'Save Conditions'}
            </button>
          )}
        </section>

        {isNew ? (
          <div class="rule-footer">
            <button
              type="button"
              class="note-action-btn rule-preview-btn"
              onClick={() => previewMutation.mutate()}
              disabled={previewMutation.isPending || !canSubmit}
            >
              {previewMutation.isPending ? 'Previewing...' : 'Preview'}
            </button>
            <button
              type="button"
              class="note-action-btn"
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !canSubmit}
            >
              {createMutation.isPending ? 'Creating...' : 'Create Rule'}
            </button>
            {previewResult && (
              <span class="rule-preview-result">
                Would affect {previewResult.would_affect} activities ({previewResult.sample_days}-day sample)
              </span>
            )}
            {createMutation.isError && <p class="rule-error">{(createMutation.error as Error).message}</p>}
          </div>
        ) : (
          <>
            <section class="rule-section">
              <a
                href={`/data?date=${formatISO(new Date(), { representation: 'date' })}&types=${encodeURIComponent(fields.outputType)}&deduction_rule_id=${id}&hide=location,media,meal,report,screentime`}
                class="note-action-btn"
                style={{ display: 'inline-block', textAlign: 'center', textDecoration: 'none' }}
              >
                View activities (last 90 days)
              </a>
            </section>

            <section class="rule-section rule-danger-zone">
              <ConfirmButton
                label="Delete Rule"
                confirmMessage={`Delete rule "${fields.name}"?`}
                onConfirm={() => deleteMutation.mutate()}
                isPending={deleteMutation.isPending}
                pendingLabel="Deleting..."
              />
            </section>
          </>
        )}
      </div>
    </div>
  )
}

function EditRuleLoader({ id }: { id: string }) {
  const { data: rule, isLoading } = useQuery({
    queryFn: fetchDeductionRules,
    queryKey: ['deductionRules'],
    select: (data) => data.find((r) => r.id === id),
  })

  if (isLoading) {
    return (
      <div class="page page--full data-sources-page">
        <p class="loading">Loading rule...</p>
      </div>
    )
  }

  if (!rule) {
    return (
      <div class="page page--full data-sources-page">
        <p>Rule not found.</p>
        <a href="/deduction-rules">Back to rules</a>
      </div>
    )
  }

  return <RuleForm id={id} rule={rule} />
}

export function DeductionRuleDetail() {
  const { params } = useRoute()
  const id = params.id as string

  if (!auth.value.token) {
    return (
      <div class="page page--full data-sources-page">
        <p>Please log in to manage deduction rules.</p>
      </div>
    )
  }

  if (id === 'new') {
    return <RuleForm />
  }

  return <EditRuleLoader id={id} />
}
