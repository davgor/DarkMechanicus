import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const MAIN_DIR = fileURLToPath(new URL('..', import.meta.url))
const CALL = 'writeOmpFiles('
const COMPUTER = /\bcomputer\b/

/** Every production source file of the main process, keyed by its path relative to src/main. */
function mainSources(): [string, string][] {
  return readdirSync(MAIN_DIR, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path): [string, string] => [path.split('\\').join('/'), readFileSync(join(MAIN_DIR, path), 'utf8')])
    .sort(([a], [b]) => a.localeCompare(b))
}

/** The argument text of every `writeOmpFiles(…)` call in `text`, up to its balancing parenthesis. */
function callArguments(text: string): string[] {
  const calls: string[] = []
  for (let start = text.indexOf(CALL); start !== -1; start = text.indexOf(CALL, start + CALL.length)) {
    // The declaration `function writeOmpFiles(` is not a call.
    if (/\bfunction\s+$/.test(text.slice(Math.max(0, start - 20), start))) continue
    let depth = 1
    let end = start + CALL.length
    while (end < text.length && depth > 0) {
      if (text[end] === '(') depth += 1
      else if (text[end] === ')') depth -= 1
      end += 1
    }
    calls.push(text.slice(start + CALL.length, end - 1))
  }
  return calls
}

/** Each file whose `writeOmpFiles` calls pass `computer`. */
function computerCallers(sources: [string, string][]): string[] {
  return sources.filter(([, text]) => callArguments(text).some((args) => COMPUTER.test(args))).map(([path]) => path)
}

describe('the desktop-control overlay callers', () => {
  it('finds `computer` passed to writeOmpFiles only from the desktop-control module', () => {
    const sources = mainSources()
    const callers = computerCallers(sources)
    // The desktop-control owner (DM-1156, `desktopControl/desktopControl.ts`) is the one caller allowed to pass it.
    expect(callers.filter((path) => !path.startsWith('desktopControl/'))).toEqual([])
    expect(callers.length).toBeLessThanOrEqual(1)
  })

  it('never passes computer from the terminal start or the ordinary GUI chat start', () => {
    const sources = new Map(mainSources())
    for (const path of ['terminals/terminalSessions.ts', 'agentChat/agentChatSessions.ts']) {
      const calls = callArguments(sources.get(path) ?? '')
      expect(calls, path).toHaveLength(1)
      expect(calls[0], path).toMatch(/\{ fresh(?::[^,]+)?, role: chat\.role \}/)
      expect(calls[0], path).not.toMatch(COMPUTER)
    }
  })

  it('catches a call that passes computer, across lines and nested parentheses', () => {
    const text = [
      'export async function writeOmpFiles(userData: string, chatId: string, start: { computer?: { tempDir: string } }) {}',
      'await writeOmpFiles(deps.userData, chat.id, {',
      "  fresh: false, role: chat.role, computer: { tempDir: join(folder, 'computer') }",
      '})',
      'await writeOmpFiles(userData, chat.id, { fresh, role: chat.role })'
    ].join('\n')
    expect(callArguments(text)).toHaveLength(2)
    expect(computerCallers([['terminals/terminalSessions.ts', text]])).toEqual(['terminals/terminalSessions.ts'])
    expect(computerCallers([['desktopControl/desktopControl.ts', text]])).toEqual(['desktopControl/desktopControl.ts'])
  })
})
