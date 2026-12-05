import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  GUARD_POLL_BOUND_MS, GUARD_REASON, LAUNCH_CAPS, SMOKE_BOUNDS, classifyDmProcesses, compareVersions, guardPollOk, guardStart, guardStep, liveDriven,
  maskHome, parseSmokeArgs, pollGaps, sessionCost, shimExtraArgs, smokePrompts
} from './desktop-live-smoke.mjs'

const FIXTURE = 4100
const run = (events, state = guardStart(FIXTURE)) => events.reduce(({ state: current, kills }, event) => {
  const { state: next, kill } = guardStep(current, event)
  return { state: next, kills: kill === null ? kills : [...kills, kill] }
}, { state, kills: [] })
const sample = (pid, at) => ({ type: 'sample', pid, at, hwnd: pid * 10 })

describe('foreground guard arming (DM-1169 c3)', () => {
  it('neither arms nor kills while the enable confirmation and the relaunch hold the foreground before control is active', () => {
    const { state, kills } = run([sample(20240, 1), sample(9000, 2), sample(FIXTURE, 3), sample(9000, 4)])
    expect(state.armed).toBe(false)
    expect(kills).toEqual([])
  })

  it('stays unarmed once control is active until the fixture is in front, then arms at that sample', () => {
    const { state, kills } = run([{ type: 'control', active: true }, sample(9000, 10), sample(9000, 20), sample(FIXTURE, 30)])
    expect(kills).toEqual([])
    expect(state).toMatchObject({ armed: true, armedAt: 30 })
  })

  it('keeps an armed guard quiet while the fixture stays in front', () => {
    const { state, kills } = run([{ type: 'control', active: true }, sample(FIXTURE, 1), sample(FIXTURE, 51), sample(FIXTURE, 101)])
    expect(state.armed).toBe(true)
    expect(kills).toEqual([])
  })

  it('kills once, with foreground-left-fixture, at the first sample naming another window', () => {
    const { state, kills } = run([{ type: 'control', active: true }, sample(FIXTURE, 1), sample(20240, 51), sample(777, 101)])
    expect(kills).toEqual([{ reason: GUARD_REASON, at: 51, pid: 20240, hwnd: 202400 }])
    expect(state.tripped?.reason).toBe('foreground-left-fixture')
    expect(state.armed).toBe(false)
  })

  it('does nothing once disarmed (before the smoke\'s own Stop and crash steps)', () => {
    const { state, kills } = run([{ type: 'control', active: true }, sample(FIXTURE, 1), { type: 'disarm' }, sample(9000, 2), { type: 'control', active: true }, sample(FIXTURE, 3), sample(9000, 4)])
    expect(kills).toEqual([])
    expect(state).toMatchObject({ armed: false, disarmed: true })
  })

  it('drops its arming when control stops being active', () => {
    const { state, kills } = run([{ type: 'control', active: true }, sample(FIXTURE, 1), { type: 'control', active: false }, sample(9000, 2)])
    expect(kills).toEqual([])
    expect(state.armed).toBe(false)
  })
})

describe('lock-awareness classification (DM-1169 c3)', () => {
  const built = '0.109.0'

  it('counts the person\'s installed DM at the same version without a mutex probe as not lock-aware', () => {
    const [row] = classifyDmProcesses([{ pid: 20240, name: 'DarkMechanicus.exe', exePath: 'C:\\DM\\DarkMechanicus.exe', version: '0.109.0', mutexProbe: false }], built)
    expect(row).toMatchObject({ pid: 20240, version: '0.109.0', lockAware: false })
    expect(row.reason).toMatch(/mutex-probe/)
  })

  it('counts a newer or equal version with a live mutex probe as lock-aware, and an older one with a probe as not', () => {
    const rows = classifyDmProcesses([
      { pid: 1, name: 'DarkMechanicus.exe', version: '0.109.0.0', mutexProbe: true },
      { pid: 2, name: 'DarkMechanicus.exe', version: '0.110.0', mutexProbe: true },
      { pid: 3, name: 'DarkMechanicus.exe', version: '0.108.9', mutexProbe: true }
    ], built)
    expect(rows.map((row) => row.lockAware)).toEqual([true, true, false])
  })

  it('counts an unknown version (a dev Electron instance) as not lock-aware', () => {
    const [row] = classifyDmProcesses([{ pid: 5, name: 'electron.exe', exePath: null, version: null, mutexProbe: true }], built)
    expect(row.lockAware).toBe(false)
    expect(row.reason).toMatch(/unknown/)
  })

  it('compares dotted versions numerically', () => {
    expect(compareVersions('0.109.0', '0.109.0.0')).toBe(0)
    expect(compareVersions('0.110.0', '0.109.9')).toBeGreaterThan(0)
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('dev', '0.1.0')).toBeNull()
  })
})

describe('foreground guard poll bound (DM-1169 c3)', () => {
  it('holds the watcher\'s gaps to what it read', () => {
    expect(pollGaps([{ at: 0 }, { at: 50 }, { at: 140 }, { at: 190 }])).toEqual({ count: 4, maxGapMs: 90 })
    expect(pollGaps([])).toEqual({ count: 0, maxGapMs: 0 })
  })

  it('fails the guard\'s poll check when a required guard\'s armed reads drift past the bound, and passes an unrequired one', () => {
    expect(guardPollOk({ required: true, armedSamples: { count: 10, maxGapMs: GUARD_POLL_BOUND_MS } })).toBe(true)
    expect(guardPollOk({ required: true, armedSamples: { count: 10, maxGapMs: GUARD_POLL_BOUND_MS + 1 } })).toBe(false)
    expect(guardPollOk({ required: true })).toBe(false)
    expect(guardPollOk({ required: false })).toBe(true)
  })

  it('re-evaluates the committed live run 2 record through the poll check: its armed reads stayed within the bound', () => {
    const record = JSON.parse(readFileSync(new URL('../docs/reports/desktop-live-smoke.json', import.meta.url), 'utf8'))
    expect(record.guard.required).toBe(true)
    expect(record.guard.armedSamples).toEqual({ count: 143, maxGapMs: 84 })
    expect(guardPollOk(record.guard)).toBe(true)
    expect(record.checks.guardPoll).toBe(true)
  })
})

describe('smoke helpers', () => {
  it('sums the assistant messages\' cost in an omp session file and skips everything else', () => {
    const lines = [
      JSON.stringify({ type: 'session', id: 'x' }),
      JSON.stringify({ type: 'message', message: { role: 'assistant', usage: { cost: { total: 0.0023 } } } }),
      'not json',
      JSON.stringify({ type: 'message', message: { role: 'user', usage: { cost: { total: 9 } } } }),
      JSON.stringify({ type: 'message', message: { role: 'assistant', usage: { cost: { total: 0.0007 } } } })
    ].join('\n')
    expect(sessionCost(lines)).toBeCloseTo(0.003, 10)
  })

  it('caps only GUI launches, keeping a model or thinking the app named', () => {
    expect(shimExtraArgs(['--version'], LAUNCH_CAPS)).toEqual([])
    expect(shimExtraArgs(['usage', '--json'], LAUNCH_CAPS)).toEqual([])
    expect(shimExtraArgs(['--mode', 'rpc-ui'], LAUNCH_CAPS)).toEqual(['--model', LAUNCH_CAPS.model, '--thinking', LAUNCH_CAPS.thinking, '--max-time', '5m', '--max-cost', LAUNCH_CAPS.maxCost])
    expect(shimExtraArgs(['--mode', 'rpc-ui', '--model', 'x/y', '--thinking', 'high'], LAUNCH_CAPS)).toEqual(['--max-time', '5m', '--max-cost', LAUNCH_CAPS.maxCost])
    // Three capped GUI launches per run; only the launches that receive the fixed prompts spend.
    expect(Object.keys(smokePrompts('T', false)).length * Number(LAUNCH_CAPS.maxCost)).toBeLessThanOrEqual(SMOKE_BOUNDS.costUsd)
  })

  it('names only the fixture window in the live drive prompt', () => {
    const { first, drive } = smokePrompts('DM e2e desktop fixture 42', false)
    expect(drive).toContain('"DM e2e desktop fixture 42"')
    expect(drive).not.toMatch(/Dark Mechanicus desktop control|\bdisplay\b/)
    expect(first).toMatch(/Do not call any tool/)
    expect(smokePrompts('T', true).drive).toBe('[computer title="T"]')
  })

  it('reads the fixture driven only with a click and "hello"', () => {
    expect(liveDriven({ clicks: 1, text: 'hello' }).ok).toBe(true)
    expect(liveDriven({ clicks: 0, text: 'hello' }).ok).toBe(false)
    expect(liveDriven({ clicks: 2, text: 'hell' }).ok).toBe(false)
    expect(liveDriven(null).ok).toBe(false)
  })

  it('masks the home folder in every string of the record', () => {
    expect(maskHome({ a: 'C:\\Users\\me\\x', b: [1, 'C:\\Users\\me'] }, 'C:\\Users\\me')).toEqual({ a: '<HOME>\\x', b: [1, '<HOME>'] })
  })

  it('needs --out and exactly one of --rehearse and --live', () => {
    expect(parseSmokeArgs(['--out', 'o', '--rehearse']).rehearse).toBe(true)
    expect(parseSmokeArgs(['--out', 'o', '--live']).rehearse).toBe(false)
    expect(() => parseSmokeArgs(['--out', 'o'])).toThrow(/--rehearse \| --live/)
    expect(() => parseSmokeArgs(['--out', 'o', '--rehearse', '--live'])).toThrow()
  })
})
