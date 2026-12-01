/**
 * Seeks an Antics scene for a capture: runs the page's animation frames synchronously on a simulated clock, each one
 * `SEEK_FRAME_MS` on from the last (so the stage's `advance` runs its full batch of `MAX_STEPS_PER_ADVANCE` engine steps
 * at the fixed step), until `done` holds after a frame or `cap` engine steps have run. The frames, and so the engine
 * steps, depend only on the scene, its seed and `done`, never on the host's frame rate or load.
 */
import { MAX_STEPS_PER_ADVANCE, STEP_MS } from '../engine/world'

/** One simulated frame: a hair over a full batch of engine steps, so every frame after the first runs exactly that batch. */
export const SEEK_FRAME_MS = MAX_STEPS_PER_ADVANCE * STEP_MS + 0.01

export interface Seek {
  /** The frame callbacks waiting to run, by request id; each frame takes them all, and the ones they request queue again. */
  pending: Map<number, FrameRequestCallback>
  /** The simulated clock handed to the callbacks. */
  clock: number
  /** Frames run so far, across every seek. */
  frames: number
}

export function createSeek(): Seek {
  return { pending: new Map(), clock: 0, frames: 0 }
}

/**
 * Runs `seek`'s frames until `done()` answers true after one (true), or `cap` engine steps' worth of frames have run
 * (false). `measure` receives each frame's run time.
 */
export function seekFrames(seek: Seek, done: () => boolean, cap: number, measure: (ms: number) => void = () => undefined): boolean {
  for (let steps = 0; steps < cap; steps += MAX_STEPS_PER_ADVANCE) {
    const callbacks = [...seek.pending.values()]
    if (callbacks.length === 0) throw new Error('no animation frame is waiting to run')
    seek.pending.clear()
    seek.clock += SEEK_FRAME_MS
    seek.frames += 1
    const start = performance.now()
    for (const callback of callbacks) callback(seek.clock)
    measure(performance.now() - start)
    if (done()) return true
  }
  return false
}
