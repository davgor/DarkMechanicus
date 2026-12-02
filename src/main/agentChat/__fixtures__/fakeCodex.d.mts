/** Types of `fakeCodex.mjs`, the fake agent CLI's Codex persona, for its unit test. */
export function codexMode(argv: readonly string[]): 'codex' | 'auth' | undefined

export function codexPersona(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): 'codex' | undefined

export function codexRun(options: {
  mode: string
  argv: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  io: {
    input: NodeJS.ReadableStream
    write: (line: string | object) => void
    stderr: (text: string) => void
    exit: (code: number) => void
  }
}): (() => void) | undefined

export class CodexAppServer {
  constructor(options: {
    argv: readonly string[]
    env: Readonly<Record<string, string | undefined>>
    write: (frame: object) => void
  })
  receive(frame: object): void
}
