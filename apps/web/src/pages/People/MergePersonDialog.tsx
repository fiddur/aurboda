import type { Person, PersonDetail } from '@aurboda/api-spec'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import {
  fetchComments,
  fetchPeople,
  fetchPerson,
  mergePerson,
  PEOPLE_KEY,
  PERSON_NOTES_KEY,
  personKey,
  restorePerson,
} from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { birthdayLabel, filterPeople, type MergeSide, mergeSummary } from './people-view'
import { personHref } from './PeopleList'
import { offerUndo } from './undo'

const notesCountKey = (id: string) => [...PEOPLE_KEY, 'merge-notes', id] as const

const useNotesCount = (id: string | undefined) =>
  useQuery({
    enabled: Boolean(id),
    meta: { keep: false },
    queryFn: async () => (await fetchComments('person', id!)).length,
    queryKey: notesCountKey(id ?? ''),
  })

const activitiesTogether = (count: number): string =>
  `${count} ${count === 1 ? 'activity' : 'activities'} together`

function ProfileOption({
  person,
  checked,
  onChange,
}: {
  person: PersonDetail | undefined
  checked: boolean
  onChange: () => void
}) {
  if (!person) return <p class="people-muted">Loading…</p>
  const handle = person.actor ? (person.actor.handle ?? person.actor.uri) : null
  const details = [
    person.relationship,
    birthdayLabel(person.birth_date) || null,
    handle,
    activitiesTogether(person.activity_count),
  ].filter(Boolean)
  return (
    <label class={`people-merge-option${checked ? ' checked' : ''}`}>
      <input type="radio" name="people-merge-keep" checked={checked} onChange={onChange} />
      <span class="people-row-main">
        <strong>{person.name}</strong>
        <span class="people-muted">{details.join(' · ')}</span>
      </span>
    </label>
  )
}

function MergeSummaryBlock({ kept, other }: { kept: MergeSide; other: MergeSide }) {
  const summary = mergeSummary(kept, other)
  return (
    <div class="people-merge-summary">
      <p>
        {summary.moves.length > 0
          ? `Moves to ${kept.person.name}: ${summary.moves.join(', ')}.`
          : `${other.person.name} has nothing more to move to ${kept.person.name}.`}
      </p>
      {summary.filled.length > 0 && (
        <>
          <p>Filled in from {other.person.name}:</p>
          <ul>
            {summary.filled.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {summary.dropped.length > 0 && (
        <ul>
          {summary.dropped.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p>{summary.closing}</p>
    </div>
  )
}

function PickStep({ person, onPick }: { person: PersonDetail; onPick: (other: Person) => void }) {
  const [filter, setFilter] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)
  useEffect(() => filterRef.current?.focus(), [])
  const peopleQuery = useQuery({
    queryFn: () => fetchPeople({ archived: true }),
    queryKey: [...PEOPLE_KEY, { archived: true }],
  })
  const candidates = filterPeople(
    (peopleQuery.data?.people ?? []).filter((p) => p.id !== person.id),
    filter,
  )
  return (
    <>
      <input
        ref={filterRef}
        type="search"
        class="people-filter people-merge-filter"
        placeholder="Find a person"
        aria-label="Find a person"
        value={filter}
        onInput={(e) => setFilter(e.currentTarget.value)}
      />
      {peopleQuery.isLoading ? (
        <p class="people-muted">Loading…</p>
      ) : candidates.length === 0 ? (
        <p class="people-muted">No one else matches.</p>
      ) : (
        <ul class="people-card people-list people-merge-list">
          {candidates.map((candidate) => (
            <li key={candidate.id}>
              <button type="button" class="people-merge-pick" onClick={() => onPick(candidate)}>
                <strong>{candidate.name}</strong>
                {candidate.relationship && <span class="people-muted"> · {candidate.relationship}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const useMergeSides = (person: PersonDetail, other: Person) => {
  const otherQuery = useQuery({
    queryFn: () => fetchPerson(other.id),
    queryKey: personKey(other.id),
  })
  const ownNotes = useNotesCount(person.id)
  const otherNotes = useNotesCount(other.id)
  const otherDetail = otherQuery.data
  const sides: Record<string, MergeSide> | null =
    otherDetail && ownNotes.data !== undefined && otherNotes.data !== undefined
      ? {
          [person.id]: { notes: ownNotes.data, person },
          [otherDetail.id]: { notes: otherNotes.data, person: otherDetail },
        }
      : null
  return { error: otherQuery.error, otherDetail, sides }
}

function KeepStep({
  person,
  other,
  onBack,
  onClose,
}: {
  person: PersonDetail
  other: Person
  onBack: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const [keptId, setKeptId] = useState(person.id)
  const sourceId = keptId === person.id ? other.id : person.id
  const { error, otherDetail, sides } = useMergeSides(person, other)
  const keptSide = sides?.[keptId]
  const sourceSide = sides?.[sourceId]

  const merge = useMutation({
    mutationFn: () => mergePerson(keptId, sourceId),
    onSuccess: (result) => {
      const sourceName = result.merged?.source.name ?? sourceSide?.person.name ?? 'the person'
      const targetName = result.person?.name ?? keptSide?.person.name ?? 'the person'
      offerUndo(`Merged ${sourceName} into ${targetName}.`, async () => {
        await restorePerson(sourceId)
        void queryClient.invalidateQueries({ queryKey: PERSON_NOTES_KEY })
        await queryClient.invalidateQueries({ queryKey: PEOPLE_KEY })
      })
      onClose()
      if (keptId !== person.id) route(personHref(keptId), true)
      queryClient.removeQueries({ queryKey: personKey(sourceId) })
      void queryClient.invalidateQueries({ queryKey: PEOPLE_KEY })
      void queryClient.invalidateQueries({ queryKey: PERSON_NOTES_KEY })
    },
  })

  return (
    <>
      <fieldset class="people-merge-options">
        <legend class="people-muted">The other one is merged into it and then deleted.</legend>
        <ProfileOption person={person} checked={keptId === person.id} onChange={() => setKeptId(person.id)} />
        <ProfileOption
          person={otherDetail}
          checked={keptId === other.id}
          onChange={() => setKeptId(other.id)}
        />
      </fieldset>
      {error ? (
        <p class="people-error" role="alert">
          Couldn’t load {other.name}. Please try again.
        </p>
      ) : keptSide && sourceSide ? (
        <MergeSummaryBlock kept={keptSide} other={sourceSide} />
      ) : (
        <p class="people-muted">Loading…</p>
      )}
      {merge.error && (
        <p class="people-error" role="alert">
          {merge.error.message}
        </p>
      )}
      <div class="people-form-actions people-dialog-actions">
        <button
          type="button"
          class="btn-primary"
          disabled={!keptSide || !sourceSide || merge.isPending}
          onClick={() => merge.mutate()}
        >
          {merge.isPending ? 'Merging…' : 'Merge'}
        </button>
        <button type="button" class="btn-secondary" onClick={onBack}>
          Back
        </button>
        <button type="button" class="btn-secondary" onClick={onClose}>
          Cancel
        </button>
      </div>
    </>
  )
}

export function MergePersonDialog({ person, onClose }: { person: PersonDetail; onClose: () => void }) {
  useHeldPage()
  const [other, setOther] = useState<Person | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div class="people-dialog-backdrop" onClick={onClose}>
      <div
        class="people-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="people-merge-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="people-dialog-head">
          <h2 id="people-merge-title">
            {other ? 'Which profile do you keep?' : `Merge ${person.name} with…`}
          </h2>
          <button type="button" class="people-dialog-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {other ? (
          <KeepStep person={person} other={other} onBack={() => setOther(null)} onClose={onClose} />
        ) : (
          <PickStep person={person} onPick={setOther} />
        )}
      </div>
    </div>
  )
}
