/** Types of `fakeAntigravity.mjs`, the fake agent CLI's Antigravity persona, for its unit test. */
export function antigravityMode(argv: readonly string[]): 'acp' | undefined

export function antigravityLog(argv: readonly string[]): { skipPermissions: boolean }

export function antigravityRun(options: {
  mode: string | undefined
  io: {
    input: NodeJS.ReadableStream
    write: (line: string | object) => void
  }
}): (() => void) | undefined
