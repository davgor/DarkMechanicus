import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compileAgentJobAssembly } from '../../../scripts/agentJobAssembly.mjs'
import { removeScratch } from '../../test/removeScratch'
import { windowsAgentJob } from './windowsAgentJob'

const CLI = resolve('src/main/agentChat/__fixtures__/fakeAgentCli.mjs')
let scratch: string
const children: { child: ChildProcessWithoutNullStreams; closed: Promise<number | null> }[] = []
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'dm-job-frame-')) })
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const { child, closed } of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
  removeScratch(scratch)
})

/** A job's stdin split into its assembly frame ('DMA1', length, assembly) and the launch frame after it. */
function frames(stdin: Buffer): { assemblyFrame: Buffer; launch: Buffer } {
  const end = 8 + stdin.readUInt32LE(4)
  return { assemblyFrame: stdin.subarray(0, end), launch: stdin.subarray(end) }
}

/** The assembly frame for `assembly`, as windowsAgentJob writes it. */
function assemblyFrame(assembly: Buffer): Buffer {
  const header = Buffer.from('DMA1\0\0\0\0', 'latin1')
  header.writeUInt32LE(assembly.length, 4)
  return Buffer.concat([header, assembly])
}

/** `args` with the supervisor script edited by `edit`. */
function withScript(args: string[], edit: (script: string) => string): string[] {
  const index = args.indexOf('-EncodedCommand') + 1
  const script = Buffer.from(args[index], 'base64').toString('utf16le')
  const edited = args.slice()
  edited[index] = Buffer.from(edit(script), 'utf16le').toString('base64')
  expect(edited[index]).not.toBe(args[index])
  return edited
}

/** `open` keeps stdin open after the frame, for a test that ends it itself. */
function launch(stdin: Buffer, { args = windowsAgentJob(process.execPath, [CLI]).args, open = false } = {}) {
  const job = windowsAgentJob(process.execPath, [CLI])
  const child = spawn(job.file, args, { cwd: scratch, env: { ...process.env, FAKE_AGENT_LOG: join(scratch, 'fake.jsonl') }, stdio: 'pipe', windowsHide: true })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (data: Buffer) => { stdout += data.toString() })
  child.stderr.on('data', (data: Buffer) => { stderr += data.toString() })
  child.stdin.on('error', () => { /* Malformed-frame rejection may close stdin before the writer finishes. */ })
  const closed = new Promise<number | null>((resolveClose, reject) => {
    child.once('error', reject)
    child.once('close', resolveClose)
  })
  children.push({ child, closed })
  if (open) child.stdin.write(stdin)
  else child.stdin.end(stdin)
  return { child, closed, output: () => ({ stdout, stderr }) }
}

it('keeps the supervisor command fixed and below the Windows limit for full-size launch data', () => {
  const small = windowsAgentJob(process.execPath, [])
  const room = 32766 - (process.execPath.length + 5)
  const large = windowsAgentJob(process.execPath, ['猫'.repeat(room)])
  expect(large.args).toEqual(small.args)
  expect([large.file, ...large.args].join(' ').length).toBeLessThan(32767)
  expect(frames(large.stdin).assemblyFrame).toEqual(frames(small.stdin).assemblyFrame)
  const { launch: frame } = frames(large.stdin)
  expect(frame.toString('latin1', 0, 4)).toBe('DMJ1')
  const fileLength = frame.readUInt32LE(4)
  const command = frame.subarray(12 + fileLength).toString('utf8')
  expect(command.length).toBe(32766)
  expect(frame.readUInt32LE(8)).toBe(Buffer.byteLength(command))
  expect(() => windowsAgentJob(process.execPath, ['a'.repeat(room + 1)])).toThrow('CreateProcess limit')
  expect(() => windowsAgentJob('bad\0file', [])).toThrow('contains NUL')
})

it('frames the build-time assembly ahead of the launch data and never compiles C# at launch', () => {
  vi.stubGlobal('__DM_AGENT_JOB_ASSEMBLY__', Buffer.from('prebuilt assembly').toString('base64'))
  const job = windowsAgentJob(process.execPath, [CLI])
  expect(frames(job.stdin).assemblyFrame).toEqual(assemblyFrame(Buffer.from('prebuilt assembly')))
  const script = Buffer.from(job.args[job.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le')
  expect(script).toContain('[Reflection.Assembly]::Load(')
  expect(script).not.toMatch(/Add-Type|TypeDefinition|csc/i)
})

it('starts Windows PowerShell from SystemRoot, or from C:\\Windows when SystemRoot is unset', () => {
  vi.stubEnv('SystemRoot', 'D:\\Win')
  expect(windowsAgentJob(process.execPath, []).file).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  vi.stubEnv('SystemRoot', undefined)
  expect(windowsAgentJob(process.execPath, []).file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

describe.runIf(process.platform === 'win32')('native exact-read launch framing', () => {
  it.each([false, true])('preserves immediate JSONL and EOF without prefetch (forced short reads: %s)', async (shortReads) => {
    const job = windowsAgentJob(process.execPath, [CLI])
    const jsonl = '{"type":"prompt","message":"immediate 猫"}\n'
    let { stdin, args } = job
    if (shortReads) {
      // Force both production accumulation loops, PowerShell's over the assembly and the assembly's own over the launch
      // frame, through real reads of at most three bytes.
      const source = readFileSync('src/main/agentChat/ownedAgentJob.cs', 'utf8')
      expect(source).toContain('(uint)(length - offset)')
      const assembly = compileAgentJobAssembly(source.replace('(uint)(length - offset)', '(uint)Math.Min(3, length - offset)'))
      stdin = Buffer.concat([assemblyFrame(assembly), frames(job.stdin).launch])
      args = withScript(args, script => script.replace('$length - $offset)', '[Math]::Min(3, $length - $offset))'))
    }
    const harness = launch(Buffer.concat([stdin, Buffer.from(jsonl)]), { args })
    expect(await harness.closed).toBe(0)
    expect(harness.output()).toEqual({ stdout: `fake-tui ready session_T1\n${jsonl}`, stderr: '' })
    const record = JSON.parse(readFileSync(join(scratch, 'fake.jsonl'), 'utf8')) as { pid: number }
    expect(() => process.kill(harness.child.pid!, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }))
    expect(() => process.kill(record.pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }))
  })

  it('exits with the CLI within a second of its EOF, never holding the stop in .NET shutdown', async () => {
    const harness = launch(windowsAgentJob(process.execPath, [CLI]).stdin, { open: true })
    await once(harness.child.stdout, 'data')
    const eof = Date.now()
    harness.child.stdin.end()
    expect(await harness.closed).toBe(0)
    // `[Environment]::Exit` held every stop for about 2.3 s; PowerShell's own exit takes tens of milliseconds.
    expect(Date.now() - eof).toBeLessThan(1_000)
  })
})

/** Each turns a valid job stdin into a malformed one; the expected stderr names what was wrong. */
const badFrames: [string, (stdin: Buffer) => Buffer, string][] = [
  ['truncated assembly header', (stdin) => stdin.subarray(0, 5), 'setup failed: Truncated Windows agent job assembly frame'],
  ['bad assembly magic', (stdin) => { stdin[3] = 0x32; return stdin }, 'setup failed: Invalid Windows agent job assembly frame header'],
  ['oversized assembly length', (stdin) => { stdin.writeUInt32LE(1024 * 1024 + 1, 4); return stdin.subarray(0, 8) },
    'setup failed: Invalid Windows agent job assembly frame header'],
  ['truncated assembly', (stdin) => stdin.subarray(0, frames(stdin).assemblyFrame.length - 1), 'setup failed: Truncated Windows agent job assembly frame'],
  ['assembly that is no .NET image', (stdin) => { frames(stdin).assemblyFrame.fill(0x41, 8); return stdin }, 'setup failed:'],
  ['truncated launch header', (stdin) => stdin.subarray(0, frames(stdin).assemblyFrame.length + 5), 'failed: Truncated Windows agent launch frame'],
  ['bad launch magic', (stdin) => { frames(stdin).launch[0] = 0; return stdin }, 'failed: Invalid Windows agent launch frame header'],
  ['zero launch length', (stdin) => { frames(stdin).launch.writeUInt32LE(0, 4); return stdin }, 'failed: Invalid Windows agent launch frame header'],
  ['oversized launch length', (stdin) => {
    const { assemblyFrame: assembly, launch: frame } = frames(stdin)
    frame.writeUInt32LE(32766 * 3 + 1, 8)
    return Buffer.concat([assembly, frame.subarray(0, 12)])
  }, 'failed: Invalid Windows agent launch frame header'],
  ['truncated launch payload', (stdin) => stdin.subarray(0, -1), 'failed: Truncated Windows agent launch frame'],
  ['invalid UTF8', (stdin) => { frames(stdin).launch[12] = 255; return stdin }, 'failed: Unable to translate bytes'],
  ['embedded NUL', (stdin) => { frames(stdin).launch[12] = 0; return stdin }, 'failed: Invalid Windows agent launch frame payload']
]

describe.runIf(process.platform === 'win32')('malformed supervisor stdin', () => {
  it.each(badFrames)('rejects %s before starting the CLI', async (_name, corrupt, error) => {
    const harness = launch(corrupt(windowsAgentJob(process.execPath, [CLI]).stdin))
    expect(await harness.closed).toBe(1)
    expect(harness.output().stdout).toBe('')
    expect(harness.output().stderr).toContain(`Windows agent job ${error}`)
    expect(existsSync(join(scratch, 'fake.jsonl'))).toBe(false)
    expect(() => process.kill(harness.child.pid!, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }))
  })

  it('refuses to start any CLI from a build that carries no assembly, never compiling one instead', async () => {
    vi.stubGlobal('__DM_AGENT_JOB_ASSEMBLY__', '')
    const harness = launch(windowsAgentJob(process.execPath, [CLI]).stdin)
    expect(await harness.closed).toBe(1)
    expect(harness.output()).toEqual({ stdout: '', stderr: expect.stringContaining('Windows agent job setup failed: This build carries no Windows agent job assembly') })
    expect(existsSync(join(scratch, 'fake.jsonl'))).toBe(false)
  })
})
