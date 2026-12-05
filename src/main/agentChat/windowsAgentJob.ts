import { win32 } from 'node:path'

// The supervisor is a .NET assembly compiled once at build time from ownedAgentJob.cs (scripts/agentJobAssembly.mjs) and
// inlined into this bundle as base64; empty in a build made off Windows. Its PowerShell host loads it from memory, never
// from disk, and no launch compiles C#. The assembly and then the variable launch data travel as bounded binary stdin
// frames, consumed with exact unbuffered reads before the CLI inherits that pipe.
declare const __DM_AGENT_JOB_ASSEMBLY__: string

function quoteArgument(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`
}

/** 1 MiB: far above the compiled supervisor's size (about 9 KiB); a larger assembly frame is malformed. */
const MAX_ASSEMBLY_BYTES = 1_048_576

// PowerShell's module-loading UI progress otherwise contaminates stderr with CLIXML. The CLI's exit code leaves
// through PowerShell's own `exit`: `[Environment]::Exit` called from inside the running pipeline held every stop
// in .NET shutdown for about 2.3 s after the CLI had already ended. `[Console]::OpenStandardInput()` is an unbuffered
// stream over the stdin handle: each Read is one ReadFile of at most the bytes asked for, so nothing past the assembly
// frame is consumed here.
const SUPERVISOR_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
$stdin = [Console]::OpenStandardInput()
function Read-Exact([int]$length) {
  $bytes = New-Object byte[] $length
  $offset = 0
  while ($offset -lt $length) {
    $read = $stdin.Read($bytes, $offset, $length - $offset)
    if ($read -le 0) { throw 'Truncated Windows agent job assembly frame' }
    $offset += $read
  }
  ,$bytes
}
$header = Read-Exact 8
$length = [BitConverter]::ToUInt32($header, 4)
if ([Text.Encoding]::ASCII.GetString($header, 0, 4) -cne 'DMA1' -or $length -gt ${MAX_ASSEMBLY_BYTES}) { throw 'Invalid Windows agent job assembly frame header' }
if ($length -eq 0) { throw 'This build carries no Windows agent job assembly: build it on Windows' }
[void][Reflection.Assembly]::Load((Read-Exact $length))
exit [OwnedAgentJob]::Run()
} catch { [Console]::Error.WriteLine('Windows agent job setup failed: ' + $_.Exception.Message); exit 1 }
`
const ENCODED_SUPERVISOR = Buffer.from(SUPERVISOR_SCRIPT, 'utf16le').toString('base64')

/**
 * Owns the CLI and all future descendants before any CLI code can run. Env/cwd stay on spawn. Stdin starts with the
 * assembly frame ('DMA1', its byte length, the assembly), then the launch frame ('DMJ1', the file's and the command's
 * UTF-8 byte lengths, then both) that OwnedAgentJob reads.
 */
export function windowsAgentJob(file: string, args: string[]): { file: string; args: string[]; stdin: Buffer } {
  const command = [file, ...args].map(quoteArgument).join(' ')
  if (!file || file.length > 32766 || command.length > 32766 || file.includes('\0') || command.includes('\0')) {
    throw new Error('Windows agent executable/command exceeds the CreateProcess limit or contains NUL')
  }
  const fileBytes = Buffer.from(file, 'utf8')
  const commandBytes = Buffer.from(command, 'utf8')
  const assembly = Buffer.from(__DM_AGENT_JOB_ASSEMBLY__, 'base64')
  const assemblyHeader = Buffer.alloc(8)
  assemblyHeader.write('DMA1')
  assemblyHeader.writeUInt32LE(assembly.length, 4)
  const launchHeader = Buffer.alloc(12)
  launchHeader.write('DMJ1')
  launchHeader.writeUInt32LE(fileBytes.length, 4)
  launchHeader.writeUInt32LE(commandBytes.length, 8)
  return {
    file: win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', ENCODED_SUPERVISOR],
    stdin: Buffer.concat([assemblyHeader, assembly, launchHeader, fileBytes, commandBytes])
  }
}
