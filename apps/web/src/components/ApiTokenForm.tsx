import type { ApiToken } from '@aurboda/api-spec'

import { isSourceTokenScope, sourceTokenScopes, tokenScopeInfo } from '@aurboda/api-spec'

import {
  type ExpiryChoice,
  expiryDateBounds,
  isOfferedDate,
  keepExpiryLabel,
  tokenAccessLabel,
  type TokenForm,
} from './api-tokens'

interface Props {
  form: TokenForm
  /** Both the create form and an edit form can be on the page. */
  idPrefix: string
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

export function ApiTokenForm({ form, idPrefix, now, onChange, token }: Props) {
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
      <AccessField form={form} idPrefix={idPrefix} onChange={change} />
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

function AccessField({
  form: { access },
  idPrefix,
  onChange,
}: {
  form: TokenForm
  idPrefix: string
  onChange: (fields: Pick<TokenForm, 'access'>) => void
}) {
  const isSource = access !== null && access !== 'full'
  const source = isSource && access !== 'source' ? access : null
  return (
    <fieldset class="form-field api-token-access">
      <legend>What is it for?</legend>
      <div class="api-token-choice">
        <input
          id={`${idPrefix}-source`}
          type="radio"
          name={`${idPrefix}-access`}
          checked={isSource}
          onChange={() => onChange({ access: 'source' })}
        />
        <label for={`${idPrefix}-source`}>One data source</label>
      </div>
      {isSource && (
        <div class="api-token-choice-detail">
          <select
            aria-label="Data source"
            value={source ?? ''}
            onChange={(e) => {
              const scope = (e.target as HTMLSelectElement).value
              onChange({ access: isSourceTokenScope(scope) ? scope : 'source' })
            }}
          >
            <option value="">Choose one</option>
            {sourceTokenScopes.map((scope) => (
              <option key={scope} value={scope}>
                {capitalized(tokenScopeInfo[scope].name)}
              </option>
            ))}
          </select>
          {source && <p class="field-description">{tokenAccessLabel([source])}. Nothing else.</p>}
        </div>
      )}
      <div class="api-token-choice">
        <input
          id={`${idPrefix}-full`}
          type="radio"
          name={`${idPrefix}-access`}
          checked={access === 'full'}
          onChange={() => onChange({ access: 'full' })}
        />
        <label for={`${idPrefix}-full`}>Full access</label>
      </div>
      {access === 'full' && (
        <div class="api-token-choice-detail">
          <p class="field-description">{tokenAccessLabel(null)}.</p>
        </div>
      )}
    </fieldset>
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
