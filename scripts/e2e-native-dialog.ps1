# Windows UI Automation helper for scripts/e2e-agent-chat.mjs. It reads one JSON request per stdin line and writes one
# JSON answer per stdout line. It acts only on windows of the process id each request names (the harness's isolated
# Electron app); nothing else on the desktop is captured or clicked.
#   {"op":"watch","pid":N}      opens a handle on N so its exit time stays readable after it exits; answers when N started
#   {"op":"exitTime","pid":N}   {"exited":bool,"exitMs":epoch ms|null} for a watched pid
#   {"op":"dialog","pid":P,"title":T,"button":B,"png":F,"timeoutMs":M}
#                               waits for P's top-level window named T, saves it (PrintWindow, not the screen) to F,
#                               then invokes its button named B; answers with the buttons seen and the click time
#   {"op":"tree","pid":P}       P's descendant processes (pid, parent, name, start), each Windows PowerShell child
#                               classed by the bundled source its -EncodedCommand runs (`esc-hook`, `mutex-probe`,
#                               `desktop-helper`, `agent-job`, else `other`); no command line is ever answered
#   {"op":"hide","pid":P,"hwnd":H}  hides P's top-level window H (ShowWindow SW_HIDE), as something outside the app
#                               would; answers the epoch ms right after the call
#   {"op":"activate","pid":P,"x":X,"y":Y}  one SendInput left click at physical point X,Y, only when the window under
#                               it is P's, so P's window becomes the foreground window; answers the foreground pid
#   {"op":"watchKill","hwnds":[..],"pids":[..],"hide":{"pid":P,"hwnd":H}|null,"kill":P|null,
#    "click":{"pid":P,"hwnd":H,"x":X,"y":Y}|null,"timeoutMs":M}
#                               opens a handle on each pid and polls each once: when every window and pid is there it
#                               writes an armed line {"armed":true,"startedAt":epoch ms} (time 0, a precise system
#                               time), then at time 0 hides window H of P, terminates pid P or sends one left click at
#                               client point X,Y of P's top-level window H (each only when named), and spins until
#                               every listed window is destroyed and every listed pid has exited, or M ms pass. When a
#                               window or pid is already gone it writes {"armed":false,"gone":{...}} and acts on
#                               nothing. Answers when each was first seen gone, in ms after time 0 on one
#                               high-resolution clock (null: never)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class E2eNative {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
  [DllImport("kernel32.dll")] static extern void GetSystemTimePreciseAsFileTime(out long fileTime);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MouseInput { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public MouseInput mi; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  public static uint OwnerOf(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }
  // The system time in epoch ms to a tenth of a microsecond, so a time 0 maps onto other processes' epoch clocks.
  public static double PreciseNowMs() { long fileTime; GetSystemTimePreciseAsFileTime(out fileTime); return (fileTime - 116444736000000000L) / 10000.0; }
  public static uint Click(int x, int y) {
    SetCursorPos(x, y);
    return Press();
  }
  // A left button down and up where the cursor is.
  public static uint Press() {
    Input[] inputs = new Input[2];
    inputs[0].type = 0; inputs[0].mi.dwFlags = 0x0002;
    inputs[1].type = 0; inputs[1].mi.dwFlags = 0x0004;
    return SendInput(2, inputs, Marshal.SizeOf(typeof(Input)));
  }
}
// The kill watch's spin, compiled for sub-millisecond polling and run on its own MTA thread: this script's thread is a
// UI Automation client in a single-threaded apartment, so it waits in WaitOne and Thread.Join (pumping waits) instead
// of spinning without pumping messages. The spin first polls every window and process once: anything already gone
// leaves the watch unarmed, and it acts on nothing. Armed, it reads time 0 (StartedAt, a precise system time) and
// lets the caller write its armed line while it acts and spins. Times are ms after time 0 on one Stopwatch; -1 means
// never.
public sealed class E2eKillWatch {
  public double[] WindowsGone; public double[] Exits; public double ActionMs; public long Polls; public double ElapsedMs;
  public bool Armed; public double StartedAt; public long[] GoneWindows = new long[0]; public int[] GoneIndexes = new int[0];
  System.Threading.Thread thread;
  readonly System.Threading.ManualResetEvent polled = new System.Threading.ManualResetEvent(false);
  // Starts the watch and returns once its first poll is done (and, when armed, its time 0 read).
  public static E2eKillWatch Start(long[] hwnds, System.Diagnostics.Process[] processes, long hideHwnd, int killIndex, bool click, int timeoutMs) {
    var watch = new E2eKillWatch();
    watch.WindowsGone = new double[hwnds.Length]; watch.Exits = new double[processes.Length];
    for (int i = 0; i < hwnds.Length; i++) watch.WindowsGone[i] = -1;
    for (int i = 0; i < processes.Length; i++) watch.Exits[i] = -1;
    watch.thread = new System.Threading.Thread(() => watch.Spin(hwnds, processes, hideHwnd, killIndex, click, timeoutMs));
    watch.thread.SetApartmentState(System.Threading.ApartmentState.MTA);
    watch.thread.Start();
    watch.polled.WaitOne();
    return watch;
  }
  public void Finish() { thread.Join(); }
  void Spin(long[] hwnds, System.Diagnostics.Process[] processes, long hideHwnd, int killIndex, bool click, int timeoutMs) {
    var goneWindows = new System.Collections.Generic.List<long>();
    var goneIndexes = new System.Collections.Generic.List<int>();
    foreach (long hwnd in hwnds) if (!E2eNative.IsWindow(new IntPtr(hwnd))) goneWindows.Add(hwnd);
    for (int i = 0; i < processes.Length; i++) if (processes[i].HasExited) goneIndexes.Add(i);
    GoneWindows = goneWindows.ToArray(); GoneIndexes = goneIndexes.ToArray();
    if (GoneWindows.Length > 0 || GoneIndexes.Length > 0) { polled.Set(); return; }
    Armed = true;
    StartedAt = E2eNative.PreciseNowMs();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    polled.Set();
    if (hideHwnd != 0) E2eNative.ShowWindow(new IntPtr(hideHwnd), 0);
    if (killIndex >= 0) processes[killIndex].Kill();
    if (click) E2eNative.Press();
    ActionMs = clock.Elapsed.TotalMilliseconds;
    int pending = hwnds.Length + processes.Length;
    while (pending > 0 && clock.Elapsed.TotalMilliseconds < timeoutMs) {
      Polls++;
      double now = clock.Elapsed.TotalMilliseconds;
      for (int i = 0; i < hwnds.Length; i++) if (WindowsGone[i] < 0 && !E2eNative.IsWindow(new IntPtr(hwnds[i]))) { WindowsGone[i] = now; pending--; }
      for (int i = 0; i < processes.Length; i++) if (Exits[i] < 0 && processes[i].HasExited) { Exits[i] = now; pending--; }
    }
    ElapsedMs = clock.Elapsed.TotalMilliseconds;
  }
}
'@
# Per-monitor DPI awareness v2, so window rectangles and captures are in physical pixels.
[void][E2eNative]::SetProcessDpiAwarenessContext([IntPtr](-4))

$watched = @{}

function Now-Ms { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Find-Dialog($ownerPid, $title, $timeoutMs) {
  $byPid = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$ownerPid)
  $byName = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, [string]$title)
  $deadline = (Now-Ms) + $timeoutMs
  while ((Now-Ms) -lt $deadline) {
    # A modal dialog is either a top-level window of the process or, as UI Automation may present an owned window,
    # a child of one of its top-level windows.
    foreach ($window in [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $byPid)) {
      if ($window.Current.Name -eq $title) { return $window }
      $owned = $window.FindFirst([System.Windows.Automation.TreeScope]::Children, $byName)
      if ($null -ne $owned -and $owned.Current.ProcessId -eq [int]$ownerPid) { return $owned }
    }
    Start-Sleep -Milliseconds 50
  }
  throw "No window titled '$title' of process $ownerPid appeared within $timeoutMs ms."
}
function Save-Window($element, $png) {
  $hwnd = [IntPtr]$element.Current.NativeWindowHandle
  $rect = New-Object E2eNative+Rect
  if (-not [E2eNative]::GetWindowRect($hwnd, [ref]$rect)) { throw 'GetWindowRect failed.' }
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  $bitmap = New-Object System.Drawing.Bitmap($width, $height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $hdc = $graphics.GetHdc()
  # PW_RENDERFULLCONTENT: the window's own content, whatever covers it on screen.
  $printed = [E2eNative]::PrintWindow($hwnd, $hdc, 2)
  $graphics.ReleaseHdc($hdc)
  $graphics.Dispose()
  if (-not $printed) { $bitmap.Dispose(); throw 'PrintWindow failed.' }
  $bitmap.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
  return @{ width = $width; height = $height }
}

# The dialog's button once it can take input: a dialog that is still being shown has disabled buttons, and
# invoking one then throws (InvalidOperationException).
function Wait-Button($dialog, $name, $deadline) {
  $buttonCondition = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  while ($true) {
    $buttons = @($dialog.FindAll([System.Windows.Automation.TreeScope]::Descendants, $buttonCondition))
    $names = @($buttons | ForEach-Object { $_.Current.Name })
    $target = $buttons | Where-Object { $_.Current.Name -eq $name } | Select-Object -First 1
    $ready = $true
    $window = $null
    if ($dialog.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$window)) {
      $ready = $window.Current.WindowInteractionState -eq [System.Windows.Automation.WindowInteractionState]::ReadyForUserInteraction
    }
    if ($null -ne $target -and $ready -and $target.Current.IsEnabled -and -not $target.Current.IsOffscreen) {
      return @{ target = $target; names = $names }
    }
    if ((Now-Ms) -ge $deadline) {
      throw "The dialog's button '$name' did not become ready (buttons: $($names -join ', '); window ready: $ready)."
    }
    Start-Sleep -Milliseconds 50
  }
}

function Answer-Dialog($request) {
  $deadline = (Now-Ms) + $request.timeoutMs
  $dialog = Find-Dialog $request.pid $request.title $request.timeoutMs
  $foundAt = Now-Ms
  $button = Wait-Button $dialog $request.button $deadline
  $size = Save-Window $dialog $request.png
  $dialogHwnd = [IntPtr]$dialog.Current.NativeWindowHandle
  $buttonHwnd = [IntPtr]$button.target.Current.NativeWindowHandle
  if ($buttonHwnd -eq [IntPtr]::Zero) { throw "The button '$($request.button)' has no window handle." }
  # As the docs for BM_CLICK require for a dialog that is not active (a background test process cannot make it the
  # foreground window): WM_ACTIVATE first, then the button's own click, which the dialog handles as the person's.
  $id = [E2eNative]::GetDlgCtrlID($buttonHwnd)
  [void][E2eNative]::SendMessage($dialogHwnd, 0x0006, [IntPtr]1, [IntPtr]::Zero)
  $clickedAt = Now-Ms
  if (-not [E2eNative]::PostMessage($buttonHwnd, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'PostMessage failed.' }
  while ([E2eNative]::IsWindow($dialogHwnd)) {
    if ((Now-Ms) -ge $deadline) { throw 'The dialog stayed open after the click.' }
    Start-Sleep -Milliseconds 20
  }
  return @{ ok = $true; title = $request.title; ownerPid = [int]$request.pid; buttons = $button.names; clicked = $request.button;
    controlId = $id; foundAt = $foundAt; clickedAt = $clickedAt; closedAt = (Now-Ms); png = $request.png; width = $size.width; height = $size.height }
}

# The bundled source a Windows PowerShell child runs, from its -EncodedCommand; its command line is never answered.
function Kind-Of($process) {
  if ($process.Name -ne 'powershell.exe' -or $process.CommandLine -notmatch '-EncodedCommand\s+(\S+)') { return 'other' }
  $source = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
  if ($source.Contains('DmEscHook')) { return 'esc-hook' }
  if ($source.Contains('DmMutexProbe')) { return 'mutex-probe' }
  if ($source.Contains('DmDesktopHelper')) { return 'desktop-helper' }
  if ($source.Contains('OwnedAgentJob')) { return 'agent-job' }
  return 'other'
}

# Every descendant of $rootPid, walking parent ids; a child started before its parent is a reused parent id, not ours.
function Process-Tree($rootPid) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine, CreationDate)
  $root = $all | Where-Object { $_.ProcessId -eq [uint32]$rootPid } | Select-Object -First 1
  if ($null -eq $root) { throw "Process $rootPid is not running." }
  $found = @(); $queue = New-Object System.Collections.Queue; $queue.Enqueue($root)
  while ($queue.Count -gt 0) {
    $parent = $queue.Dequeue()
    foreach ($child in @($all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate -and $_.ProcessId -ne $parent.ProcessId })) {
      $found += @{ pid = [int]$child.ProcessId; ppid = [int]$child.ParentProcessId; name = $child.Name; kind = (Kind-Of $child)
        startedMs = ([DateTimeOffset]$child.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() }
      $queue.Enqueue($child)
    }
  }
  return @{ ok = $true; pid = [int]$rootPid; processes = @($found) }
}

function Hide-Window($request) {
  $hwnd = [IntPtr][long]$request.hwnd
  if ([E2eNative]::OwnerOf($hwnd) -ne [uint32]$request.pid) { throw "Window $($request.hwnd) is not a window of process $($request.pid)." }
  [void][E2eNative]::ShowWindow($hwnd, 0)
  return @{ ok = $true; hwnd = $request.hwnd; hiddenAt = (Now-Ms) }
}

function Activate-Window($request) {
  $point = New-Object E2eNative+Point
  $point.X = [int]$request.x; $point.Y = [int]$request.y
  $under = [E2eNative]::GetAncestor([E2eNative]::WindowFromPoint($point), 2)
  if ([E2eNative]::OwnerOf($under) -ne [uint32]$request.pid) { throw "The window at $($point.X),$($point.Y) is not a window of process $($request.pid)." }
  $sent = [E2eNative]::Click($point.X, $point.Y)
  $deadline = (Now-Ms) + 2000
  while ([E2eNative]::OwnerOf([E2eNative]::GetForegroundWindow()) -ne [uint32]$request.pid -and (Now-Ms) -lt $deadline) { Start-Sleep -Milliseconds 20 }
  return @{ ok = $true; sent = $sent; clickedAt = (Now-Ms); foregroundPid = [int][E2eNative]::OwnerOf([E2eNative]::GetForegroundWindow()) }
}

function Write-Line($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}

function Watch-Kill($request) {
  $processes = @(); $ids = @(); $goneIds = @()
  foreach ($id in @($request.pids)) {
    try { $process = [System.Diagnostics.Process]::GetProcessById([int]$id); [void]$process.Handle; $processes += $process; $ids += [int]$id } catch { $goneIds += [int]$id }
  }
  $hwnds = [long[]]@($request.hwnds | ForEach-Object { [long]$_ })
  $hide = [long]0
  if ($null -ne $request.hide) {
    if ([E2eNative]::OwnerOf([IntPtr][long]$request.hide.hwnd) -ne [uint32]$request.hide.pid) { throw "Window $($request.hide.hwnd) is not a window of process $($request.hide.pid)." }
    $hide = [long]$request.hide.hwnd
  }
  $kill = if ($null -ne $request.kill) { [array]::IndexOf($ids, [int]$request.kill) } else { -1 }
  if ($null -ne $request.kill -and $kill -lt 0) { throw "Process $($request.kill) is not a running listed process." }
  $click = $null -ne $request.click
  $point = $null
  if ($click) {
    $window = [IntPtr][long]$request.click.hwnd
    if ([E2eNative]::OwnerOf($window) -ne [uint32]$request.click.pid) { throw "Window $($request.click.hwnd) is not a window of process $($request.click.pid)." }
    $point = New-Object E2eNative+Point
    $point.X = [int]$request.click.x; $point.Y = [int]$request.click.y
    [void][E2eNative]::ClientToScreen($window, [ref]$point)
    $under = [E2eNative]::GetAncestor([E2eNative]::WindowFromPoint($point), 2)
    if ($under -ne $window) { throw "The window at $($point.X),$($point.Y) is not window $($request.click.hwnd) (another window covers it)." }
    [void][E2eNative]::SetCursorPos($point.X, $point.Y)
  }
  if ($goneIds.Count -gt 0) {
    Write-Line @{ armed = $false; gone = @{ hwnds = @(); pids = @($goneIds) } }
    return @{ ok = $true; aborted = $true }
  }
  $watch = [E2eKillWatch]::Start($hwnds, [System.Diagnostics.Process[]]$processes, $hide, $kill, $click, [int]$request.timeoutMs)
  if (-not $watch.Armed) {
    Write-Line @{ armed = $false; gone = @{ hwnds = @($watch.GoneWindows); pids = @($watch.GoneIndexes | ForEach-Object { $ids[$_] }) } }
    return @{ ok = $true; aborted = $true }
  }
  Write-Line @{ armed = $true; startedAt = $watch.StartedAt; clickPoint = $(if ($click) { @{ x = $point.X; y = $point.Y } } else { $null }) }
  $watch.Finish()
  $seen = { param($ms) if ($ms -lt 0) { $null } else { $ms } }
  $windows = @{}; for ($i = 0; $i -lt $hwnds.Length; $i++) { $windows[[string]$hwnds[$i]] = & $seen $watch.WindowsGone[$i] }
  $exits = @{}; for ($i = 0; $i -lt $ids.Length; $i++) { $exits[[string]$ids[$i]] = & $seen $watch.Exits[$i] }
  return @{ ok = $true; startedAt = $watch.StartedAt; actionMs = $watch.ActionMs; windows = $windows; exits = $exits
    polls = $watch.Polls; elapsedMs = $watch.ElapsedMs }
}

function Handle($request) {
  switch ($request.op) {
    'watch' {
      $process = [System.Diagnostics.Process]::GetProcessById([int]$request.pid)
      [void]$process.Handle
      $watched[[int]$request.pid] = $process
      return @{ ok = $true; pid = $request.pid; startedMs = ([DateTimeOffset]$process.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds() }
    }
    'exitTime' {
      $process = $watched[[int]$request.pid]
      if ($null -eq $process) { throw "Process $($request.pid) is not watched." }
      $process.Refresh()
      if (-not $process.HasExited) { return @{ ok = $true; exited = $false; exitMs = $null } }
      return @{ ok = $true; exited = $true; exitMs = ([DateTimeOffset]$process.ExitTime.ToUniversalTime()).ToUnixTimeMilliseconds() }
    }
    'dialog' { return Answer-Dialog $request }
    'tree' { return Process-Tree $request.pid }
    'hide' { return Hide-Window $request }
    'activate' { return Activate-Window $request }
    'watchKill' { return Watch-Kill $request }
    'now' { return @{ ok = $true; at = [E2eNative]::PreciseNowMs() } }
    default { throw "Unknown op '$($request.op)'." }
  }
}

Write-Line @{ ready = $true }
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line.Trim() -eq '') { continue }
  try {
    $answer = Handle ($line | ConvertFrom-Json)
  } catch {
    $answer = @{ ok = $false; error = $_.Exception.Message }
  }
  Write-Line $answer
}
