import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { win32 } from 'node:path'
import { createInterface } from 'node:readline'
import { DESKTOP_CONTROL_MUTEX } from './escHook'

// The desktop-control mutex probe (D §4). Node has no mutex API, so each DM instance runs one long-lived helper whose
// fixed C# source is bundled here, never loaded from cwd (as `src/main/agentChat/windowsAgentJob.ts` bundles its
// supervisor). On every tick it calls OpenMutex(SYNCHRONIZE) on the session's desktop-control mutex, closes the handle
// at once (so the probe never keeps the mutex alive itself) and prints `held` or `free`; each line is also its
// heartbeat. A mutex exists while any process holds a handle to it, and only the hook helper keeps one open, so `held`
// means control is on somewhere on this desktop. Any open failure other than "not found" also reads `held` (fail
// closed). It exits on stdin EOF or when the -ParentPid process ends.
const PROBE_SOURCE = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class DmMutexProbe {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr OpenMutex(uint access, bool inherit, string name);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  const uint SYNCHRONIZE = 0x00100000;
  const int ERROR_FILE_NOT_FOUND = 2;

  public static int Run(int parentPid, int tickMs) {
    Thread stdin = new Thread(() => { while (Console.In.ReadLine() != null) { } Environment.Exit(0); });
    stdin.IsBackground = true; stdin.Start();
    Thread watch = new Thread(() => {
      try { Process.GetProcessById(parentPid).WaitForExit(); } catch (Exception) { }
      Environment.Exit(0);
    });
    watch.IsBackground = true; watch.Start();
    Stopwatch clock = Stopwatch.StartNew();
    for (long tick = 1; ; tick++) {
      IntPtr handle = OpenMutex(SYNCHRONIZE, false, @"${DESKTOP_CONTROL_MUTEX}");
      int error = Marshal.GetLastWin32Error();
      bool free = handle == IntPtr.Zero && error == ERROR_FILE_NOT_FOUND;
      if (handle != IntPtr.Zero) CloseHandle(handle);
      Console.Out.Write(free ? "free\n" : "held\n");
      Console.Out.Flush();
      long wait = tick * tickMs - clock.ElapsedMilliseconds;
      if (wait > 0) Thread.Sleep((int)wait);
    }
  }
}
`

export type MutexState = 'held' | 'free'

/** One running probe helper, as `machineOwner` reads it. */
export interface MutexProbe {
  readonly pid: number
  /** Every `held` or `free` line (each one a heartbeat). Returns the unsubscribe. */
  onState(listener: (state: MutexState) => void): () => void
  /** The helper ended (or failed to start). Returns the unsubscribe. */
  onExit(listener: () => void): () => void
  /** Ends the helper; resolves once it has exited. */
  stop(): Promise<void>
}

function checkedInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Mutex probe ${name} must be a positive integer`)
  return value
}

/** The probe's launch: Windows PowerShell running the bundled source; only the two validated integers vary. */
export function mutexProbeCommand(parentPid: number, tickMs = 250): { file: string; args: string[] } {
  const script = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
${PROBE_SOURCE}
'@
} catch { [Console]::Error.WriteLine('Mutex probe setup failed: ' + $_.Exception.Message); exit 1 }
exit [DmMutexProbe]::Run(${checkedInteger('parentPid', parentPid)}, ${checkedInteger('tickMs', tickMs)})
`
  return {
    file: win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  }
}

interface MutexProbeOptions {
  /** The process whose end ends the probe (default: this one). */
  parentPid?: number
  tickMs?: number
  /** Starts the helper (default: a hidden Windows PowerShell child). */
  spawnHelper?: (file: string, args: string[]) => ChildProcessWithoutNullStreams
}

function spawnPowerShell(file: string, args: string[]): ChildProcessWithoutNullStreams {
  if (process.platform !== 'win32') throw new Error('The mutex probe runs on Windows only')
  return spawn(file, args, { stdio: 'pipe', windowsHide: true })
}

/** Starts the probe helper. Lines other than exactly `held` or `free` (Add-Type noise) are ignored. */
export function startMutexProbe(options: MutexProbeOptions = {}): MutexProbe {
  const { file, args } = mutexProbeCommand(options.parentPid ?? process.pid, options.tickMs)
  const child = (options.spawnHelper ?? spawnPowerShell)(file, args)
  const states = new Set<(state: MutexState) => void>()
  const exits = new Set<() => void>()
  let ended = false
  const end = () => {
    if (ended) return
    ended = true
    for (const listener of exits) listener()
  }
  const exited = new Promise<void>((resolve) => { child.once('exit', () => resolve()) })
  child.once('exit', end)
  child.once('error', end)
  child.stderr.resume()
  child.stdin.on('error', () => { /* The probe may already be gone; its exit reports it. */ })
  createInterface({ input: child.stdout }).on('line', (text) => {
    const state = text.trim()
    if (ended || (state !== 'held' && state !== 'free')) return
    for (const listener of states) listener(state)
  })
  return {
    pid: child.pid ?? 0,
    onState(listener) {
      states.add(listener)
      return () => { states.delete(listener) }
    },
    onExit(listener) {
      exits.add(listener)
      return () => { exits.delete(listener) }
    },
    async stop() {
      if (ended) return
      child.kill()
      await exited
    }
  }
}
