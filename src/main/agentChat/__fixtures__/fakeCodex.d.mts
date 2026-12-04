/** Types of `fakeCodex.mjs`, the fake agent CLI's Codex persona, for its unit test. */
export function codexMode(argv: readonly string[]): 'codex' | 'auth' | undefined

export function codexPersona(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): 'codex' | undefined

/** A live smoke prompt's one command as the rehearsal runs and shows it (`FAKE_CODEX_REHEARSE`); null for any other. */
export function rehearsalCommand(text: string, instructions?: string, platform?: NodeJS.Platform): {
  file: string
  args: string[]
  command: string
  action: string
  kind: 'listing' | 'capabilities'
} | null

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
