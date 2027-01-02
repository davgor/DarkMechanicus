import { win32 } from 'node:path'

/** 1 MiB: far above either assembly's size (about 9 and 20 KiB); a larger assembly frame is malformed. */
const MAX_ASSEMBLY_BYTES = 1_048_576

/**
 * The Windows PowerShell host of one of Dark Mechanicus' build-time C# assemblies (`scripts/csharpAssembly.mjs`): it
 * reads the assembly from an `assemblyFrame` on stdin, loads it from memory and runs `[<type>]::Run()`, which then owns
 * the rest of stdin. `label` names the assembly in a failure.
 *
 * PowerShell's module-loading UI progress otherwise contaminates stderr with CLIXML. The exit code leaves through
 * PowerShell's own `exit`: `[Environment]::Exit` called from inside the running pipeline held every stop in .NET shutdown
 * for about 2.3 s after the agent CLI had already ended. `[Console]::OpenStandardInput()` is an unbuffered stream over the
 * stdin handle: each Read is one ReadFile of at most the bytes asked for, so nothing past the assembly frame is consumed here.
 */
export function assemblyHost(type: string, label: string): { file: string; args: string[] } {
  const script = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
$stdin = [Console]::OpenStandardInput()
function Read-Exact([int]$length) {
  $bytes = New-Object byte[] $length
  $offset = 0
  while ($offset -lt $length) {
    $read = $stdin.Read($bytes, $offset, $length - $offset)
    if ($read -le 0) { throw 'Truncated ${label} assembly frame' }
    $offset += $read
  }
  ,$bytes
}
$header = Read-Exact 8
$length = [BitConverter]::ToUInt32($header, 4)
if ([Text.Encoding]::ASCII.GetString($header, 0, 4) -cne 'DMA1' -or $length -gt ${MAX_ASSEMBLY_BYTES}) { throw 'Invalid ${label} assembly frame header' }
if ($length -eq 0) { throw 'This build carries no ${label} assembly: build it on Windows' }
[void][Reflection.Assembly]::Load((Read-Exact $length))
exit [${type}]::Run()
} catch { [Console]::Error.WriteLine('${label} setup failed: ' + $_.Exception.Message); exit 1 }
`
  return {
    file: win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
  }
}

/** The start of the host's stdin: 'DMA1', the assembly's byte length, the assembly (inlined into the bundle as base64). */
export function assemblyFrame(base64: string): Buffer {
  const assembly = Buffer.from(base64, 'base64')
  const header = Buffer.alloc(8)
  header.write('DMA1')
  header.writeUInt32LE(assembly.length, 4)
  return Buffer.concat([header, assembly])
}
