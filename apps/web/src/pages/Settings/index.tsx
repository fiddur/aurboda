import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useCallback, useState } from 'preact/hooks'

import type {
  BiologicalSex,
  HrZoneThresholds,
  UpdateSettingsInput,
  UserSettingsResponse,
} from '../../state/api'

import { ApiTokensSettings } from '../../components/ApiTokensSettings'
import { AvatarSettings } from '../../components/AvatarSettings'
import { ConnectedAppsSettings } from '../../components/ConnectedAppsSettings'
import { DataExportSettings } from '../../components/DataExportSettings'
import { DeleteAccountSettings } from '../../components/DeleteAccountSettings'
import { JournalSettings } from '../../components/JournalSettings'
import { LinkedProvidersSettings } from '../../components/LinkedProvidersSettings'
import { MealPreferencesSettings } from '../../components/MealPreferencesSettings'
import { MenuSettings } from '../../components/MenuSettings'
import { NotificationSettings } from '../../components/NotificationSettings'
import { PasskeySettings } from '../../components/PasskeySettings'
import { PasswordSettings } from '../../components/PasswordSettings'
import { PlanSettings } from '../../components/PlanSettings'
import { ProfileSettings } from '../../components/ProfileSettings'
import { type SaveStatus, SaveStatusIndicator } from '../../components/SaveStatusIndicator'
import { SearchIndexingSettings } from '../../components/SearchIndexingSettings'
import { SessionsSettings } from '../../components/SessionsSettings'
import { SettingsSection } from '../../components/SettingsSection'
import { SharingSettings } from '../../components/SharingSettings'
import { StrengthSettings } from '../../components/StrengthSettings'
import { TimeZoneSettings } from '../../components/TimeZoneSettings'
import { TrainingLoadSettings } from '../../components/TrainingLoadSettings'
import { fetchUserSettings, requestErrorMessage, updateUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import { defaultHrZoneThresholds } from '../../utils/hrZones'
import {
  displayedHrZones,
  followsGarminZones,
  hrZoneSourceHint,
  hrZoneSourceOptions,
  hrZoneSourceUpdate,
  type HrZoneSourceValue,
  parseZoneValue,
  selectedHrZoneSource,
  sleepNeedHours,
  sleepNeedMinutesFromHours,
  updateZoneThreshold,
  validateHrZoneThresholds,
} from '../../utils/settings'
import './style.css'

export function Settings() {
  const isLoggedIn = auth.value.token
  const { query } = useLocation()
  const queryClient = useQueryClient()

  const { data: userSettings, isLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const [birthDate, setBirthDate] = useState<string>('')
  const [sex, setSex] = useState<BiologicalSex | null>(null)
  const [hrZones, setHrZones] = useState<HrZoneThresholds | null>(null)
  const [mafHr, setMafHr] = useState<string>('')
  const [sleepNeed, setSleepNeed] = useState<string>('')
  const [manualApproval, setManualApproval] = useState(false)
  const [showReplies, setShowReplies] = useState(false)

  const [personalInfoStatus, setPersonalInfoStatus] = useState<SaveStatus>({ status: 'idle' })
  const [hrZonesStatus, setHrZonesStatus] = useState<SaveStatus>({ status: 'idle' })
  const [sleepStatus, setSleepStatus] = useState<SaveStatus>({ status: 'idle' })
  const [followersStatus, setFollowersStatus] = useState<SaveStatus>({ status: 'idle' })

  const initializeForm = () => {
    setBirthDate(userSettings?.birth_date ?? '')
    setSex(userSettings?.sex ?? null)
    setHrZones(userSettings?.hr_zone_start ?? null)
    setMafHr(userSettings?.maf_hr?.toString() ?? '')
    setSleepNeed(userSettings ? sleepNeedHours(userSettings.sleep_need_minutes) : '')
    setManualApproval(userSettings?.manually_approve_followers ?? false)
    setShowReplies(userSettings?.timeline_show_replies ?? false)
  }

  const [initialized, setInitialized] = useState(false)
  if (userSettings && !initialized) {
    initializeForm()
    setInitialized(true)
  }

  const saveSection = useCallback(
    async (params: UpdateSettingsInput, setStatus: (s: SaveStatus) => void) => {
      setStatus({ status: 'saving' })
      try {
        const result = await updateUserSettings(params)
        queryClient.setQueryData(['userSettings'], result)
        setStatus({ status: 'saved', time: new Date() })
      } catch (err) {
        setStatus({
          error: requestErrorMessage(err, 'Failed to save'),
          status: 'error',
        })
      }
    },
    [queryClient],
  )

  const handleBirthDateChange = (e: Event) => {
    const value = (e.target as HTMLInputElement).value
    setBirthDate(value)
  }

  const handleBirthDateBlur = () => {
    const serverValue = userSettings?.birth_date ?? ''
    if (birthDate === serverValue) return

    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      setPersonalInfoStatus({ error: 'Invalid date format', status: 'error' })
      return
    }

    saveSection({ birth_date: birthDate || null }, setPersonalInfoStatus)
  }

  const handleSexChange = (e: Event) => {
    const value = (e.target as HTMLSelectElement).value
    const newSex = value === '' ? null : (value as BiologicalSex)
    setSex(newSex)
    saveSection({ sex: newSex }, setPersonalInfoStatus)
  }

  const handleZoneChange = (zone: keyof HrZoneThresholds, value: string) => {
    const numValue = parseZoneValue(value)
    if (numValue === null) return

    setHrZones(updateZoneThreshold(hrZones, zone, numValue))
  }

  const handleZoneBlur = () => {
    const currentZones = hrZones ?? defaultHrZoneThresholds
    const serverZones = userSettings?.hr_zone_start ?? defaultHrZoneThresholds

    if (JSON.stringify(currentZones) === JSON.stringify(serverZones)) return

    const validation = validateHrZoneThresholds(currentZones)
    if (!validation.valid) {
      setHrZonesStatus({ error: validation.error, status: 'error' })
      return
    }

    saveSection({ hr_zone_start: hrZones }, setHrZonesStatus)
  }

  const handleResetZones = () => {
    setHrZones(null)
    saveSection({ hr_zone_start: null }, setHrZonesStatus)
  }

  const handleZoneSourceChange = async (e: Event) => {
    const select = e.target as HTMLSelectElement
    await saveSection(hrZoneSourceUpdate(select.value as HrZoneSourceValue), setHrZonesStatus)
    const stored = queryClient.getQueryData<UserSettingsResponse>(['userSettings'])
    // A refused save leaves the controlled value unchanged, so Preact never puts the stored choice back.
    select.value = selectedHrZoneSource(stored)
    setHrZones(stored?.hr_zone_start ?? null)
  }

  const handleMafHrBlur = () => {
    const trimmed = mafHr.trim()
    const serverValue = userSettings?.maf_hr?.toString() ?? ''
    if (trimmed === serverValue) return

    if (trimmed === '') {
      saveSection({ maf_hr: null }, setHrZonesStatus)
      return
    }

    const value = Number(trimmed)
    if (!Number.isInteger(value) || value < 80 || value > 220) {
      setHrZonesStatus({ error: 'Low-HR ceiling must be a whole number between 80 and 220', status: 'error' })
      return
    }

    saveSection({ maf_hr: value }, setHrZonesStatus)
  }

  const handleSleepNeedBlur = () => {
    const minutes = sleepNeedMinutesFromHours(sleepNeed)
    if (minutes === undefined) {
      setSleepStatus({ error: 'Sleep need must be between 3 and 12 hours', status: 'error' })
      return
    }
    if (minutes === userSettings?.sleep_need_minutes) return
    void saveSection({ sleep_need_minutes: minutes }, setSleepStatus).then(() =>
      queryClient.invalidateQueries({ queryKey: ['sleepDebt'] }),
    )
  }

  const handleManualApprovalChange = (e: Event) => {
    const checked = (e.target as HTMLInputElement).checked
    setManualApproval(checked)
    saveSection({ manually_approve_followers: checked }, setFollowersStatus)
  }

  const handleShowRepliesChange = (e: Event) => {
    const checked = (e.target as HTMLInputElement).checked
    setShowReplies(checked)
    saveSection({ timeline_show_replies: checked }, setFollowersStatus)
  }

  if (!isLoggedIn) {
    return (
      <div class="page page--full settings-page">
        <h1>Settings</h1>
        <p>Please log in to view and edit your settings.</p>
      </div>
    )
  }

  if (isLoading) {
    return (
      <div class="page page--full settings-page">
        <h1>Settings</h1>
        <p class="loading">Loading...</p>
      </div>
    )
  }

  const followsGarmin = followsGarminZones(userSettings)
  const displayZones = displayedHrZones(userSettings, hrZones)

  return (
    <div class="page page--full settings-page">
      <h1>Settings</h1>

      <PlanSettings />

      <AvatarSettings />

      <ProfileSettings />
      <TimeZoneSettings />

      <SettingsSection
        title="Personal Information"
        headerExtra={<SaveStatusIndicator state={personalInfoStatus} />}
      >
        <div class="form-field">
          <label for="birth-date">Birth Date</label>
          <input
            id="birth-date"
            type="date"
            value={birthDate}
            onInput={handleBirthDateChange}
            onBlur={handleBirthDateBlur}
          />
          <p class="field-description">
            Used to calculate age-based HR zone thresholds if custom zones are not set.
          </p>
        </div>

        <div class="form-field">
          <label for="sex">Biological Sex</label>
          <select id="sex" value={sex ?? ''} onChange={handleSexChange}>
            <option value="">Not set</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
          </select>
          <p class="field-description">
            Required for calorie burn estimation from heart rate data. Setting this enables automatic calorie
            computation.
          </p>
        </div>
      </SettingsSection>

      <SettingsSection
        title="HR Zone Thresholds"
        description="Customize the heart rate thresholds for each zone. These values represent the starting BPM for each zone. Changes save automatically."
        headerExtra={<SaveStatusIndicator state={hrZonesStatus} />}
      >
        <HrZoneSourceField settings={userSettings} onChange={(e) => void handleZoneSourceChange(e)} />

        <div class="hr-zones-form">
          {([1, 2, 3, 4, 5] as const).map((zone) => (
            <div class="zone-input" key={zone}>
              <label for={`zone-${zone}`}>Zone {zone} starts at</label>
              <div class="input-with-unit">
                <input
                  id={`zone-${zone}`}
                  type="number"
                  min="40"
                  max="220"
                  value={displayZones[zone]}
                  disabled={followsGarmin}
                  onInput={(e) => handleZoneChange(zone, (e.target as HTMLInputElement).value)}
                  onBlur={handleZoneBlur}
                />
                <span class="unit">bpm</span>
              </div>
            </div>
          ))}
        </div>

        {!followsGarmin && (
          <button type="button" class="reset-zones-button" onClick={handleResetZones}>
            Reset to defaults
          </button>
        )}
        <p class="field-description">{hrZoneSourceHint(userSettings?.hr_zone_start_source)}</p>

        <div class="form-field">
          <label for="maf-hr">Low-HR ceiling (MAF)</label>
          <div class="input-with-unit">
            <input
              id="maf-hr"
              type="number"
              min="80"
              max="220"
              step="1"
              placeholder={(userSettings?.hr_zone_start ?? defaultHrZoneThresholds)[3].toString()}
              value={mafHr}
              onInput={(e) => setMafHr((e.target as HTMLInputElement).value)}
              onBlur={handleMafHrBlur}
            />
            <span class="unit">bpm</span>
          </div>
          <p class="field-description">
            The default Low-HR rule counts a run as low-HR when at least 85 % of its time is at or below this
            (retune it under Deduction rules). Leave empty to use the start of zone 3 (the zone-2 upper
            bound).
          </p>
        </div>
      </SettingsSection>

      <TrainingLoadSettings />

      <StrengthSettings />

      <SettingsSection
        title="Sleep"
        description="Sleep debt on the Sleep page and the dashboard is judged against this. Changes save automatically."
        headerExtra={<SaveStatusIndicator state={sleepStatus} />}
      >
        <div class="form-field">
          <label for="sleep-need">Sleep need per night</label>
          <div class="input-with-unit">
            <input
              id="sleep-need"
              type="number"
              min="3"
              max="12"
              step="0.25"
              placeholder="8"
              value={sleepNeed}
              onInput={(e) => setSleepNeed((e.target as HTMLInputElement).value)}
              onBlur={handleSleepNeedBlur}
            />
            <span class="unit">hours</span>
          </div>
          <p class="field-description">
            How much sleep you need to feel rested. Each night, debt grows by what you slept less than this
            and shrinks by what you slept more, and 15 % of it fades every day. Leave empty for the default, 8
            hours.
          </p>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Feed & Followers"
        description="Control who can follow your federated feed."
        headerExtra={<SaveStatusIndicator state={followersStatus} />}
      >
        <div class="form-field">
          <label class="checkbox-field">
            <input type="checkbox" checked={manualApproval} onChange={handleManualApprovalChange} />
            <span>Manually approve new followers</span>
          </label>
          <p class="field-description">
            When on, incoming follows become requests you approve or reject, and only approved followers see
            your <code>followers</code>-only posts. When off (the default), anyone can follow you
            automatically.
          </p>
        </div>
        <div class="form-field">
          <label class="checkbox-field">
            <input type="checkbox" checked={showReplies} onChange={handleShowRepliesChange} />
            <span>Show replies in your timeline</span>
          </label>
          <p class="field-description">
            When on, every reply the people you follow write shows as its own timeline card. When off (the
            default), replies to posts that aren’t in your timeline are hidden — replies to your own posts,
            posts mentioning you, and replies within a thread you already see always show.
          </p>
        </div>
      </SettingsSection>

      <SearchIndexingSettings />

      <JournalSettings />

      <MenuSettings />

      <NotificationSettings />

      <SharingSettings />

      <MealPreferencesSettings />

      <PasswordSettings />

      <SessionsSettings />

      <PasskeySettings
        recovered={query.recovered === 'passkey'}
        addLoginMethod={query.add_login_method === '1'}
      />

      <ApiTokensSettings />

      <ConnectedAppsSettings />

      <LinkedProvidersSettings
        linked={query.oidc === 'linked'}
        linkError={typeof query.oidc_error === 'string' ? query.oidc_error : undefined}
        addLoginMethod={query.add_login_method === '1'}
      />

      <section class="settings-section">
        <p class="section-description">
          Data source settings (Oura, RescueTime, Last.fm, ActivityWatch, Calendars) and related configuration
          (screen time categories, tag mappings) have moved to <a href="/data-sources">Data sources</a>, goals
          to <a href="/goals">Goals</a>, and custom metrics to <a href="/metric-types">Metric types</a>.
        </p>
      </section>

      <DataExportSettings />

      <section class="settings-section">
        <h2>Help &amp; support</h2>
        <p class="section-description">
          How to get started, where the documentation is, and how to ask a question or report a bug.{' '}
          <a href="/help">Help &amp; support</a>
        </p>
      </section>

      <section class="settings-section">
        <h2>Audit Log</h2>
        <p class="section-description">
          View recent system events, sync operations, and errors. <a href="/audit-log">View audit log</a>
        </p>
      </section>

      <DeleteAccountSettings />
    </div>
  )
}

function HrZoneSourceField({
  onChange,
  settings,
}: {
  onChange: (e: Event) => void
  settings: UserSettingsResponse | undefined
}) {
  const options = hrZoneSourceOptions(settings)
  if (options.length === 0) return null
  return (
    <div class="form-field">
      <label for="hr-zone-source">Zones from</label>
      <select id="hr-zone-source" value={selectedHrZoneSource(settings)} onChange={onChange}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}
