import type { ImportCronometerResult } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { apiErrorMessage, importCronometerApi } from '../../../state/api'
import { auth } from '../../../state/auth'
import { LoginRequired } from '../shared'
import { cronometerSummary, tooLargeToSend } from './cronometerImport'
import '../style.css'
import './import.css'

interface ChosenFile {
  name: string
  text: string
}

function CsvFileField({
  id,
  label,
  hint,
  disabled,
  onChosen,
}: {
  id: string
  label: string
  hint: string
  disabled: boolean
  onChosen: (file: ChosenFile | undefined, error?: string) => void
}) {
  const read = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    if (!file) return onChosen(undefined)
    try {
      onChosen({ name: file.name, text: await file.text() })
    } catch {
      onChosen(undefined, `${file.name} could not be read.`)
    }
  }
  return (
    <div class="form-field">
      <label for={id}>{label}</label>
      <input
        id={id}
        type="file"
        accept=".csv,text/csv"
        disabled={disabled}
        onChange={(e) => read(e.target as HTMLInputElement)}
      />
      <p class="field-description">{hint}</p>
    </div>
  )
}

function Result({ result }: { result: ImportCronometerResult }) {
  return (
    <div class="archive-import-summary">
      <p>
        <strong>Import finished:</strong> {cronometerSummary(result)}. <a href="/meals">See your meals</a>
      </p>
      {result.errors.length > 0 && (
        <>
          <p class="archive-import-warnings">Left out:</p>
          <ul class="archive-import-items">
            {result.errors.map((error) => (
              <li key={error} class="archive-import-item failed">
                {error}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function CronometerImportPage() {
  const queryClient = useQueryClient()
  const [servings, setServings] = useState<ChosenFile>()
  const [summary, setSummary] = useState<ChosenFile>()
  const [readError, setReadError] = useState('')

  const mutation = useMutation({
    mutationFn: importCronometerApi,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meals'] })
      queryClient.invalidateQueries({ queryKey: ['mealsPeriodSummary'] })
    },
  })

  const tooLarge = servings !== undefined && tooLargeToSend(servings.text)
  const busy = mutation.isPending

  const chosen =
    (set: (file: ChosenFile | undefined) => void) => (file: ChosenFile | undefined, error?: string) => {
      set(file)
      setReadError(error ?? '')
      mutation.reset()
    }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Import from Cronometer</h1>
      </div>
      <p class="manage-link">
        <a href="/data-sources/import">← Import history</a>
      </p>

      <div class="data-source-detail">
        <section class="settings-section">
          <h2>Get your export</h2>
          <ol class="archive-import-steps">
            <li>In Cronometer on the web, open your account settings and choose Export Data.</li>
            <li>Export the Food &amp; Recipe Entries for the dates you want. This is servings.csv.</li>
            <li>
              Optionally, export the Daily Nutrition for the same dates as well. This is dailysummary.csv: the
              days it has as completed are marked as completely logged in Aurboda.
            </li>
          </ol>
        </section>

        <section class="settings-section">
          <h2>Import it</h2>
          <p class="field-description">
            The foods of each diary group on a day become one meal, with the macros and micronutrients summed
            from its foods: Breakfast at 07:00, Lunch at 12:00, Snacks at 15:00, Dinner at 18:00 and other
            groups at 12:00, in your time zone. Importing an export again replaces the meals it imported
            before rather than adding them twice.
          </p>
          <CsvFileField
            id="cronometer-servings"
            label="Food & Recipe Entries (servings.csv)"
            hint="Required."
            disabled={busy}
            onChosen={chosen(setServings)}
          />
          <CsvFileField
            id="cronometer-summary"
            label="Daily Nutrition (dailysummary.csv)"
            hint="Optional: marks the completed days."
            disabled={busy}
            onChosen={chosen(setSummary)}
          />
          <button
            type="button"
            class="connect-button"
            disabled={!servings || tooLarge || busy}
            onClick={() =>
              servings && mutation.mutate({ daily_summary_csv: summary?.text, servings_csv: servings.text })
            }
          >
            {busy ? 'Importing…' : 'Import'}
          </button>
          {busy && <p class="field-description">Importing the meals; a long export takes a while.</p>}
          {tooLarge && (
            <p class="field-description warning">
              {servings?.name} is too large to import at once. Export shorter date ranges and import each in
              turn.
            </p>
          )}
          {readError && <p class="field-description warning">{readError}</p>}
          {mutation.isError && (
            <p class="field-description warning">{apiErrorMessage(mutation.error, 'The import failed.')}</p>
          )}
          {mutation.data && <Result result={mutation.data} />}
        </section>
      </div>
    </div>
  )
}

export function CronometerImport() {
  if (!auth.value.token) return <LoginRequired />
  return <CronometerImportPage />
}
