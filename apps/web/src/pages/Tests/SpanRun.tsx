import type { AddSpanRunBody, SpanInput, TestRun, TestRunResponse } from '@aurboda/api-spec'

import { SPAN_V1, SPAN_V1_LAYOUT } from '@aurboda/api-spec'
import { useEffect, useRef, useState } from 'preact/hooks'

import { useHeldPage } from '../../state/page-hold'
import { keepScreenAwake } from '../../utils/keepAwake'
import { useAddTestRun } from './queries'
import { refreshRateHz } from './refreshRate'
import { RunOutcome, type RunStage } from './RunOutcome'
import {
  litBlock,
  onPresentationOver,
  onPresentStart,
  onTap,
  type SpanEngine,
  spanInputOf,
  startSpan,
} from './spanEngine'
import { newRunId, spanResultLine } from './testRunView'

const GET_READY_MS = 3000
const TAP_FLASH_MS = 150

interface Props {
  onClose: (result?: TestRun) => void
}

const eventTime = (event: Event): number => (event.timeStamp > 0 ? event.timeStamp : performance.now())

const promptFor = (engine: SpanEngine): string => {
  if (engine.phase === 'present') return 'Watch'
  if (engine.phase === 'respond') return `Your turn: ${engine.response.length} of ${engine.length}`
  return ''
}

const blockStyle = ({ x, y }: { x: number; y: number }) => {
  const size = SPAN_V1.block_size
  return {
    height: `${size * 100}%`,
    left: `${(x - size / 2) * 100}%`,
    top: `${(y - size / 2) * 100}%`,
    width: `${size * 100}%`,
  }
}

export function SpanRun({ onClose }: Props) {
  useHeldPage()
  const [stage, setStage] = useState<RunStage>('ready')
  const [prompt, setPrompt] = useState('')
  const [response, setResponse] = useState<TestRunResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const board = useRef<HTMLDivElement>(null)
  const body = useRef<AddSpanRunBody | null>(null)
  const addRun = useAddTestRun()

  const save = async (run: AddSpanRunBody) => {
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
    const boardEl = board.current
    const frames: number[] = []
    const tapTimers = new Map<number, number>()
    let engine: SpanEngine | null = null
    let startedAt = new Date()
    let refreshHz: number | null = null
    let input: SpanInput | null = null
    let lit: number | null = null
    let live = true
    let phaseTimer: number | undefined
    let frame: number | undefined
    let release: (() => void) | undefined

    const blockEl = (block: number): HTMLElement | undefined =>
      boardEl?.querySelector<HTMLElement>(`[data-block="${block}"]`) ?? undefined

    const setLit = (block: number | null) => {
      if (block === lit) return
      if (lit !== null) delete blockEl(lit)?.dataset.lit
      const el = block === null ? undefined : blockEl(block)
      if (el) el.dataset.lit = ''
      lit = block
    }

    const flash = (block: number) => {
      const el = blockEl(block)
      if (!el) return
      window.clearTimeout(tapTimers.get(block))
      el.dataset.tap = ''
      tapTimers.set(
        block,
        window.setTimeout(() => {
          delete el.dataset.tap
          tapTimers.delete(block)
        }, TAP_FLASH_MS),
      )
    }

    const clearPhase = () => {
      window.clearTimeout(phaseTimer)
      phaseTimer = undefined
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
    }

    const onPointer = (event: PointerEvent) => {
      if (!engine || !live || engine.phase !== 'respond') return
      if (event.pointerType === 'mouse' && event.button !== 0) return
      const target = (event.target as Element | null)?.closest<HTMLElement>('[data-block]')
      if (!target) return
      event.preventDefault()
      input ??= spanInputOf(event.pointerType)
      const block = Number(target.dataset.block)
      flash(block)
      step(onTap(engine, block, eventTime(event)))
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
      for (const timer of tapTimers.values()) window.clearTimeout(timer)
      tapTimers.clear()
      boardEl?.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('visibilitychange', onVisibility)
      release?.()
      release = undefined
    }

    const finish = (run: SpanEngine) => {
      stop()
      setLit(null)
      body.current = {
        device: { refresh_hz: refreshHz, user_agent: navigator.userAgent.slice(0, 300) },
        finished_at: new Date().toISOString(),
        id: newRunId(),
        input: input ?? 'touch',
        protocol: 'span-v1',
        started_at: startedAt.toISOString(),
        trials: run.trials,
      }
      void saveRef.current(body.current)
    }

    const present = (time: number) => {
      frame = undefined
      if (!engine || !live) return
      const block = litBlock(engine, time)
      if (block === 'over') {
        step(onPresentationOver(engine, performance.now()))
        return
      }
      setLit(block)
      frame = requestAnimationFrame(present)
    }

    const enter = (current: SpanEngine) => {
      clearPhase()
      setLit(null)
      setPrompt(promptFor(current))
      if (current.phase === 'pause') {
        phaseTimer = window.setTimeout(() => {
          frame = requestAnimationFrame((time) => {
            frame = undefined
            if (engine) step(onPresentStart(engine, time))
          })
        }, SPAN_V1.pause_ms)
      } else if (current.phase === 'present') {
        present(current.present_start ?? performance.now())
      } else if (current.phase === 'done') {
        finish(current)
      }
    }

    const step = (next: SpanEngine) => {
      if (!live || next === engine) return
      const samePhase = engine?.phase === next.phase
      engine = next
      if (samePhase) setPrompt(promptFor(next))
      else enter(next)
    }

    const begin = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      refreshHz = refreshRateHz(frames)
      startedAt = new Date()
      release = keepScreenAwake()
      setStage('running')
      engine = startSpan(performance.now())
      enter(engine)
    }

    const collect = (time: number) => {
      frames.push(time)
      frame = requestAnimationFrame(collect)
    }

    overlay.current?.focus()
    boardEl?.addEventListener('pointerdown', onPointer)
    document.addEventListener('visibilitychange', onVisibility)
    frame = requestAnimationFrame(collect)
    const readyTimer = window.setTimeout(begin, GET_READY_MS)
    return stop
  }, [])

  const run = response?.test_run
  const playing = stage === 'ready' || stage === 'running'

  return (
    <div
      ref={overlay}
      class="test-run"
      role="dialog"
      aria-modal="true"
      aria-label="Memory span test"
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
      {stage === 'ready' && (
        <p class="test-run-message">
          Get ready. Watch the squares light up one at a time, then tap them in the same order.
        </p>
      )}
      {stage === 'running' && (
        <p class="test-run-message span-prompt" aria-live="polite">
          {prompt}
        </p>
      )}
      {playing && (
        <div ref={board} class="span-board">
          {SPAN_V1_LAYOUT.map((position, block) => (
            <div
              key={block}
              class="span-block"
              data-block={block}
              style={blockStyle(position)}
              aria-hidden="true"
            />
          ))}
        </div>
      )}
      <RunOutcome
        stage={stage}
        resultLine={run?.protocol === 'span-v1' ? spanResultLine(run.summary) : null}
        metricErrors={response?.metric_errors}
        error={error}
        onDone={() => onClose(run)}
        onRetry={() => body.current && void save(body.current)}
        onDiscard={() => onClose()}
      />
    </div>
  )
}
