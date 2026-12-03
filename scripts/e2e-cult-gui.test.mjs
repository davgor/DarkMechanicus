import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  charterText,
  cultDefinition,
  cultEnv,
  descendants,
  endProblem,
  eventKinds,
  frozen,
  ledgerProblem,
  parseArgs,
  pickModel,
  pngSize,
  sessionCost,
  terminalMembers,
  watchVerdict,
  wrapperSource
} from './e2e-cult-gui.mjs'

describe('cultEnv', () => {
  it('scrubs the shell session variables and points the Dark Mechanicus home at the temp root', () => {
    const env = cultEnv({ HOME: '/Users/me', PATH: '/bin', OMP_BASH_SESSION: '1', PI_SESSION_FILE: 'x', DM_SESSION_TOKEN: 't',
      dm_desktop_pipe: 'p', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', DARKMECHANICUS_HOME: '/real', GONE: undefined }, '/tmp/root')
    expect(env).toEqual({ HOME: '/Users/me', PATH: '/bin', DARKMECHANICUS_HOME: join('/tmp/root', 'dm-home') })
  })
})

describe('parseArgs', () => {
  it('defaults the model to Haiku 5.5 and resolves --out', () => {
    expect(parseArgs([]).model).toBe('anthropic/claude-haiku-5-5')
    const parsed = parseArgs(['--out', 'some/dir', '--model', 'openai-codex/gpt-6-luna'])
    expect(parsed.out).toBe(resolve('some/dir'))
    expect(parsed.model).toBe('openai-codex/gpt-6-luna')
  })

  it('refuses a flag without a value and an unknown flag', () => {
    expect(() => parseArgs(['--out'])).toThrow('--out needs a value')
    expect(() => parseArgs(['--out', '--model'])).toThrow('--out needs a value')
    expect(() => parseArgs(['--steps', 'a'])).toThrow('Unknown option --steps')
  })
})

describe('the cult', () => {
  it('founds a General sanctum cult for one acolyte that publishes hello.html, then concludes', () => {
    const definition = cultDefinition('anthropic/claude-haiku-5-5')
    expect(definition).toMatchObject({ scope: 'sanctum', folderPath: null, archetype: 'general', defaultCap: 1, magosModelId: 'anthropic/claude-haiku-5-5' })
    for (const phrase of ['cult_summon_acolyte', 'hello.html', 'cult_shrine', 'cult_conclude_service', 'cult_conclude_run', 'anthropic/claude-haiku-5-5']) {
      expect(charterText('anthropic/claude-haiku-5-5')).toContain(phrase)
    }
  })

  it('picks the wanted model when offered, else the cheapest priced one, else none', () => {
    const options = [{ id: 'apple/on-device', tier: 'unpriced' }, { id: 'a/cheap', tier: 'low' }, { id: 'a/wanted', tier: 'normal' }]
    expect(pickModel(options, 'a/wanted')).toBe('a/wanted')
    expect(pickModel(options, 'a/missing')).toBe('a/cheap')
    expect(pickModel([{ id: 'apple/on-device', tier: 'unpriced' }], 'a/missing')).toBeNull()
  })
})

describe('ledgerProblem', () => {
  it('treats a missing or empty ledger as empty', () => {
    expect(ledgerProblem(null)).toBeNull()
    expect(ledgerProblem('{"processes":[],"grants":[]}')).toBeNull()
  })

  it('names what a ledger still holds', () => {
    const text = JSON.stringify({ processes: [{ runId: 'r', chatId: 'c', pid: 3 }], grants: [] })
    expect(ledgerProblem(text)).toContain('1 process(es) and 0 grant(s)')
  })
})

describe('process tree', () => {
  const ps = [
    '  100     1 /Applications/Electron app.cjs',
    '  101   100 Electron Helper (Renderer)',
    '  102   100 /Users/me/.local/bin/omp --mode rpc-ui --cwd /s --session-dir /x',
    '  103   102 /bin/zsh -c sleep 1',
    '  104   100 /Users/me/.local/bin/omp --session-dir /y',
    '  200     1 /Users/me/.local/bin/omp',
    'garbage'
  ].join('\n')

  it('lists every descendant of the app, not other processes', () => {
    expect(descendants(ps, 100).map((row) => row.pid)).toEqual([101, 102, 103, 104])
  })

  it('flags an omp run outside rpc-ui as a terminal member', () => {
    expect(terminalMembers(descendants(ps, 100)).map((row) => row.pid)).toEqual([104])
  })
})

describe('sessionCost', () => {
  it('sums the assistant usage cost and skips torn or costless lines', () => {
    const text = [
      JSON.stringify({ type: 'message', message: { role: 'assistant', usage: { cost: { total: 0.25 } } } }),
      JSON.stringify({ type: 'message', message: { role: 'user' } }),
      JSON.stringify({ type: 'message', message: { role: 'assistant', usage: { cost: { total: 0.5 } } } }),
      JSON.stringify({ type: 'message', message: { usage: { cost: {} } } }),
      '{"message":{"usage":{"cost":{"total":9'
    ].join('\n')
    expect(sessionCost(text)).toBeCloseTo(0.75)
  })
})

describe('run assertions', () => {
  it('counts a countdown as frozen only when it is styled frozen and unchanged', () => {
    expect(frozen({ text: '9m 1s left', frozen: true }, { text: '9m 1s left', frozen: true })).toBe(true)
    expect(frozen({ text: '9m 1s left', frozen: true }, { text: '9m left', frozen: true })).toBe(false)
    expect(frozen({ text: '9m 1s left', frozen: false }, { text: '9m 1s left', frozen: true })).toBe(false)
    expect(frozen({ text: '', frozen: true }, { text: '', frozen: true })).toBe(false)
  })

  it('reads the event kinds of a pipeline in order', () => {
    expect(eventKinds([{ kind: 'event', eventKind: 'paused' }, { kind: 'message', eventKind: null }, { kind: 'event', eventKind: 'resumed' }]))
      .toEqual(['paused', 'resumed'])
  })

  it('accepts a run ended completed or stopped only', () => {
    expect(endProblem({ state: 'ended', endReason: 'completed' })).toBeNull()
    expect(endProblem({ state: 'ended', endReason: 'stopped' })).toBeNull()
    expect(endProblem({ state: 'ended', endReason: 'killed' })).toBe('the run ended killed')
    expect(endProblem({ state: 'running', endReason: null })).toBe('the run is running, not ended')
  })
})

describe('pngSize', () => {
  it('reads the IHDR size and refuses anything else', () => {
    const header = Buffer.alloc(24)
    header.writeUInt32BE(0x89504e47, 0)
    header.write('IHDR', 12, 'latin1')
    header.writeUInt32BE(1440, 16)
    header.writeUInt32BE(900, 20)
    expect(pngSize(header)).toEqual({ width: 1440, height: 900 })
    expect(() => pngSize(Buffer.alloc(10))).toThrow('Not a PNG.')
  })
})

describe('wrapperSource', () => {
  it('counts node-pty spawns before main loads and answers them on request', () => {
    const source = wrapperSource({ repo: '/repo', main: '/repo/out/main/index.js', version: '1.2.3' })
    expect(source).toContain("app.setVersion(\"1.2.3\")")
    expect(source.indexOf('pty.spawn = ')).toBeLessThan(source.indexOf('require("/repo/out/main/index.js")'))
    expect(source).toContain("if (message === 'ptys') process.send({ type: 'ptys', spawns: ptySpawns })")
  })
})

describe('watchVerdict', () => {
  const good = { tab: 'Scribewatch only', selected: true, watchOnly: 'true', label: 'Scribe chat', composer: false, refused: false, rows: 3 }
  it('accepts the watch-only GUI chat rendering its transcript', () => {
    expect(watchVerdict(good, 'Scribe')).toBe(true)
  })
  it('refuses a refusal, an empty transcript, an interactive chat or a missing tab', () => {
    expect(watchVerdict({ ...good, refused: true }, 'Scribe')).toBe(false)
    expect(watchVerdict({ ...good, rows: 0 }, 'Scribe')).toBe(false)
    expect(watchVerdict({ ...good, watchOnly: null }, 'Scribe')).toBe(false)
    expect(watchVerdict({ tab: null, section: false }, 'Scribe')).toBe(false)
  })
})
