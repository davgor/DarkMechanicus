import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeAgentFixture } from './agentChatRig'

/**
 * A fake Codex app-server that, like the one the DM-1094 probe saw, does not exit when its stdin ends, and runs a child
 * of its own: only a process-tree kill (`processTree.ts`, `taskkill /t /f` on Windows) ends both. Each run appends
 * `{ pid, grandchild }` to `log`. The fixture replaces the rig's fake CLI (`agentChatRig`'s `fixture`).
 */
export function lingeringCodex(directory: string): { fixture: string; log: string } {
  const fixture = join(directory, 'lingering-codex.mjs'), log = join(directory, 'codex-tree.jsonl')
  writeFileSync(fixture, [
    "import { spawn } from 'node:child_process'",
    "import { appendFileSync } from 'node:fs'",
    "import { pathToFileURL } from 'node:url'",
    "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })",
    `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, grandchild: grandchild.pid }) + '\\n')`,
    'setInterval(() => {}, 1000)',
    // The fake CLI's path is only known at run time (this checkout), as in `fakeAgentShim`'s generated launcher.
    `await import(pathToFileURL(${JSON.stringify(fakeAgentFixture)}).href)`
  ].join('\n'))
  return { fixture, log }
}

/** Every pid a lingering Codex run logged: the app-server and its child. */
export function codexTreePids(log: string): number[] {
  return readFileSync(log, 'utf8').trim().split(/\r?\n/).flatMap(line => {
    const { pid, grandchild } = JSON.parse(line) as { pid: number; grandchild: number }
    return [pid, grandchild]
  })
}
