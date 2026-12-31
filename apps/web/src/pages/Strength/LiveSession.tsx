import type { ActivityItemHistory } from '@aurboda/api-spec'

import { useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useLocation } from 'preact-iso'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'

import type { WeightUnit } from '../../utils/weightUnit'

import { lastHoldOf } from '../../components/HoldTimer/holdModel'
import { previewTimerSound, timerAudio } from '../../components/TimerPlayer/runner'
import { useNow } from '../../components/useNow'
import { setLeaveGuard } from '../../leaveGuard'
import { useAccountStorage } from '../../state/account-storage'
import { updateActivity } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { keepScreenAwake } from '../../utils/keepAwake'
import { formatMeasure } from '../../utils/measures'
import { usePageTitle } from '../../utils/pageTitle'
import { sessionUrl, summaryUrl } from './constants'
import { clearLiveDraft, writeLiveDraft } from './draftStorage'
import { CollapsedBlock, ExerciseBlockCard } from './ExerciseBlockCard'
import { ExercisePicker } from './ExercisePicker'
import {
  groupFor,
  invalidateStrengthQueries,
  liveApi,
  useExerciseContext,
  useSessionHistory,
  useStrengthPlan,
  useStrengthPrefs,
} from './queries'
import { recordLines } from './records'
import { RestBar } from './RestBar'
import { elapsedSeconds, extendRest, formatClock, type RestAdjust, restState, skipRest } from './restTimer'
import {
  createSaveQueue,
  discardLiveSession,
  finishLiveSession,
  type LiveApi,
  type SaveStatus,
  saveLiveSession,
} from './saveQueue'
import {
  addBlock,
  blockSummary,
  clearSavedExerciseKeys,
  deleteSet,
  type ExerciseBlock,
  isDirty,
  isTimedBlock,
  loggedSetCount,
  logSet,
  moveBlock,
  nextSetPrefill,
  removeBlock,
  type SessionDraft,
  setLabel,
  setsOfExercise,
  supersetBlockIds,
  updateSet,
} from './sessionModel'
import { SetForm } from './SetForm'

const STATUS_TEXT: Record<SaveStatus, string> = {
  failed: 'not saved yet, will retry',
  idle: 'not saved yet',
  saved: 'saved',
  saving: 'saving…',
}

const VIBRATE_MS = 300

const LEAVE_MESSAGE = 'Leave the session? It stays open, and you can continue it from Strength.'
const DISCARD_MESSAGE = 'Discard this session? Its sets are deleted.'
const DISCARD_EMPTY_MESSAGE = 'No set is logged. Discard the session?'

const isLivePath = (path: string): boolean =>
  path.startsWith('/strength/session/') || path === '/strength/live'

type Closing = 'finishing' | 'discarding'

const CurrentBlock = ({
  block,
  draft,
  history,
  superset,
  weightStep,
  weightUnit,
  onWeightStepChange,
  onChange,
}: {
  block: ExerciseBlock
  draft: SessionDraft
  history: ActivityItemHistory | undefined
  superset: boolean
  weightStep: number
  weightUnit: WeightUnit
  onWeightStepChange: (step: number) => void
  onChange: (fn: (blocks: ExerciseBlock[]) => ExerciseBlock[], opts?: { logged?: boolean }) => void
}) => {
  const group = block.sets.length > 0 ? groupFor(history, block.exercise) : undefined
  const ctx = useExerciseContext(block.exercise, group, draft.id)
  const lastItems = ctx.lastTime?.items ?? []
  const timed = isTimedBlock(block, lastItems)
  const index = draft.blocks.findIndex((b) => b.id === block.id)
  const info = [
    ...(ctx.lastTime
      ? [
          `Last time, ${format(new Date(ctx.lastTime.start_time), 'EEE d MMM')}: ${lastItems.map((set) => setLabel(set, weightUnit)).join(', ')}`,
        ]
      : []),
    ...(ctx.bestE1rm !== undefined ? [`Best e1RM ${formatMeasure('e1rm', ctx.bestE1rm, weightUnit)}`] : []),
  ]
  const records =
    group?.previous && group.records.length > 0
      ? recordLines(group.records, group.measures, setsOfExercise(draft.blocks, block.exercise), weightUnit)
      : undefined
  const setNumber = block.sets.length + 1

  return (
    <ExerciseBlockCard
      block={block}
      position={index}
      count={draft.blocks.length}
      muscles={ctx.muscles}
      superset={superset}
      info={info}
      records={records}
      timed={timed}
      weightStep={weightStep}
      weightUnit={weightUnit}
      onUpdateSet={(i, set) => onChange((blocks) => updateSet(blocks, block.id, i, set))}
      onDeleteSet={(i) => onChange((blocks) => deleteSet(blocks, block.id, i))}
      onRemove={() => onChange((blocks) => removeBlock(blocks, block.id))}
      onMove={(delta) => onChange((blocks) => moveBlock(blocks, block.id, delta))}
    >
      <div class="strength-next-set">
        <h3>Set {setNumber}</h3>
        <SetForm
          key={`${block.id}-${block.sets.length}-${ctx.lastTime ? 'last' : 'none'}`}
          idPrefix={`${block.id}-next`}
          initial={nextSetPrefill(block, lastItems)}
          timed={timed}
          timeIt={{
            exercise: block.exercise,
            last: lastHoldOf([...lastItems, ...setsOfExercise(draft.blocks, block.exercise)]),
            planned: block.planned[0]?.time,
          }}
          submitLabel={`Log set ${setNumber}`}
          weightStep={weightStep}
          weightUnit={weightUnit}
          onWeightStepChange={onWeightStepChange}
          onSubmit={(set) => onChange((blocks) => logSet(blocks, block.id, set), { logged: true })}
        />
      </div>
    </ExerciseBlockCard>
  )
}

const PlanHeader = ({ planId }: { planId: string }) => {
  const plan = useStrengthPlan(planId).data
  usePageTitle(plan?.name)
  if (!plan) return null
  return (
    <section class="strength-card strength-plan-header">
      <h2>{plan.name}</h2>
      {plan.note && <p class="strength-muted">{plan.note}</p>}
    </section>
  )
}

const SessionIntro = ({ notice, planId }: { notice?: string; planId?: string }) => (
  <>
    {notice && <p class="strength-muted">{notice}</p>}
    {planId && <PlanHeader planId={planId} />}
  </>
)

/** The draft is never made from a kept copy, so what it saves is the newest there is. */
const ownApi: LiveApi = {
  ...liveApi,
  update: async (id, body) => {
    await updateActivity(id, body, { replaces_knowingly: true })
  },
}

export const LiveSession = ({
  initial,
  notice,
  onId,
}: {
  initial: SessionDraft
  notice?: string
  onId: (id: string) => void
}) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const [draft, setDraft] = useState(initial)
  const draftRef = useRef(initial)
  const [status, setStatus] = useState<SaveStatus>(initial.id && !isDirty(initial) ? 'saved' : 'idle')
  const [picking, setPicking] = useState(false)
  const [closing, setClosing] = useState<Closing | undefined>()
  const [closeError, setCloseError] = useState<string | undefined>()
  const finishingRef = useRef(false)
  const finishing = closing !== undefined
  const prefs = useStrengthPrefs()
  const [restAdjust, setRestAdjust] = useState<RestAdjust | undefined>()
  const now = useNow(1000)
  const history = useSessionHistory(draft.id)
  useEffect(() => keepScreenAwake(), [])
  useHeldPage()

  const navigation = useRef({ onId, route })
  navigation.current = { onId, route }

  const storage = useAccountStorage()
  const store = useCallback(
    (next: SessionDraft) => {
      draftRef.current = next
      setDraft(next)
      writeLiveDraft(next, storage)
    },
    [storage],
  )

  const queue = useMemo(
    () =>
      createSaveQueue({
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
        onStatus: setStatus,
        save: async () => {
          if (finishingRef.current) return
          const snapshot = draftRef.current
          const id = await saveLiveSession(snapshot, ownApi, {
            dropPlan: () => {
              const { plan_id: _, ...rest } = draftRef.current
              store(rest)
            },
            markAttempt: () => store({ ...draftRef.current, create_attempted: true }),
          })
          const current = draftRef.current
          store({
            ...current,
            blocks: clearSavedExerciseKeys(current.blocks, snapshot.blocks),
            id,
            saved_rev: Math.max(current.saved_rev, snapshot.rev),
          })
          if (!snapshot.id) {
            navigation.current.onId(id)
            navigation.current.route(sessionUrl(id), true)
            if (snapshot.plan_id) void queryClient.invalidateQueries({ queryKey: ['strength-plans'] })
          }
          void queryClient.invalidateQueries({ queryKey: ['activity-item-history', id] })
        },
        setTimer: (fn, ms) => setTimeout(fn, ms),
      }),
    [store, queryClient],
  )

  useEffect(() => {
    const retry = () => void queue.retry()
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry()
    }
    window.addEventListener('online', retry)
    document.addEventListener('visibilitychange', onVisible)
    if (!draftRef.current.id || isDirty(draftRef.current)) void queue.request()
    return () => {
      window.removeEventListener('online', retry)
      document.removeEventListener('visibilitychange', onVisible)
      queue.dispose()
    }
  }, [queue])

  const change = useCallback(
    (fn: (d: SessionDraft) => SessionDraft, saves = true) => {
      const next = fn(draftRef.current)
      store(saves ? { ...next, rev: next.rev + 1 } : next)
      if (saves) void queue.request()
    },
    [store, queue],
  )

  const changeBlocks = (fn: (blocks: ExerciseBlock[]) => ExerciseBlock[], opts?: { logged?: boolean }) => {
    // The rest's end sound plays without a tap; the tap that logs the set lets the page play it.
    if (opts?.logged && prefs.rest_sound) timerAudio.unlock()
    change((d) => ({
      ...d,
      blocks: fn(d.blocks),
      ...(opts?.logged ? { last_set_at: new Date().toISOString() } : {}),
    }))
  }

  const restSound = prefs.rest_sound
  const lastSetAt = draft.last_set_at
  const rest = finishing ? undefined : restState(lastSetAt, prefs.rest_s, now, restAdjust)
  const resting = rest !== undefined
  const wasResting = useRef(resting)
  useEffect(() => {
    const skipped = restAdjust?.skipped && restAdjust.for_set_at === draft.last_set_at
    if (wasResting.current && !resting && !skipped && !finishing) {
      navigator.vibrate?.(VIBRATE_MS)
      if (restSound) previewTimerSound(restSound)
    }
    wasResting.current = resting
  }, [resting, restAdjust, draft.last_set_at, finishing, restSound])

  const statusRef = useRef(status)
  statusRef.current = status
  useEffect(() => {
    if (finishing) return
    setLeaveGuard({ allow: isLivePath, message: LEAVE_MESSAGE, unsaved: () => statusRef.current !== 'saved' })
    return () => setLeaveGuard(undefined)
  }, [finishing])

  const close = async (kind: Closing, run: () => Promise<string>, failure: string) => {
    setClosing(kind)
    setCloseError(undefined)
    finishingRef.current = true
    try {
      await queue.whenIdle()
      const target = await run()
      queue.dispose()
      clearLiveDraft(storage)
      setLeaveGuard(undefined)
      await invalidateStrengthQueries(queryClient)
      route(target, true)
    } catch {
      finishingRef.current = false
      setClosing(undefined)
      setCloseError(failure)
      if (isDirty(draftRef.current)) void queue.request()
    }
  }

  const discard = (message: string) => {
    if (!window.confirm(message)) return
    void close(
      'discarding',
      async () => {
        await discardLiveSession(draftRef.current, liveApi)
        return '/strength/workouts'
      },
      'The session could not be discarded. Try again.',
    )
  }

  const finish = () => {
    if (loggedSetCount(draftRef.current.blocks) === 0) {
      discard(DISCARD_EMPTY_MESSAGE)
      return
    }
    void close(
      'finishing',
      async () => {
        const id = await finishLiveSession(draftRef.current, ownApi, new Date().toISOString())
        return id ? summaryUrl(id) : '/strength/workouts'
      },
      'The session could not be finished. Your sets are kept on this device; try again.',
    )
  }

  const currentId = draft.blocks.some((b) => b.id === draft.current_block_id)
    ? draft.current_block_id
    : draft.blocks.at(-1)?.id
  const supersets = supersetBlockIds(draft.blocks)
  const started = new Date(draft.start_time)
  const statusText =
    closing === 'finishing' ? 'finishing…' : closing === 'discarding' ? 'discarding…' : STATUS_TEXT[status]

  return (
    <div class="page page--narrow strength-page">
      <header class="strength-sticky-header">
        <div>
          <h1>Session</h1>
          <p class="strength-muted" aria-live="polite">
            {formatClock(elapsedSeconds(draft.start_time, now))} since {format(started, 'HH:mm')},{' '}
            {statusText}
          </p>
        </div>
        <div class="strength-row-actions">
          <button
            type="button"
            class="btn-secondary"
            onClick={() => discard(DISCARD_MESSAGE)}
            disabled={finishing}
          >
            Discard
          </button>
          <button type="button" class="btn-primary" onClick={finish} disabled={finishing}>
            Finish
          </button>
        </div>
      </header>
      {closeError && <p class="strength-error">{closeError}</p>}
      <SessionIntro notice={notice} planId={draft.plan_id} />
      {rest && lastSetAt && (
        <RestBar
          rest={rest}
          lengthS={prefs.rest_s}
          onLengthChange={prefs.setRestS}
          onExtend={() => setRestAdjust((a) => extendRest(lastSetAt, a))}
          onSkip={() => setRestAdjust(skipRest(lastSetAt))}
        />
      )}
      {draft.blocks.length === 0 && (
        <p class="strength-muted">Add the first exercise to start logging sets.</p>
      )}
      {draft.blocks.map((block) =>
        block.id === currentId ? (
          <CurrentBlock
            key={block.id}
            block={block}
            draft={draft}
            history={history.data}
            superset={supersets.has(block.id)}
            weightStep={prefs.weight_step}
            weightUnit={prefs.weight_unit}
            onWeightStepChange={prefs.setWeightStep}
            onChange={changeBlocks}
          />
        ) : (
          <CollapsedBlock
            key={block.id}
            block={block}
            summary={blockSummary(block, prefs.weight_unit)}
            superset={supersets.has(block.id)}
            onSelect={() => change((d) => ({ ...d, current_block_id: block.id }), false)}
          />
        ),
      )}
      <button type="button" class="btn-secondary strength-wide-btn" onClick={() => setPicking(true)}>
        + Add exercise
      </button>
      {picking && (
        <ExercisePicker
          sessionId={draft.id}
          onClose={() => setPicking(false)}
          onPick={(exercise, key) => {
            setPicking(false)
            change((d) => {
              const blocks = addBlock(d.blocks, exercise, key)
              return { ...d, blocks, current_block_id: blocks.at(-1)?.id }
            }, false)
          }}
        />
      )}
    </div>
  )
}
