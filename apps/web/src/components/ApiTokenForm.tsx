import type { ApiToken, SourceTokenScope } from '@aurboda/api-spec'

import { fullAccessLabel, isSourceTokenScope, sourceTokenScopes, tokenScopeInfo } from '@aurboda/api-spec'

import {
  type AreaScope,
  areaScopes,
  chooseUse,
  type ExpiryChoice,
  expiryDateBounds,
  isOfferedDate,
  keepExpiryLabel,
  type TokenForm,
  type TokenUse,
  writeAreaHelp,
} from './api-tokens'

interface Props {
  form: TokenForm
  /** Both the create form and an edit form can be on the page. */
  idPrefix: string
  isAdmin: boolean
  now: Date
  onChange: (form: TokenForm) => void
  /** The token to change; none for a new one. */
  token?: ApiToken
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const EXPIRY_CHOICES: readonly { label: string; value: ExpiryChoice }[] = [
  { label: 'Never', value: 'never' },
  { label: 'In 7 days', value: '7' },
  { label: 'In 30 days', value: '30' },
  { label: 'In 90 days', value: '90' },
  { label: 'On a date', value: 'date' },
]

export function ApiTokenForm({ form, idPrefix, isAdmin, now, onChange, token }: Props) {
  const change = (fields: Partial<TokenForm>) => onChange({ ...form, ...fields })
  const choices = EXPIRY_CHOICES.filter(({ value }) => value !== 'never' || token?.expires_at !== null)
  return (
    <>
      <div class="form-field">
        <label for={`${idPrefix}-name`}>Name</label>
        <input
          id={`${idPrefix}-name`}
          type="text"
          maxLength={100}
          placeholder="For example: OwnTracks on my phone"
          value={form.name}
          onInput={(e) => change({ name: (e.target as HTMLInputElement).value })}
        />
      </div>
      <AccessField form={form} idPrefix={idPrefix} isAdmin={isAdmin} onChange={change} token={token} />
      <div class="form-field">
        <label for={`${idPrefix}-expiry`}>Expires</label>
        <select
          id={`${idPrefix}-expiry`}
          value={form.expiry}
          onChange={(e) => change({ expiry: (e.target as HTMLSelectElement).value as ExpiryChoice })}
        >
          {token && <option value="keep">{keepExpiryLabel(token)}</option>}
          {choices.map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {form.expiry === 'date' && (
        <DateField date={form.date} idPrefix={idPrefix} now={now} onChange={(date) => change({ date })} />
      )}
    </>
  )
}

const USES: readonly { help?: string; label: string; use: TokenUse }[] = [
  { label: 'One data source', use: 'source' },
  { help: 'It can read all your data, and change nothing.', label: 'Read my data', use: 'read' },
  { label: 'Read and change chosen parts', use: 'areas' },
  { help: `${fullAccessLabel}.`, label: 'Full access', use: 'full' },
]

type AccessChange = (fields: Partial<TokenForm>) => void

interface DetailProps {
  form: TokenForm
  idPrefix: string
  isAdmin: boolean
  onChange: AccessChange
}

function AccessField({ form, idPrefix, isAdmin, onChange, token }: DetailProps & { token?: ApiToken }) {
  const isUnknown = token !== undefined && form.use === null
  const unknownId = `${idPrefix}-unknown-help`
  return (
    <fieldset class="form-field api-token-access" aria-describedby={isUnknown ? unknownId : undefined}>
      <legend>What may it do?</legend>
      {isUnknown && (
        <p id={unknownId} class="field-description">
          This page does not know what this token may do. That stays as it is unless you choose something
          here.
        </p>
      )}
      {USES.map(({ help, label, use }) => {
        const chosen = form.use === use
        const id = `${idPrefix}-${use}`
        // The boxes under chosen parts have a line for all of them, which describes that choice.
        const hasHelp = help !== undefined || (chosen && use === 'areas')
        return (
          <div key={use}>
            <div class="api-token-choice">
              <input
                id={id}
                type="radio"
                name={`${idPrefix}-use`}
                aria-describedby={hasHelp ? `${id}-help` : undefined}
                checked={chosen}
                onChange={() => onChange(chooseUse(use, token))}
              />
              <label for={id}>{label}</label>
            </div>
            {(help || chosen) && (
              <div class="api-token-choice-detail">
                {help && (
                  <p id={`${id}-help`} class="field-description">
                    {help}
                  </p>
                )}
                {chosen && (
                  <UseDetail form={form} idPrefix={idPrefix} isAdmin={isAdmin} onChange={onChange} />
                )}
              </div>
            )}
          </div>
        )
      })}
    </fieldset>
  )
}

function UseDetail({ form, idPrefix, isAdmin, onChange }: DetailProps) {
  if (form.use === 'source') {
    return <SourceField idPrefix={idPrefix} source={form.source} onChange={onChange} />
  }
  if (form.use === 'read') return null
  return (
    <>
      {form.use === 'areas' && <AreaBoxes areas={form.areas} idPrefix={idPrefix} onChange={onChange} />}
      {isAdmin && (
        <Box
          checked={form.admin}
          help="See every account and the server’s settings, and manage plans, imports, relays and more. Leave it off unless the token is for that."
          id={`${idPrefix}-may-admin`}
          label={tokenScopeInfo.admin.label}
          onChange={(admin) => onChange({ admin })}
        />
      )}
    </>
  )
}

function SourceField({
  idPrefix,
  onChange,
  source,
}: {
  idPrefix: string
  onChange: AccessChange
  source: SourceTokenScope | null
}) {
  const helpId = `${idPrefix}-source-help`
  return (
    <>
      <select
        aria-label="Data source"
        aria-describedby={source ? helpId : undefined}
        value={source ?? ''}
        onChange={(e) => {
          const scope = (e.target as HTMLSelectElement).value
          onChange({ source: isSourceTokenScope(scope) ? scope : null })
        }}
      >
        <option value="">Choose one</option>
        {sourceTokenScopes.map((scope) => (
          <option key={scope} value={scope}>
            {capitalized(tokenScopeInfo[scope].name)}
          </option>
        ))}
      </select>
      {source && (
        <p id={helpId} class="field-description">
          {tokenScopeInfo[source].label}. Nothing else.
        </p>
      )}
    </>
  )
}

const READ_HELP = `Without it the token cannot look anything up, but its answers can still show some of what is there: all your settings with “${tokenScopeInfo['write:settings'].label}”.`

function AreaBoxes({
  areas,
  idPrefix,
  onChange,
}: {
  areas: readonly AreaScope[]
  idPrefix: string
  onChange: AccessChange
}) {
  return (
    <>
      {areaScopes.map((scope) => (
        <Box
          key={scope}
          checked={areas.includes(scope)}
          help={scope === 'read' ? READ_HELP : writeAreaHelp[scope]}
          id={`${idPrefix}-may-${scope.replace(':', '-')}`}
          label={tokenScopeInfo[scope].label}
          onChange={(checked) =>
            onChange({ areas: checked ? [...areas, scope] : areas.filter((other) => other !== scope) })
          }
        />
      ))}
      <p id={`${idPrefix}-areas-help`} class="field-description">
        Your own rules run on what it changes: they can add and remove activities, and an auto-share rule can
        post them.
      </p>
    </>
  )
}

function Box({
  checked,
  help,
  id,
  label,
  onChange,
}: {
  checked: boolean
  help: string | null
  id: string
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <div class="api-token-box">
      <input
        id={id}
        type="checkbox"
        aria-describedby={help === null ? undefined : `${id}-help`}
        checked={checked}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />
      <label for={id}>{label}</label>
      {help !== null && (
        <p id={`${id}-help`} class="field-description">
          {help}
        </p>
      )}
    </div>
  )
}

function DateField({
  date,
  idPrefix,
  now,
  onChange,
}: {
  date: string
  idPrefix: string
  now: Date
  onChange: (date: string) => void
}) {
  const { max, min } = expiryDateBounds(now)
  const isWrong = date !== '' && !isOfferedDate(date, now)
  return (
    <div class="form-field">
      <label for={`${idPrefix}-date`}>Last day it works</label>
      <input
        id={`${idPrefix}-date`}
        type="date"
        min={min}
        max={max}
        value={date}
        aria-describedby={`${idPrefix}-date-help`}
        aria-invalid={isWrong}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
      />
      <p id={`${idPrefix}-date-help`} class={`field-description${isWrong ? ' warning' : ''}`}>
        {isWrong
          ? 'Choose a day from tomorrow to ten years ahead.'
          : 'It stops working at the end of that day.'}
      </p>
    </div>
  )
}
