/**
 * Vitest global setup, Windows only: one real supervised agent launch before any test file runs. Not shipped.
 *
 * Every agent launch on Windows starts the Windows PowerShell supervisor of `windowsAgentJob.ts`, which loads its
 * prebuilt .NET assembly. On a freshly booted CI runner the first such launch reads powershell.exe and the .NET
 * Framework from a cold disk: about 2.1 to 3.2 s (once 6.4 s) across 16 shards, where it had added up to 12.6 s to
 * whichever test launched an agent first (the claude variant of restartResume.wiring.test.ts timed out on it), while
 * later launches take about 0.3 s. That one-time cost belongs to the machine, not to any test, so it is paid here,
 * once, under its own bound.
 */
import type { TestProject } from 'vitest/node'
import { startAgentProcess, type AgentProcessExit } from '../main/agentChat/agentProcess'

const BOUND_MS = 60_000

export default async function setup(project: TestProject): Promise<void> {
  if (process.platform !== 'win32') return
  // The globals vitest gives each test worker from `define`, the supervisor's assembly among them.
  Object.assign(globalThis, project.config.defines)
  const started = Date.now()
  const child = startAgentProcess({ file: process.execPath, args: ['-e', "console.log('ready')"] })
  const lines: string[] = []
  child.onLine(line => { lines.push(line) })
  let timer: NodeJS.Timeout | undefined
  const exit = await Promise.race([
    new Promise<AgentProcessExit>(resolve => { child.onExit(resolve) }),
    new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), BOUND_MS) })
  ]).finally(() => clearTimeout(timer))
  if (exit === null) {
    await child.stop({ force: true })
    throw new Error(`The Windows agent job warm-up launch did not finish within ${BOUND_MS / 1000} s.`)
  }
  if (exit.code !== 0 || lines.join('\n') !== 'ready') {
    throw new Error(`The Windows agent job warm-up launch failed (exit ${exit.code}, output ${JSON.stringify(lines)}): ${exit.stderr}`)
  }
  console.info(`Warmed the Windows agent job supervisor with one real launch in ${Date.now() - started} ms.`)
}
