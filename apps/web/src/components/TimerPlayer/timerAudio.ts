import { type TimerCue, type TimerCueSound, type TimerSound, TIMER_STRIKE_GAP_S } from '@aurboda/api-spec'

/** What a run needs of the sound: wall-clock times in, a cancel function out. */
export interface TimerAudio {
  /** Creates or resumes the audio context; call it from the click that starts or resumes a run. */
  unlock: () => void
  /** Plays each cue at `startSoundAtMs + at_s`; cues already past are skipped. */
  schedule: (cues: TimerCue[], startSoundAtMs: number, options: { vibrate: boolean }) => () => void
}

export const timerSoundUrl = (sound: TimerCueSound): string => `/sounds/timer/${sound}.mp3`

const VIBRATE_MS = 200
const LATE_S = 0.25

/** One strike per cue of a sound played now, for the editor's preview button. */
export const previewCues = (sound: TimerSound): TimerCue[] =>
  Array.from({ length: sound.strikes }, (_, i) => ({
    at_s: i * TIMER_STRIKE_GAP_S[sound.sound],
    kind: 'start' as const,
    sound: sound.sound,
    strike: i + 1,
  }))

type AudioContextCtor = typeof AudioContext

const audioContextCtor = (): AudioContextCtor | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window.AudioContext ??
      (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext)

/**
 * The browser's player: one AudioContext, each sound fetched and decoded once, and every cue
 * scheduled on the audio clock up front, so a throttled background tab still rings on time.
 * Vibration goes by timeouts, which a background tab may delay: best effort.
 */
export const createTimerAudio = (): TimerAudio => {
  let ctx: AudioContext | undefined
  const buffers = new Map<TimerCueSound, Promise<AudioBuffer | null>>()

  const context = (): AudioContext | undefined => {
    if (!ctx) {
      const Ctor = audioContextCtor()
      if (!Ctor) return undefined
      ctx = new Ctor()
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
    return ctx
  }

  const load = (c: AudioContext, sound: TimerCueSound): Promise<AudioBuffer | null> => {
    const cached = buffers.get(sound)
    if (cached) return cached
    const loading = fetch(timerSoundUrl(sound))
      .then((response) => response.arrayBuffer())
      .then((data) => c.decodeAudioData(data))
      .catch(() => {
        buffers.delete(sound)
        return null
      })
    buffers.set(sound, loading)
    return loading
  }

  const schedule: TimerAudio['schedule'] = (cues, startSoundAtMs, { vibrate }) => {
    const c = context()
    let cancelled = false
    const sources: AudioBufferSourceNode[] = []
    const timeouts: ReturnType<typeof setTimeout>[] = []

    if (c) {
      const sounds = [...new Set(cues.map((cue) => cue.sound))]
      for (const sound of sounds) {
        void load(c, sound).then((buffer) => {
          if (cancelled || !buffer) return
          const offset = c.currentTime - Date.now() / 1000
          for (const cue of cues) {
            if (cue.sound !== sound) continue
            const when = (startSoundAtMs + cue.at_s * 1000) / 1000 + offset
            if (when < c.currentTime - LATE_S) continue
            const source = c.createBufferSource()
            source.buffer = buffer
            source.connect(c.destination)
            source.start(Math.max(when, c.currentTime))
            sources.push(source)
          }
        })
      }
    }

    if (vibrate && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      for (const cue of cues) {
        if (cue.kind === 'tick' || cue.strike !== 1) continue
        const delay = startSoundAtMs + cue.at_s * 1000 - Date.now()
        if (delay < -LATE_S * 1000) continue
        timeouts.push(setTimeout(() => navigator.vibrate(VIBRATE_MS), Math.max(0, delay)))
      }
    }

    return () => {
      cancelled = true
      for (const source of sources) {
        try {
          source.stop()
        } catch {
          // A source that already played cannot be stopped again.
        }
      }
      for (const timeout of timeouts) clearTimeout(timeout)
    }
  }

  return { schedule, unlock: () => void context() }
}
