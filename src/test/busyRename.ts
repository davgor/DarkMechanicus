/**
 * A `node:fs` whose `renameSync` refuses as Windows does while another handle holds the target open, and whose
 * `unlinkSync` can refuse a delete the same way. Install it with
 * `vi.mock('node:fs', async original => (await import('<path>/test/busyRename')).withBusyRename(await original()))`,
 * then `refuseRenames(...)` or `refuseUnlinks(...)` before the writer under test. Not shipped. This module imports no
 * `node:fs` itself, so the mock factory can load it.
 */
import type * as NodeFs from 'node:fs'

const state = { codes: [] as string[], calls: 0, armed: false }
const unlinks = { pattern: null as RegExp | null, code: '' }
const BUSY = ['EPERM', 'EACCES', 'EBUSY']
const realWait = Atomics.wait
/** The blocking pauses the writer asked for since `refuseRenames`, in milliseconds, in order. */
const pauses: number[] = []

/**
 * The next renames throw `codes` in turn (an empty code renames for real), then rename for real; counts every rename
 * asked from now on. A writer's blocking pause between refusals is recorded (`pausesAsked`) instead of waited out, so
 * a test asserts the pause the retry logic chose, never the wall time a loaded runner happened to take (DM-1151).
 * `releaseRenames` restores the pauses.
 */
export function refuseRenames(...codes: string[]): void {
  Object.assign(state, { codes, calls: 0, armed: true })
  pauses.length = 0
  Atomics.wait = ((_array: Int32Array, _index: number, _value: number, timeout?: number) => {
    pauses.push(timeout ?? Infinity)
    return 'timed-out'
  }) as typeof Atomics.wait
}

/** Refuses each of a writer's `attempts` renames as busy (EPERM, EACCES, EBUSY in turn); returns the refused codes in order. */
export function refuseUntilLocked(attempts: number): string[] {
  const codes = Array.from({ length: attempts }, (_, index) => BUSY[index % BUSY.length])
  refuseRenames(...codes)
  return codes
}

/** How many renames were asked since `refuseRenames`. */
export function renamesAsked(): number {
  return state.calls
}

/** The blocking pauses, in milliseconds, the writer asked for between refused renames since `refuseRenames`. */
export function pausesAsked(): number[] {
  return [...pauses]
}

/** Every delete of a path matching `pattern` throws `code` until `releaseRenames`, as Windows refuses to delete a held file. */
export function refuseUnlinks(pattern: RegExp, code = 'EPERM'): void {
  Object.assign(unlinks, { pattern, code })
}

/** Stops counting and refusing renames and deletes, and lets pauses block again. */
export function releaseRenames(): void {
  Object.assign(state, { codes: [], calls: 0, armed: false })
  pauses.length = 0
  Object.assign(unlinks, { pattern: null, code: '' })
  Atomics.wait = realWait
}

export function withBusyRename(fs: typeof NodeFs): typeof NodeFs {
  return {
    ...fs,
    renameSync(from: NodeFs.PathLike, to: NodeFs.PathLike): void {
      if (state.armed) {
        state.calls++
        const code = state.codes.shift()
        if (code) throw Object.assign(new Error(`${code}: rename refused`), { code })
      }
      fs.renameSync(from, to)
    },
    unlinkSync(path: NodeFs.PathLike): void {
      if (unlinks.pattern?.test(String(path))) throw Object.assign(new Error(`${unlinks.code}: delete refused`), { code: unlinks.code })
      fs.unlinkSync(path)
    }
  }
}
