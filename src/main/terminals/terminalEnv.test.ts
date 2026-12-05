import { describe, expect, it } from 'vitest'
import type { DarkMechanicusCli } from '../../shared/agents/chat'
import { arbiterEnv, terminalEnv, terminalLoginEnv } from './terminalEnv'

const CLI: DarkMechanicusCli = { env: { DM_SESSION_TOKEN: 'tok' } } as unknown as DarkMechanicusCli

const envFor = (kind: 'omp' | 'claude' | 'codex' | 'antigravity' | 'custom', base: Record<string, string> = {}): Record<string, string> =>
  terminalEnv({ base, platform: 'win32', kind, cli: CLI, launcherDir: null })

describe('terminalEnv: what the CLIs read to see a true-color xterm', () => {
  it.each(['omp', 'claude', 'codex', 'custom'] as const)('sets TERM and COLORTERM for %s over the inherited values', (kind) => {
    const env = envFor(kind, { TERM: 'dumb', colorterm: '', NO_COLOR: '1' })
    expect(env['TERM']).toBe('xterm-256color')
    expect(env['COLORTERM']).toBe('truecolor')
    expect(Object.keys(env).filter((key) => key.toUpperCase() === 'COLORTERM')).toEqual(['COLORTERM'])
  })

  it('sets the hyperlink and synchronized-output switches for OMP only', () => {
    expect(envFor('omp')['PI_FORCE_HYPERLINKS']).toBe('1')
    expect(envFor('omp')['PI_FORCE_SYNC_OUTPUT']).toBe('1')
    for (const kind of ['claude', 'codex', 'custom'] as const) {
      expect(envFor(kind)['PI_FORCE_HYPERLINKS']).toBeUndefined()
      expect(envFor(kind)['PI_FORCE_SYNC_OUTPUT']).toBeUndefined()
    }
  })

  it('gives a sign-in terminal TERM and COLORTERM and no OMP switches or grant', () => {
    const env = terminalLoginEnv({ TERM: 'dumb', DM_SESSION_TOKEN: 'x' })
    expect(env).toMatchObject({ TERM: 'xterm-256color', COLORTERM: 'truecolor' })
    expect(env['PI_FORCE_HYPERLINKS']).toBeUndefined()
    expect(env['DM_SESSION_TOKEN']).toBeUndefined()
  })

  it.each(['omp', 'claude'] as const)('removes inherited terminal variables in every case for headless %s', (kind) => {
    const env = terminalEnv({
      base: { TERM: 'dumb', term: 'xterm', ColorTerm: 'truecolor', NODE_OPTIONS: '--inspect', dm_session_token: 'foreign' },
      platform: 'win32', kind, cli: CLI, launcherDir: null, headless: true
    })
    expect(Object.keys(env).some(key => /^(?:TERM|COLORTERM|NODE_OPTIONS)$/i.test(key))).toBe(false)
    expect(env['DM_SESSION_TOKEN']).toBe('tok')
    expect(env['dm_session_token']).toBeUndefined()
  })
})

it.each([true, false])('never gives a Codex chat an API key in any letter case (headless %s), only its grant', (headless) => {
  const base = { OPENAI_API_KEY: 'sk-main', openai_api_key: 'sk-lower', Codex_Api_Key: 'sk-codex', TERM: 'dumb', KEEP: 'yes' }
  const env = terminalEnv({ base, platform: 'win32', kind: 'codex', cli: CLI, launcherDir: null, ...(headless ? { headless: true as const } : {}) })
  expect(Object.keys(env).some(key => /^(?:OPENAI_API_KEY|CODEX_API_KEY)$/i.test(key))).toBe(false)
  expect(env['DM_SESSION_TOKEN']).toBe('tok')
  expect(env['KEEP']).toBe('yes')
  expect(Object.keys(env).some(key => /^TERM$/i.test(key))).toBe(!headless)
  expect(terminalEnv({ base, platform: 'win32', kind: 'claude', cli: CLI, launcherDir: null })['OPENAI_API_KEY']).toBe('sk-main')
})

it('gives only chat terminals their own naming address and never inherits one from the app environment', () => {
  const base = { DM_DESKTOP_PIPE: 'foreign', dm_session_token: 'foreign-token', dm_desktop_pipe: 'foreign-lower' }
  const cli = { ...CLI, env: { ...CLI.env, DM_DESKTOP_PIPE: 'owned-naming-pipe' } }
  const chat = terminalEnv({ base, platform: 'win32', kind: 'custom', cli, launcherDir: null })
  expect(chat['DM_DESKTOP_PIPE']).toBe('owned-naming-pipe')
  expect(Object.keys(chat).filter(key => key.toUpperCase() === 'DM_DESKTOP_PIPE')).toEqual(['DM_DESKTOP_PIPE'])
  const noChannel = terminalEnv({ base, platform: 'win32', kind: 'custom', cli: CLI, launcherDir: null })
  expect(Object.keys(noChannel).some(key => key.toUpperCase() === 'DM_DESKTOP_PIPE')).toBe(false)
  const login = terminalLoginEnv(base)
  expect(Object.keys(login).some(key => /^DM_(?:SESSION_TOKEN|DESKTOP_PIPE)$/iu.test(key))).toBe(false)
})

it('passes the browser address only from the issued CLI env and never inherits one in any letter case', () => {
  const base = { DM_BROWSER_PIPE: 'foreign-browser', dm_browser_pipe: 'foreign-lower', Dm_Browser_Pipe: 'foreign-mixed', KEEP: 'yes' }
  const issued = { ...CLI, env: { ...CLI.env, DM_BROWSER_PIPE: 'owned-browser-pipe' } }
  for (const kind of ['omp', 'claude', 'codex', 'custom'] as const) {
    const chat = terminalEnv({ base, platform: 'win32', kind, cli: issued, launcherDir: null })
    expect(Object.entries(chat).filter(([key]) => key.toUpperCase() === 'DM_BROWSER_PIPE')).toEqual([['DM_BROWSER_PIPE', 'owned-browser-pipe']])
    expect(chat['KEEP']).toBe('yes')
    const notIssued = terminalEnv({ base, platform: 'win32', kind, cli: CLI, launcherDir: null })
    expect(Object.keys(notIssued).some(key => key.toUpperCase() === 'DM_BROWSER_PIPE')).toBe(false)
    const headless = terminalEnv({ base, platform: 'win32', kind, cli: CLI, launcherDir: null, headless: true })
    expect(Object.keys(headless).some(key => key.toUpperCase() === 'DM_BROWSER_PIPE')).toBe(false)
  }
  // The naming address never stands in for the browser's, nor the reverse.
  const namingOnly = terminalEnv({ base: {}, platform: 'win32', kind: 'omp', cli: { ...CLI, env: { ...CLI.env, DM_DESKTOP_PIPE: 'naming' } }, launcherDir: null })
  expect(namingOnly['DM_BROWSER_PIPE']).toBeUndefined()
  expect(Object.keys(terminalLoginEnv(base)).some(key => key.toUpperCase() === 'DM_BROWSER_PIPE')).toBe(false)
  for (const kind of ['claude', 'omp'] as const) {
    expect(Object.keys(arbiterEnv(base, kind)).some(key => key.toUpperCase() === 'DM_BROWSER_PIPE')).toBe(false)
  }
})

describe('terminalEnv: the Skitarii mail client descriptor', () => {
  const DESCRIPTOR = 'C:\\data\\agents\\omp\\ch_1\\dm-client\\gen.json'
  const stale = { DM_SKITARII_CLIENT_DESCRIPTOR: 'stale-upper', dm_skitarii_client_descriptor: 'stale-lower', Dm_Skitarii_Client_Descriptor: 'stale-mixed' }
  const descriptorKeys = (env: Record<string, string>): string[] => Object.keys(env).filter((key) => key.toUpperCase() === 'DM_SKITARII_CLIENT_DESCRIPTOR')

  it.each([['win32', 'omp'], ['darwin', 'omp'], ['win32', 'antigravity'], ['darwin', 'antigravity']] as const)('gives a %s %s launch its own descriptor path, once, over any inherited variant', (platform, kind) => {
    const env = terminalEnv({ base: stale, platform, kind, cli: CLI, launcherDir: '/data/agents/bin/ch_1', dmClient: DESCRIPTOR })
    expect(descriptorKeys(env)).toEqual(['DM_SKITARII_CLIENT_DESCRIPTOR'])
    expect(env['DM_SKITARII_CLIENT_DESCRIPTOR']).toBe(DESCRIPTOR)
  })

  it.each(['omp', 'claude', 'codex', 'antigravity', 'custom'] as const)('passes no inherited descriptor to a %s launch that has none', (kind) => {
    expect(descriptorKeys(envFor(kind, stale))).toEqual([])
  })

  it.each(['claude', 'codex', 'cursor', 'autonomous', 'custom'] as const)('refuses a descriptor for a %s launch', (kind) => {
    expect(() => terminalEnv({ base: {}, platform: 'win32', kind, cli: CLI, launcherDir: null, dmClient: DESCRIPTOR })).toThrow(/Only an OMP or Antigravity chat/)
  })

  it('gives a sign-in terminal no descriptor in any letter case', () => {
    expect(descriptorKeys(terminalLoginEnv(stale))).toEqual([])
  })
})

describe('arbiterEnv', () => {
  it.each(['claude', 'omp'] as const)('scrubs every grant, pipe, descriptor and runtime/terminal variant for %s', kind => {
    const base = Object.freeze({
      DM_SESSION_TOKEN: 'foreign', dm_session_token: 'lower',
      DM_DESKTOP_PIPE: 'pipe', Dm_Desktop_Pipe: 'mixed',
      DM_SKITARII_CLIENT_DESCRIPTOR: 'descriptor', dm_skitarii_client_descriptor: 'lower',
      ELECTRON_RUN_AS_NODE: '1', electron_enable_logging: '1', Electron_Custom: '1',
      NODE_OPTIONS: '--inspect', node_options: '--require=foreign',
      TERM: 'xterm', term: 'dumb', COLORTERM: 'truecolor', ColorTerm: 'other',
      Path: 'C:\\runtime', HOME: '/home/test', ANTHROPIC_API_KEY: 'fixture-key', OMITTED: undefined
    })
    const env = arbiterEnv(base, kind)
    expect(env).toEqual({
      Path: base.Path, HOME: base.HOME, ANTHROPIC_API_KEY: base.ANTHROPIC_API_KEY,
      ...(kind === 'claude' ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : { PI_FORCE_HYPERLINKS: '1', PI_FORCE_SYNC_OUTPUT: '1' })
    })
    expect(env).not.toBe(base)
    expect(base.DM_SESSION_TOKEN).toBe('foreign')
  })

  it('overrides inherited kind constants case-insensitively without adding a dm launcher', () => {
    expect(arbiterEnv({ claude_code_disable_auto_memory: '0', PATH: '/usr/bin' }, 'claude'))
      .toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', PATH: '/usr/bin' })
    expect(arbiterEnv({ pi_force_hyperlinks: '0', Pi_Force_Sync_Output: '0' }, 'omp'))
      .toEqual({ PI_FORCE_HYPERLINKS: '1', PI_FORCE_SYNC_OUTPUT: '1' })
  })
})

describe('terminalEnv: the session manifest (DM_HOST_SESSIONS)', () => {
  const MANIFEST = 'C:\\data\\agents\\antigravity\\ch_1\\host-sessions.json'
  const names = (env: Record<string, string>): string[] => Object.keys(env).filter((key) => key.toUpperCase() === 'DM_HOST_SESSIONS')

  it.each([true, false])('names the chat\'s own manifest once, over any inherited variant (headless %s)', (headless) => {
    const base = { DM_HOST_SESSIONS: 'C:\\other\\a.json', dm_host_sessions: 'C:\\other\\b.json' }
    const env = terminalEnv({ base, platform: 'win32', kind: 'antigravity', cli: CLI, launcherDir: null, hostSessions: MANIFEST, ...(headless ? { headless: true as const } : {}) })
    expect(names(env)).toEqual(['DM_HOST_SESSIONS'])
    expect(env['DM_HOST_SESSIONS']).toBe(MANIFEST)
  })

  it.each(['omp', 'claude', 'codex', 'antigravity', 'custom'] as const)('passes no inherited manifest to a %s launch that has none, nor to a sign-in terminal or arbiter', (kind) => {
    const base = { DM_HOST_SESSIONS: 'C:\\other\\a.json', dm_host_sessions: 'C:\\other\\b.json' }
    expect(names(terminalEnv({ base, platform: 'win32', kind, cli: CLI, launcherDir: null }))).toEqual([])
    expect(names(terminalLoginEnv(base))).toEqual([])
    expect(names(arbiterEnv(base, 'omp'))).toEqual([])
  })
})
