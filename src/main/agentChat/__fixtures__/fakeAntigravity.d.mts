/** Types of `fakeAntigravity.mjs`, the fake agent CLI's Antigravity persona, for its unit test. */
export function antigravityMode(argv: readonly string[], env?: Readonly<Record<string, string | undefined>>): 'acp' | 'version' | 'auth' | 'mcp' | 'tui' | undefined

export function antigravityLog(argv: readonly string[]): { skipPermissions: boolean }

export function antigravityRun(options: {
  mode: string | undefined
  argv?: readonly string[]
  env?: Readonly<Record<string, string | undefined>>
  io: {
    input: NodeJS.ReadableStream
    write: (line: string | object) => void
    stderr?: (text: string) => void
    exit?: (code: number) => void
  }
}): (() => void) | undefined
