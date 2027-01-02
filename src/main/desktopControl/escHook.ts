import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { win32 } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import type { HeldButton } from './desktopHelper'
import { shouldKill } from './escDecision'

/** The session-scoped mutex the hook helper holds while desktop control is on (D §4): one owner per desktop. */
export const DESKTOP_CONTROL_MUTEX = String.raw`Local\DarkMechanicus.DesktopControl`

// The physical-ESC hook helper, ported from the DM-1042 spike (`scripts/spike/desktop/esc-hook.ps1`). Its fixed C#
// source is bundled here, never loaded from cwd (as `src/main/agentChat/windowsAgentJob.ts` bundles its supervisor).
// A WH_KEYBOARD_LL hook on its own thread pumps that thread's message loop and prints one JSON line per event:
//   {"type":"mutex","state":"owned"|"already-owned","abandoned":..}  always the first line: it opened or created the
//     session's desktop-control mutex and `WaitOne(0)` decided ownership (abandoned: the previous holder died). On
//     `already-owned` it closes its handle and exits at once, before any hook. It holds the mutex until it exits.
//   {"type":"ready","pid":..,"hook":true|false,"error":..}  hook installed (false: SetWindowsHookEx failed; it exits)
//   {"type":"key","vk":27,"down":..,"injected":..,"lowerIl":..,"own":..,"kind":..}  every Escape and own-tagged key
//   {"type":"hb","n":..}  a WM_TIMER on the hook thread: the thread that runs the hook is pumping
//   {"type":"sent","kind":..,"vk":..,"count":..,"error":..}  it injected a tagged key (count < 2: SendInput's error)
//   {"type":"released","count":..,"error":..}  it answered `release`: the button is up (count 0: SendInput's error)
//   {"type":"exit","why":".."}  the hook is removed and the helper is ending
// It never logs a key other than Escape and its own tagged keys, so the person's typing reaches no log. Own-tagged keys
// carry dwExtraInfo = 0x444D << 48 | kind << 32 | helper pid (kind 1 = liveness ping on the unassigned VK 0xE8, kind 2
// = self-test Escape); the hook swallows them, so they reach no window. The pings prove the hook itself is still
// installed: Windows removes a low-level hook silently when its callback overruns LowLevelHooksTimeout.
// stdin commands, one per line: `esc` (send a tagged self-test Escape), `release left` or `release right` (let go of a
// mouse button that a terminated desktop helper left pressed, if it is still down) and `quit`. stdin EOF or the -ParentPid process
// ending also ends it. On the way out it stops the ping thread before unhooking: a ping sent after the unhook would
// reach the person's foreground window. The mutex is released last, after the message loop has ended.
const HOOK_SOURCE = String.raw`
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class DmEscHook {
  delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }

  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc fn, IntPtr hMod, uint threadId);
  [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hhk);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
  [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr hWnd, UIntPtr id, uint ms, IntPtr fn);
  [DllImport("user32.dll")] static extern bool PostThreadMessage(uint threadId, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  const int WH_KEYBOARD_LL = 13;
  const uint LLKHF_INJECTED = 0x10, LLKHF_LOWER_IL_INJECTED = 0x02, WM_TIMER = 0x0113, WM_QUIT = 0x0012, KEYEVENTF_KEYUP = 0x2;
  const long MAGIC = 0x444D;
  static readonly LowLevelKeyboardProc Proc = Callback;
  static readonly BlockingCollection<string> Queue = new BlockingCollection<string>();
  static readonly ManualResetEvent StopPings = new ManualResetEvent(false);
  static Mutex mutex;
  static readonly object SendLock = new object();
  static IntPtr hook = IntPtr.Zero;
  static Thread pinger;
  static uint self, hookThread;
  static bool unhooked;
  static int quitting;
  static long hb;

  static long NowNs() { return (long)(Stopwatch.GetTimestamp() * (1e9 / Stopwatch.Frequency)); }
  static void Emit(string json) { Queue.Add(json); }
  static string B(bool v) { return v ? "true" : "false"; }

  static IntPtr Callback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      long extra = k.dwExtraInfo.ToInt64();
      bool own = ((extra >> 48) & 0xFFFF) == MAGIC && (uint)(extra & 0xFFFFFFFF) == self;
      int kind = own ? (int)((extra >> 32) & 0xFFFF) : 0;
      int msg = wParam.ToInt32();
      bool down = msg == 0x0100 || msg == 0x0104;
      if (k.vkCode == 0x1B || own) {
        Emit("{\"type\":\"key\",\"vk\":" + k.vkCode + ",\"down\":" + B(down) + ",\"injected\":" + B((k.flags & LLKHF_INJECTED) != 0)
          + ",\"lowerIl\":" + B((k.flags & LLKHF_LOWER_IL_INJECTED) != 0) + ",\"own\":" + B(own) + ",\"kind\":" + kind + ",\"qpcNs\":" + NowNs() + "}");
        if (own) return (IntPtr)1;
      }
    }
    return CallNextHookEx(hook, nCode, wParam, lParam);
  }

  // Never after the unhook: an own-tagged key is safe only while the hook is there to swallow it.
  static void Send(int kind, ushort vk) {
    lock (SendLock) {
      if (unhooked) return;
      IntPtr extra = (IntPtr)((MAGIC << 48) | ((long)kind << 32) | self);
      INPUT[] inputs = new INPUT[2];
      inputs[0].type = 1; inputs[0].u.ki.wVk = vk; inputs[0].u.ki.dwExtraInfo = extra;
      inputs[1].type = 1; inputs[1].u.ki.wVk = vk; inputs[1].u.ki.dwFlags = KEYEVENTF_KEYUP; inputs[1].u.ki.dwExtraInfo = extra;
      uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      int error = sent == 2 ? 0 : Marshal.GetLastWin32Error();
      Emit("{\"type\":\"sent\",\"kind\":" + kind + ",\"vk\":" + vk + ",\"count\":" + sent + ",\"error\":" + error + ",\"qpcNs\":" + NowNs() + "}");
    }
  }

  // Only a button that is still down: the person may have pressed and released it since.
  static void ReleaseButton(bool left) {
    uint sent = 1;
    int error = 0;
    if ((GetAsyncKeyState(left ? 0x01 : 0x02) & 0x8000) != 0) {
      INPUT[] inputs = new INPUT[1];
      inputs[0].u.mi.dwFlags = left ? 0x4u : 0x10u;
      inputs[0].u.mi.dwExtraInfo = (IntPtr)((MAGIC << 48) | self);
      sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != 1) error = Marshal.GetLastWin32Error();
    }
    Emit("{\"type\":\"released\",\"count\":" + sent + ",\"error\":" + error + "}");
  }

  public static int Run(int parentPid, uint heartbeatMs, int pingMs) {
    self = (uint)Process.GetCurrentProcess().Id;
    hookThread = GetCurrentThreadId();
    Thread writer = new Thread(() => { foreach (string line in Queue.GetConsumingEnumerable()) { Console.Out.Write(line + "\n"); Console.Out.Flush(); } });
    writer.IsBackground = true; writer.Start();
    // Ownership is WaitOne(0), never createdNew: a probe's momentary handle also makes the mutex exist.
    mutex = new Mutex(false, @"${DESKTOP_CONTROL_MUTEX}");
    bool owned, abandoned = false;
    try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; abandoned = true; }
    Emit("{\"type\":\"mutex\",\"state\":\"" + (owned ? "owned" : "already-owned") + "\",\"abandoned\":" + B(abandoned) + ",\"qpcNs\":" + NowNs() + "}");
    if (!owned) { mutex.Dispose(); Queue.CompleteAdding(); writer.Join(); return 2; }
    hook = SetWindowsHookEx(WH_KEYBOARD_LL, Proc, GetModuleHandle("user32.dll"), 0);
    int error = Marshal.GetLastWin32Error();
    Emit("{\"type\":\"ready\",\"pid\":" + self + ",\"hook\":" + B(hook != IntPtr.Zero) + ",\"error\":" + error + ",\"qpcNs\":" + NowNs() + "}");
    // Drain the writer first so the ready line (with the Win32 error) reaches stdout before the exit line.
    if (hook == IntPtr.Zero) { Queue.CompleteAdding(); writer.Join(); Quit("hook-failed"); ReleaseOwnership(); return 1; }
    pinger = new Thread(() => { while (!StopPings.WaitOne(pingMs)) Send(1, 0xE8); });
    pinger.IsBackground = true; pinger.Start();
    Thread stdin = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        line = line.Trim();
        if (line == "esc") Send(2, 0x1B);
        else if (line == "release left" || line == "release right") ReleaseButton(line == "release left");
        else if (line == "quit") break;
      }
      Quit("stdin-closed");
    });
    stdin.IsBackground = true; stdin.Start();
    Thread watch = new Thread(() => {
      try { Process.GetProcessById(parentPid).WaitForExit(); } catch (Exception) { }
      Quit("parent-exited");
    });
    watch.IsBackground = true; watch.Start();
    SetTimer(IntPtr.Zero, UIntPtr.Zero, heartbeatMs, IntPtr.Zero);
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) {
      if (m.message == WM_TIMER) Emit("{\"type\":\"hb\",\"n\":" + (++hb) + ",\"qpcNs\":" + NowNs() + "}");
    }
    ReleaseOwnership();
    return 0;
  }

  // On the thread that took ownership (Run's), so a normal exit leaves the mutex free rather than abandoned.
  static void ReleaseOwnership() {
    mutex.ReleaseMutex();
    mutex.Dispose();
  }

  // Exit order: the ping thread stops and is joined first, then no key can be sent, then the hook is removed.
  static void Quit(string why) {
    if (Interlocked.Exchange(ref quitting, 1) != 0) return;
    StopPings.Set();
    if (pinger != null) pinger.Join();
    lock (SendLock) { unhooked = true; }
    if (hook != IntPtr.Zero) UnhookWindowsHookEx(hook);
    Console.Out.Write("{\"type\":\"exit\",\"why\":\"" + why + "\",\"qpcNs\":" + NowNs() + "}\n");
    Console.Out.Flush();
    PostThreadMessage(hookThread, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
  }
}
`

/** No heartbeat for longer than this means the hook thread stopped pumping: kill (fail closed). */
export const HEARTBEAT_LIMIT_MS = 1000
/** No liveness ping back through the hook for longer than this means Windows may have removed the hook: kill. */
export const PING_LIMIT_MS = 2500
/** How often the parent checks the two gaps. */
const WATCHDOG_TICK_MS = 100
/** The helper compiles its C# with Add-Type before the hook is installed; a cold, loaded host takes seconds. */
const READY_TIMEOUT_MS = 30_000
const STOP_GRACE_MS = 3000
/** How long a running helper may take to answer `release` before another process has to. */
const RELEASE_TIMEOUT_MS = 500

type EscKillReason = 'physical-esc' | 'heartbeat-lost' | 'ping-lost' | 'hook-exited'

interface EscKeyLine {
  type: 'key'
  vk: number
  down: boolean
  injected: boolean
  lowerIl: boolean
  own: boolean
  kind: number
}

export type EscHookLine =
  | { type: 'mutex'; state: 'owned' | 'already-owned'; abandoned: boolean }
  | { type: 'ready'; pid: number; hook: boolean; error: number }
  | EscKeyLine
  | { type: 'hb'; n: number }
  | { type: 'sent'; kind: number; vk: number; count: number; error: number }
  | { type: 'released'; count: number; error: number }
  | { type: 'exit'; why: string }

type Fields = Record<string, unknown>

/** Each line type's fields and their JSON types; a line keeps only these fields. */
const LINE_FIELDS: Record<EscHookLine['type'], Record<string, 'number' | 'boolean' | 'string'>> = {
  mutex: { state: 'string', abandoned: 'boolean' },
  ready: { pid: 'number', hook: 'boolean', error: 'number' },
  key: { vk: 'number', down: 'boolean', injected: 'boolean', lowerIl: 'boolean', own: 'boolean', kind: 'number' },
  hb: { n: 'number' },
  sent: { kind: 'number', vk: 'number', count: 'number', error: 'number' },
  released: { count: 'number', error: 'number' },
  exit: { why: 'string' }
}

function hookLineOf(value: Fields): EscHookLine | null {
  const type = value['type']
  if (typeof type !== 'string' || !Object.hasOwn(LINE_FIELDS, type)) return null
  const line: Fields = { type }
  for (const [field, kind] of Object.entries(LINE_FIELDS[type as EscHookLine['type']])) {
    if (typeof value[field] !== kind) return null
    line[field] = value[field]
  }
  if (line['type'] === 'mutex' && line['state'] !== 'owned' && line['state'] !== 'already-owned') return null
  return line as unknown as EscHookLine
}

/** One helper stdout line, or null for anything that is not a well-formed helper line (it is ignored). */
export function parseHookLine(text: string): EscHookLine | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? hookLineOf(value as Fields) : null
}

const PING_KIND = 1

/** The parent's side of the hook's liveness; see `createEscWatchdog`. */
interface EscWatchdog {
  /** Takes one helper line; `physical-esc` for a physical Escape key-down, `hook-exited` for the helper's exit line. */
  observe(line: EscHookLine): EscKillReason | null
  /** `heartbeat-lost` or `ping-lost` once a gap exceeds its limit. */
  check(): EscKillReason | null
  /** The helper process ended. */
  exited(): EscKillReason
}

/**
 * The hook's liveness on an injected clock (ms). Both gaps count from the watchdog's creation until the first heartbeat
 * and the first ping arrive.
 */
export function createEscWatchdog(now: () => number): EscWatchdog {
  let lastHeartbeat = now()
  let lastPing = lastHeartbeat
  return {
    observe(line: EscHookLine): EscKillReason | null {
      if (line.type === 'hb') lastHeartbeat = now()
      if (line.type === 'exit') return 'hook-exited'
      if (line.type !== 'key') return null
      if (line.own && line.kind === PING_KIND && line.down) lastPing = now()
      return shouldKill(line) ? 'physical-esc' : null
    },
    check(): EscKillReason | null {
      const at = now()
      if (at - lastHeartbeat > HEARTBEAT_LIMIT_MS) return 'heartbeat-lost'
      return at - lastPing > PING_LIMIT_MS ? 'ping-lost' : null
    },
    exited(): EscKillReason {
      return 'hook-exited'
    }
  }
}

export interface EscKill {
  reason: EscKillReason
  /** The injected clock's time of the decision. */
  atMs: number
  /** The Escape line that decided a `physical-esc`. */
  line?: EscKeyLine
}

function checkedInteger(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Escape hook ${name} must be a positive integer`)
  return value
}

/**
 * The helper's launch: Windows PowerShell running the bundled source from `-EncodedCommand`. Only the three validated
 * integers are variable; they are the `-ParentPid`, heartbeat and ping arguments of `Run`.
 */
export function escHookCommand(parentPid: number, heartbeatMs = 250, pingMs = 1000): { file: string; args: string[] } {
  const script = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
Add-Type -TypeDefinition @'
${HOOK_SOURCE}
'@
} catch { [Console]::Error.WriteLine('Escape hook setup failed: ' + $_.Exception.Message); exit 1 }
exit [DmEscHook]::Run(${checkedInteger('parentPid', parentPid)}, ${checkedInteger('heartbeatMs', heartbeatMs)}, ${checkedInteger('pingMs', pingMs)})
`
  return {
    file: win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  }
}

interface EscHookOptions {
  /** The first decision, once. Not called after `stop()`. */
  onKill: (kill: EscKill) => void
  /** The process whose end ends the helper (default: this one). */
  parentPid?: number
  heartbeatMs?: number
  pingMs?: number
  /** The watchdog's clock in ms (default `performance.now`). */
  now?: () => number
  /** Starts the helper (default: a hidden Windows PowerShell child). */
  spawnHelper?: (file: string, args: string[]) => ChildProcessWithoutNullStreams
}

export interface EscHook {
  readonly pid: number
  /** Every parsed helper line after `ready`, as it arrives. Returns the unsubscribe. */
  onLine(listener: (line: EscHookLine) => void): () => void
  /** Asks the helper to inject a tagged Escape, which its hook sees as injected and swallows. */
  selfTestEscape(): void
  /** Lets go of a mouse button a terminated desktop helper left pressed; false when this helper is gone, silent or refused. */
  releaseButton(button: HeldButton): Promise<boolean>
  /** A normal stop: no decision; the helper quits (stopped by force after 3 s). */
  stop(): Promise<void>
}

/** The helper found the desktop-control mutex held by another process (`WaitOne(0)` false) and exited. */
export class EscHookAlreadyOwnedError extends Error {
  constructor() {
    super('Desktop control is already owned by another process on this desktop')
    this.name = 'EscHookAlreadyOwnedError'
  }
}

function spawnPowerShell(file: string, args: string[]): ChildProcessWithoutNullStreams {
  if (process.platform !== 'win32') throw new Error('The Escape hook helper runs on Windows only')
  return spawn(file, args, { stdio: 'pipe', windowsHide: true })
}

/** One running helper: readiness, the watchdog and the single decision. */
class EscHookSession implements EscHook {
  readonly pid: number
  readonly ready: Promise<EscHook>
  private readonly listeners = new Set<(line: EscHookLine) => void>()
  private readonly exited: Promise<void>
  private watchdog: EscWatchdog | null = null
  private timer: NodeJS.Timeout | undefined
  private readyTimer: NodeJS.Timeout | undefined
  private settled = false
  private mutexOwned = false
  private resolveReady: (hook: EscHook) => void = () => {}
  private rejectReady: (error: Error) => void = () => {}

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly now: () => number,
    private readonly onKill: (kill: EscKill) => void) {
    this.pid = child.pid ?? 0
    this.ready = new Promise<EscHook>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    this.exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
    this.readyTimer = setTimeout(() => this.fail('Escape hook helper sent no ready line'), READY_TIMEOUT_MS)
    child.stderr.resume()
    child.stdin.on('error', () => { /* The helper may already be gone; its exit decides. */ })
    createInterface({ input: child.stdout }).on('line', (text) => this.onText(text))
    child.once('error', (error) => this.fail(`Escape hook helper failed to start: ${error.message}`))
    child.once('exit', () => {
      if (!this.watchdog) return this.fail('Escape hook helper exited before it was ready')
      this.decide(this.watchdog.exited())
    })
  }

  onLine(listener: (line: EscHookLine) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  selfTestEscape(): void {
    if (this.child.stdin.writable) this.child.stdin.write('esc\n')
  }

  releaseButton(button: HeldButton): Promise<boolean> {
    if (!this.running() || !this.child.stdin.writable) return Promise.resolve(false)
    return new Promise((resolve) => {
      const settle = (released: boolean): void => {
        clearTimeout(timer)
        unsubscribe()
        resolve(released)
      }
      const unsubscribe = this.onLine((line) => { if (line.type === 'released') settle(line.count === 1) })
      const timer = setTimeout(() => settle(false), RELEASE_TIMEOUT_MS)
      void this.exited.then(() => settle(false))
      this.child.stdin.write(`release ${button}\n`)
    })
  }

  async stop(): Promise<void> {
    this.finish()
    if (this.child.stdin.writable) this.child.stdin.end('quit\n')
    const grace = new Promise<void>((done) => { setTimeout(done, STOP_GRACE_MS).unref() })
    await Promise.race([this.exited, grace])
    if (this.running()) this.child.kill()
    await this.exited
  }

  private running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null
  }

  private onText(text: string): void {
    const line = parseHookLine(text)
    if (!line) return
    if (this.watchdog) {
      for (const listener of this.listeners) listener(line)
      this.decide(this.watchdog.observe(line), line.type === 'key' ? line : undefined)
      return
    }
    if (line.type === 'mutex') {
      if (line.state === 'owned') this.mutexOwned = true
      else this.fail(new EscHookAlreadyOwnedError())
      return
    }
    if (line.type !== 'ready') return
    clearTimeout(this.readyTimer)
    if (!this.mutexOwned) return this.fail('Escape hook helper reported ready without owning the desktop-control mutex')
    if (!line.hook) return this.fail(`Escape hook helper could not install the hook (error ${line.error})`)
    const watchdog = createEscWatchdog(this.now)
    this.watchdog = watchdog
    this.timer = setInterval(() => this.decide(watchdog.check()), WATCHDOG_TICK_MS)
    this.resolveReady(this)
  }

  private finish(): void {
    this.settled = true
    clearInterval(this.timer)
    clearTimeout(this.readyTimer)
  }

  private decide(reason: EscKillReason | null, line?: EscKeyLine): void {
    if (!reason || this.settled) return
    this.finish()
    const atMs = this.now()
    this.onKill(line && reason === 'physical-esc' ? { reason, atMs, line } : { reason, atMs })
  }

  private fail(reason: string | Error): void {
    if (this.settled) return
    this.finish()
    if (this.running()) this.child.kill()
    this.rejectReady(typeof reason === 'string' ? new Error(reason) : reason)
  }
}

/**
 * Starts the hook helper and its watchdog. Resolves once the helper owns the desktop-control mutex and the hook is
 * installed; rejects with `EscHookAlreadyOwnedError` when another process holds the mutex, and otherwise when the
 * helper fails to install the hook, exits first or says nothing within 30 s. After that, a physical Escape, a heartbeat
 * or ping gap over its limit or the helper's exit each decide one kill through `onKill` (fail closed).
 */
export function startEscHook(options: EscHookOptions): Promise<EscHook> {
  const { file, args } = escHookCommand(options.parentPid ?? process.pid, options.heartbeatMs, options.pingMs)
  const child = (options.spawnHelper ?? spawnPowerShell)(file, args)
  return new EscHookSession(child, options.now ?? (() => performance.now()), options.onKill).ready
}
