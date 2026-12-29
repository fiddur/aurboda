import type { UpdateAdminSettingsBody } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'preact/hooks'

import { type SaveStatus, SaveStatusIndicator } from '../../components/SaveStatusIndicator'
import {
  type AdminSettings,
  fetchAdminSettings,
  requestErrorMessage,
  updateAdminSettings,
} from '../../state/api'
import { clearedCredentials, credentialsStatus, typedCredentials } from './oauthAppCredentials'

type SettingName = keyof UpdateAdminSettingsBody & string

/** A write-only setting whose admin settings answer says only whether it is set, as `<name>_set`. */
export type SecretSettingName = {
  [K in SettingName]: `${K}_set` extends keyof AdminSettings ? K : never
}[SettingName]

export interface CredentialField {
  name: SecretSettingName
  /** The placeholder while nothing is stored. */
  placeholder: string
  /** The placeholder once a value is stored. */
  updatePlaceholder: string
  /** Shown as typed; secrets are masked. */
  plain?: boolean
}

const isSet = (settings: AdminSettings | undefined, name: SecretSettingName): boolean =>
  settings?.[`${name}_set` as keyof AdminSettings] === true

/**
 * An OAuth app's credentials on the admin page: the client id and secret, then any further secrets.
 * Blank fields are left as stored; Clear removes them all.
 */
export function OAuthAppCredentialsSection({
  providerName,
  fields,
  description,
}: {
  providerName: string
  /** The client id and client secret first: the app counts as configured once both are stored. */
  fields: [CredentialField, CredentialField, ...CredentialField[]]
  description: (settings: AdminSettings | undefined) => ComponentChildren
}) {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({
    queryFn: fetchAdminSettings,
    queryKey: ['adminSettings'],
  })

  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  const [values, setValues] = useState<Partial<Record<SecretSettingName, string>>>({})

  const stored = fields.map((field) => isSet(settings, field.name))
  const status = credentialsStatus(stored)
  const anyTyped = fields.some((field) => values[field.name])

  const save = useCallback(
    async (params: UpdateAdminSettingsBody) => {
      setSaveStatus({ status: 'saving' })
      try {
        queryClient.setQueryData(['adminSettings'], await updateAdminSettings(params))
        setValues({})
        setSaveStatus({ status: 'saved', time: new Date() })
      } catch (err) {
        setSaveStatus({ error: requestErrorMessage(err, 'Failed to save'), status: 'error' })
      }
    },
    [queryClient],
  )

  const names = fields.map((field) => field.name)
  const handleSave = () => {
    if (anyTyped) void save(typedCredentials(names, values))
  }
  const handleClear = () => void save(clearedCredentials(names))

  return (
    <div class="form-field">
      <div class="section-header-row">
        <label>{providerName} API</label>
        <SaveStatusIndicator state={saveStatus} />
      </div>
      {status && <p class={`connected-status${status === 'Configured' ? '' : ' warning'}`}>{status}</p>}
      {fields.map((field, index) => (
        <div key={field.name} class="api-key-input-row">
          <input
            type={field.plain ? 'text' : 'password'}
            value={values[field.name] ?? ''}
            onInput={(e) =>
              setValues((current) => ({ ...current, [field.name]: (e.target as HTMLInputElement).value }))
            }
            placeholder={stored[index] ? field.updatePlaceholder : field.placeholder}
          />
          {index === fields.length - 1 && stored.some(Boolean) && (
            <button type="button" class="clear-button" onClick={handleClear}>
              Clear
            </button>
          )}
        </div>
      ))}
      <button type="button" class="generate-button" onClick={handleSave} disabled={!anyTyped}>
        Save {providerName} Credentials
      </button>
      {description(settings)}
    </div>
  )
}
