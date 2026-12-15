import type { AddTestRunBody, ReactionInput, TestRun, TestRunResponse } from '@aurboda/api-spec'

import { REACTION_V1 } from '@aurboda/api-spec'
import { useEffect, useRef, useState } from 'preact/hooks'

import { keepScreenAwake } from '../Strength/keepAwake'
import { useAddTestRun } from './queries'
import {
  onFeedbackOver,
  onMissCheck,
  onPress,
  onStimulus,
  onTimeUp,
  randomWaitMs,
  type ReactionEngine,
  type ReactionFeedback,
  startReaction,
  stimulusDue,
} from './reactionEngine'
import { refreshRateHz } from './refreshRate'
import { newRunId, reactionResultLine } from './testRunView'

const GET_READY_MS = 3000

type Stage = 'ready' | 'running' | 'saving' | 'result' | 'error'

type SpotState = 'hidden' | 'stimulus' | 'feedback'

interface Props {
  input: ReactionInput
  onClose: (result?: TestRun) => void
}

const feedbackText = (feedback: ReactionFeedback | null): string => {
  if (feedback?.kind === 'false_start') return 'Too soon'
  return feedback?.reaction_ms == null ? 'Missed' : `${Math.round(feedback.reaction_ms)} ms`
}

const eventTime = (event: Event): number => (event.timeStamp > 0 ? event.timeStamp : performance.now())

export function ReactionRun({ input, onClose }: Props) {
  const [stage, setStage] = useState<Stage>('ready')
  const [response, setResponse] = useState<TestRunResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const spot = useRef<HTMLDivElement>(null)
  const body = useRef<AddTestRunBody | null>(null)
  const addRun = useAddTestRun()

  const save = async (run: AddTestRunBody) => {
    setStage('saving')
    setError(null)
    try {
      setResponse(await addRun.mutateAsync(run))
      setStage('result')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save the run. Please try again.')
      setStage('error')
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const frames: number[] = []
    let engine: ReactionEngine | null = null
    let startedAt = new Date()
    let refreshHz: number | null = null
    let live = true
    let phaseTimer: number | undefined
    let timeUpTimer: number | undefined
    let frame: number | undefined
    let release: (() => void) | undefined

    const setSpot = (state: SpotState, text = '') => {
      const el = spot.current
      if (!el) return
      el.dataset.state = state
      el.textContent = text
    }

    const clearPhase = () => {
      window.clearTimeout(phaseTimer)
      phaseTimer = undefined
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      event.preventDefault()
      if (!event.repeat) press(event)
    }
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return
      event.preventDefault()
      press(event)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stop()
        onCloseRef.current()
      }
    }

    const stop = () => {
      live = false
      clearPhase()
      window.clearTimeout(readyTimer)
      window.clearTimeout(timeUpTimer)
      window.removeEventListener('keydown', onKey)
      overlay.current?.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('visibilitychange', onVisibility)
      release?.()
      release = undefined
    }

    const finish = (run: ReactionEngine) => {
      stop()
      setSpot('hidden')
      body.current = {
        device: { refresh_hz: refreshHz, user_agent: navigator.userAgent.slice(0, 300) },
        finished_at: new Date().toISOString(),
        id: newRunId(),
        input,
        protocol: 'reaction-v1',
        started_at: startedAt.toISOString(),
        trials: run.trials,
      }
      void saveRef.current(body.current)
    }

    const checkStimulus = () => {
      frame = undefined
      if (!engine || !live) return
      const now = performance.now()
      const due = stimulusDue(engine, now)
      if (due === 'wait') {
        frame = requestAnimationFrame(checkStimulus)
        return
      }
      step(due === 'done' ? onTimeUp(engine) : onStimulus(engine, now))
    }

    const scheduleMissCheck = (current: ReactionEngine) => {
      const remaining = (current.onset ?? 0) + REACTION_V1.response_window_ms - performance.now()
      phaseTimer = window.setTimeout(
        () => {
          if (!engine) return
          const next = onMissCheck(engine, performance.now())
          if (next === engine) scheduleMissCheck(engine)
          else step(next)
        },
        Math.max(0, remaining),
      )
    }

    const enter = (current: ReactionEngine) => {
      clearPhase()
      if (current.phase === 'waiting') {
        setSpot('hidden')
        const remaining = current.wait_start + current.wait_ms_planned - performance.now()
        phaseTimer = window.setTimeout(
          () => {
            frame = requestAnimationFrame(checkStimulus)
          },
          Math.max(0, remaining),
        )
      } else if (current.phase === 'stimulus') {
        setSpot('stimulus')
        scheduleMissCheck(current)
      } else if (current.phase === 'feedback') {
        setSpot('feedback', feedbackText(current.feedback))
        phaseTimer = window.setTimeout(
          () => engine && step(onFeedbackOver(engine, performance.now(), randomWaitMs())),
          REACTION_V1.feedback_ms,
        )
      } else {
        finish(current)
      }
    }

    const step = (next: ReactionEngine) => {
      if (!live || next === engine) return
      engine = next
      enter(next)
    }

    function press(event: Event) {
      if (engine && live) step(onPress(engine, eventTime(event)))
    }

    const begin = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      refreshHz = refreshRateHz(frames)
      startedAt = new Date()
      release = keepScreenAwake()
      setStage('running')
      const now = performance.now()
      timeUpTimer = window.setTimeout(() => engine && step(onTimeUp(engine)), REACTION_V1.duration_ms)
      engine = startReaction(now, randomWaitMs())
      enter(engine)
    }

    const collect = (time: number) => {
      frames.push(time)
      frame = requestAnimationFrame(collect)
    }

    overlay.current?.focus()
    if (input === 'keyboard') window.addEventListener('keydown', onKey)
    else overlay.current?.addEventListener('pointerdown', onPointer)
    document.addEventListener('visibilitychange', onVisibility)
    frame = requestAnimationFrame(collect)
    const readyTimer = window.setTimeout(begin, GET_READY_MS)
    return stop
  }, [input])

  const action = input === 'keyboard' ? 'Press the space bar' : 'Tap the screen'

  return (
    <div
      ref={overlay}
      class="test-run"
      role="dialog"
      aria-modal="true"
      aria-label="Reaction time test"
      tabIndex={-1}
    >
      <button
        type="button"
        class="btn-secondary test-run-cancel"
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => onClose()}
      >
        {stage === 'result' ? 'Close' : 'Cancel'}
      </button>
      <div ref={spot} class="test-run-spot" data-state="hidden" aria-live="off" />
      {stage === 'ready' && (
        <p class="test-run-message">Get ready. {action} as soon as the circle appears.</p>
      )}
      {stage === 'saving' && <p class="test-run-message">Saving…</p>}
      {stage === 'result' && response?.test_run && (
        <div class="test-run-message test-run-result">
          <p>
            <strong>{reactionResultLine(response.test_run.summary)}</strong>
          </p>
          {response.metric_errors && response.metric_errors.length > 0 && (
            <small class="test-run-errors">Not logged: {response.metric_errors.join('; ')}</small>
          )}
          <button type="button" class="btn-primary" onClick={() => onClose(response.test_run)}>
            Done
          </button>
        </div>
      )}
      {stage === 'error' && (
        <div class="test-run-message test-run-result">
          <p role="alert">{error}</p>
          <div class="test-run-actions">
            <button type="button" class="btn-primary" onClick={() => body.current && void save(body.current)}>
              Try again
            </button>
            <button type="button" class="btn-secondary" onClick={() => onClose()}>
              Discard
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
