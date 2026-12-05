import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { goneWithin } from '../../test/goneWithin'
import { startEscHook, type EscHook, type EscHookLine, type EscKill } from './escHook'

/**
 * The real hook helper on the Windows host: Windows PowerShell compiles the bundled C# and installs a WH_KEYBOARD_LL
 * hook. The only key this file injects is the helper's own tagged self-test Escape (SendInput with its dwExtraInfo
 * tag), which the hook swallows, so no window receives anything (the DM-1042 spike's esc-probe path). It is injected
 * only after a liveness ping has come back through the hook, so the hook is known to be installed at that moment.
 * SendInput needs an input desktop: over RDP, the client must be showing the session (not minimized).
 */

const started: EscHook[] = []

afterEach(async () => {
  for (const hook of started.splice(0)) await hook.stop()
})

/** Resolves with the first line after now that passes `test`. */
function nextLine(hook: EscHook, test: (line: EscHookLine) => boolean): Promise<EscHookLine> {
  return new Promise((resolve) => {
    const unsubscribe = hook.onLine((line) => {
      if (!test(line)) return
      unsubscribe()
      resolve(line)
    })
  })
}

/** Starts the helper; `killed` resolves with its first decision, and `kills` lists every decision. */
async function startHook(): Promise<{ hook: EscHook; kills: EscKill[]; killed: Promise<EscKill> }> {
  const kills: EscKill[] = []
  let decided: (kill: EscKill) => void = () => {}
  const killed = new Promise<EscKill>((resolve) => { decided = resolve })
  const hook = await startEscHook({
    onKill: (kill) => {
      kills.push(kill)
      decided(kill)
    }
  })
  started.push(hook)
  return { hook, kills, killed }
}

describe.skipIf(process.platform !== 'win32')('the real Escape hook helper', () => {
  it('flags a tagged SendInput Escape as injected, swallows it and decides no kill', async () => {
    const { hook, kills } = await startHook()
    const ping = await nextLine(hook, (line) => line.type === 'sent' && line.kind === 1)
    expect(ping, 'SendInput refused: no input desktop (is the RDP client minimized?)').toMatchObject({ count: 2, error: 0 })
    await nextLine(hook, (line) => line.type === 'key' && line.own && line.kind === 1 && line.down)

    const escape = nextLine(hook, (line) => line.type === 'key' && line.vk === 27 && line.down)
    const sent = nextLine(hook, (line) => line.type === 'sent' && line.kind === 2)
    hook.selfTestEscape()
    expect(await sent).toEqual({ type: 'sent', kind: 2, vk: 27, count: 2, error: 0 })
    expect(await escape).toEqual({ type: 'key', vk: 27, down: true, injected: true, lowerIl: false, own: true, kind: 2 })
    // A heartbeat after the Escape: the line was seen and decided before this point.
    await nextLine(hook, (line) => line.type === 'hb')
    expect(kills).toEqual([])
  })

  it('reports its termination (TerminateProcess) as hook-exited within 200 ms', async () => {
    const { hook, kills, killed } = await startHook()
    await nextLine(hook, (line) => line.type === 'hb')
    expect(kills).toEqual([])

    // The bound measures how fast the helper's death is reported, so the clock starts at the TerminateProcess call.
    const killStart = performance.now()
    process.kill(hook.pid)
    const kill = await killed
    const reportedMs = kill.atMs - killStart
    console.log(`TerminateProcess of the helper -> hook-exited in ${reportedMs.toFixed(1)} ms`)
    expect(kill.reason).toBe('hook-exited')
    expect(reportedMs).toBeLessThanOrEqual(200)
    expect(kills).toHaveLength(1)
    expect(await goneWithin(hook.pid, 1000)).toBe(true)
  })

  it('reports a taskkill /F of the helper as exactly one hook-exited decision', async () => {
    const { hook, kills, killed } = await startHook()
    await nextLine(hook, (line) => line.type === 'hb')
    expect(kills).toEqual([])

    const taskkill = spawn('taskkill.exe', ['/PID', String(hook.pid), '/F'], { stdio: 'ignore', windowsHide: true })
    const taskkillExit = once(taskkill, 'exit')
    const kill = await killed
    const [code] = await taskkillExit
    expect(kill.reason).toBe('hook-exited')
    expect(code).toBe(0)
    expect(kills).toHaveLength(1)
    expect(await goneWithin(hook.pid, 1000)).toBe(true)
  })
})
