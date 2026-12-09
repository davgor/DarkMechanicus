# DM-1041 throwaway: prints the foreground window's handle and owning process id as one JSON line, so a probe can
# refuse to send physical keystrokes unless the fixture window it launched is the one in front.
# -LoopMs N (DM-1169): one long-lived watcher instead, so no process starts per poll. It prints one such line, with the
# epoch ms it was read at (`at`), every N ms until it is ended.
param([int]$LoopMs = 0)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Fg1041 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@
function Read-Foreground {
  $h = [Fg1041]::GetForegroundWindow()
  $fgPid = [uint32]0
  [void][Fg1041]::GetWindowThreadProcessId($h, [ref]$fgPid)
  return @{ hwnd = $h.ToInt64(); pid = $fgPid }
}
if ($LoopMs -le 0) {
  Read-Foreground | ConvertTo-Json -Compress
  exit 0
}
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$next = 0
while ($true) {
  $sample = Read-Foreground
  $sample.at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  [Console]::Out.WriteLine(($sample | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  $next += $LoopMs
  $wait = $next - $clock.ElapsedMilliseconds
  if ($wait -gt 0) { Start-Sleep -Milliseconds $wait } else { $next = $clock.ElapsedMilliseconds }
}
