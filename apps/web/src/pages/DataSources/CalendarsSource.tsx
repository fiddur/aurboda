import type { CalendarConfig, CalendarConfigInput } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useId, useState } from 'preact/hooks'

import { apiErrorMessage, fetchUserSettings, updateUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import {
  keepsSavedPassword,
  type NewCalendarForm,
  newCalendarNameError,
  type SignInForm,
  withCalendarAdded,
  withCalendarRemoved,
  withSignIn,
  withSignInRemoved,
} from './calendars'
import {
  DataTypesList,
  LoginRequired,
  type SaveStatus,
  SaveStatusIndicator,
  StaleAlertField,
  StatusBanner,
  SyncIntervalField,
} from './shared'
import { invalidateSourceQueries } from './sourceQueries'
import './style.css'

const DATA_TYPES = ['Calendar events (imported as tags)', 'Event titles and times']

const EMPTY_CALENDAR: NewCalendarForm = { name: '', password: '', url: '', username: '' }

/** Resolves to whether the list was saved. */
type SaveCalendars = (calendars: CalendarConfigInput[]) => Promise<boolean>

function SignInFields({
  value,
  onChange,
  label = '',
  passwordPlaceholder,
}: {
  value: SignInForm
  onChange: (change: Partial<SignInForm>) => void
  label?: string
  passwordPlaceholder?: string
}) {
  const id = useId()
  return (
    <>
      <div class="form-field">
        <label for={`${id}-username`}>User name {label}</label>
        <input
          id={`${id}-username`}
          type="text"
          value={value.username}
          onInput={(e) => onChange({ username: e.currentTarget.value })}
          autocomplete="off"
          autocapitalize="none"
        />
      </div>
      <div class="form-field">
        <label for={`${id}-password`}>Password {label}</label>
        <input
          id={`${id}-password`}
          type="password"
          value={value.password}
          onInput={(e) => onChange({ password: e.currentTarget.value })}
          placeholder={passwordPlaceholder}
          autocomplete="new-password"
        />
      </div>
    </>
  )
}

function CalendarSignInForm({
  calendar,
  isSaving,
  onSave,
  onRemove,
}: {
  calendar: CalendarConfig
  isSaving: boolean
  onSave: (form: SignInForm) => void
  onRemove: () => void
}) {
  const [form, setForm] = useState<SignInForm>({ password: '', username: calendar.username ?? '' })
  const keepsPassword = keepsSavedPassword(calendar, form.username)

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    onSave(form)
  }

  return (
    <form class="calendar-sign-in-form" onSubmit={handleSubmit}>
      <SignInFields
        value={form}
        onChange={(change) => setForm((current) => ({ ...current, ...change }))}
        passwordPlaceholder={keepsPassword ? 'Leave empty to keep the saved password' : undefined}
      />
      <div class="garmin-button-row">
        <button type="submit" class="connect-button" disabled={isSaving || !form.username.trim()}>
          Save
        </button>
        {(calendar.username || calendar.password_set) && (
          <button
            type="button"
            class="connect-button disconnect-button"
            disabled={isSaving}
            onClick={onRemove}
          >
            Remove sign-in
          </button>
        )}
      </div>
    </form>
  )
}

function CalendarItem({
  calendars,
  index,
  isSaving,
  onSave,
}: {
  calendars: CalendarConfig[]
  index: number
  isSaving: boolean
  onSave: SaveCalendars
}) {
  const [isOpen, setIsOpen] = useState(false)
  const calendar = calendars[index]

  const saveAndClose = async (updated: CalendarConfigInput[]) => {
    if (await onSave(updated)) setIsOpen(false)
  }

  return (
    <div class="calendar-item">
      <div class="calendar-info">
        <span class="calendar-name">{calendar.name}</span>
        {calendar.host && <span class="calendar-url">{calendar.host}</span>}
        {calendar.username && (
          <span class="calendar-url">
            User name: {calendar.username}
            {calendar.password_set && ', password saved'}
          </span>
        )}
      </div>
      <div class="calendar-actions">
        <button
          type="button"
          class="calendar-sign-in-button"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          Sign-in
        </button>
        <button
          type="button"
          class="remove-calendar-button"
          disabled={isSaving}
          onClick={() => void onSave(withCalendarRemoved(calendars, index))}
        >
          Remove
        </button>
      </div>
      {isOpen && (
        <CalendarSignInForm
          calendar={calendar}
          isSaving={isSaving}
          onSave={(form) => void saveAndClose(withSignIn(calendars, index, form))}
          onRemove={() => void saveAndClose(withSignInRemoved(calendars, index))}
        />
      )}
    </div>
  )
}

export function CalendarsSource() {
  const isLoggedIn = auth.value.token
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const calendars = userSettings?.calendars ?? []
  const hasCalendars = calendars.length > 0

  const [newCalendar, setNewCalendar] = useState<NewCalendarForm>(EMPTY_CALENDAR)
  const [nameError, setNameError] = useState<string | null>(null)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ status: 'idle' })
  const isSaving = saveStatus.status === 'saving'

  const saveCalendars: SaveCalendars = useCallback(
    async (updated) => {
      setSaveStatus({ status: 'saving' })
      try {
        const result = await updateUserSettings({ calendars: updated })
        await invalidateSourceQueries(queryClient, result)
        setSaveStatus({ status: 'saved' })
        return true
      } catch (err) {
        setSaveStatus({
          error: apiErrorMessage(err, err instanceof Error ? err.message : 'Failed to save'),
          status: 'error',
        })
        return false
      }
    },
    [queryClient],
  )

  const editNewCalendar = (change: Partial<NewCalendarForm>) =>
    setNewCalendar((current) => ({ ...current, ...change }))

  const handleAddCalendar = async () => {
    if (!newCalendar.name.trim() || !newCalendar.url.trim()) return
    const error = newCalendarNameError(calendars, newCalendar.name)
    setNameError(error)
    if (error) return
    if (await saveCalendars(withCalendarAdded(calendars, newCalendar))) setNewCalendar(EMPTY_CALENDAR)
  }

  if (!isLoggedIn) return <LoginRequired />

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Calendars (ICS)</h1>
      </div>

      <div class="data-source-detail">
        <p class="source-description">
          Add calendar ICS URLs to import calendar events as tags. Events appear in trends and correlation
          analysis, allowing you to see how meetings, appointments, and other scheduled events correlate with
          your health data.
        </p>

        <DataTypesList types={DATA_TYPES} />

        <StatusBanner
          connected={hasCalendars}
          label={hasCalendars ? `${calendars.length} calendar(s) configured` : 'No calendars added'}
        />

        <div class="links-row">
          <a
            href="https://github.com/fiddur/aurboda/blob/develop/docs/calendars.md"
            target="_blank"
            rel="noopener noreferrer"
            class="doc-link"
          >
            Calendar integration documentation
          </a>
        </div>

        {!isLoading && (
          <>
            <section class="settings-section">
              <div class="section-header-row">
                <h2>Calendars</h2>
                <SaveStatusIndicator state={saveStatus} />
              </div>

              {hasCalendars && (
                <div class="calendars-list">
                  {calendars.map((calendar, index) => (
                    <CalendarItem
                      key={`${calendar.name}-${index}`}
                      calendars={calendars}
                      index={index}
                      isSaving={isSaving}
                      onSave={saveCalendars}
                    />
                  ))}
                </div>
              )}
              <p class="field-description">
                Have a Nextcloud?{' '}
                <a href="/data-sources/nextcloud">Connect it to pick calendars without copying links</a>.
              </p>

              <div class="add-calendar-form">
                <div class="form-field">
                  <label for="calendar-name">Calendar Name</label>
                  <input
                    id="calendar-name"
                    type="text"
                    value={newCalendar.name}
                    onInput={(e) => {
                      editNewCalendar({ name: e.currentTarget.value })
                      setNameError(null)
                    }}
                    placeholder="e.g., Work, Personal"
                    aria-invalid={nameError !== null}
                    aria-describedby={nameError ? 'calendar-name-error' : undefined}
                  />
                  {nameError && (
                    <p id="calendar-name-error" class="field-description warning" role="alert">
                      {nameError}
                    </p>
                  )}
                </div>
                <div class="form-field">
                  <label for="calendar-url">ICS URL</label>
                  <input
                    id="calendar-url"
                    type="url"
                    value={newCalendar.url}
                    onInput={(e) => editNewCalendar({ url: e.currentTarget.value })}
                    placeholder="https://calendar.google.com/calendar/ical/..."
                  />
                </div>
                <SignInFields value={newCalendar} onChange={editNewCalendar} label="(optional)" />
                <p class="field-description">
                  Only for calendars that ask for a sign-in, such as a private Nextcloud calendar (use an app
                  password).
                </p>
                <button
                  type="button"
                  class="connect-button"
                  onClick={() => void handleAddCalendar()}
                  disabled={isSaving || !newCalendar.name.trim() || !newCalendar.url.trim()}
                >
                  Add Calendar
                </button>
              </div>

              <p class="field-description">
                For Google Calendar: Go to Settings &gt; calendar &gt; Integrate calendar &gt; copy the
                &quot;Secret address in iCal format&quot; URL. For a private Nextcloud calendar: the
                calendar&apos;s export link, with your user name and an app password.
              </p>
            </section>
            <SyncIntervalField provider="calendar" />
            <StaleAlertField sourceId="calendars" />
          </>
        )}
      </div>
    </div>
  )
}
