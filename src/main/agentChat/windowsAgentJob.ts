import { assemblyFrame, assemblyHost } from './assemblyHost'

// The supervisor is a .NET assembly compiled once at build time from ownedAgentJob.cs (scripts/agentJobAssembly.mjs) and
// inlined into this bundle as base64; empty in a build made off Windows. Its PowerShell host loads it from memory, never
// from disk, and no launch compiles C#. The assembly and then the variable launch data travel as bounded binary stdin
// frames, consumed with exact unbuffered reads before the CLI inherits that pipe.
declare const __DM_AGENT_JOB_ASSEMBLY__: string

function quoteArgument(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`
}

const HOST = assemblyHost('OwnedAgentJob', 'Windows agent job')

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
  const launchHeader = Buffer.alloc(12)
  launchHeader.write('DMJ1')
  launchHeader.writeUInt32LE(fileBytes.length, 4)
  launchHeader.writeUInt32LE(commandBytes.length, 8)
  return { ...HOST, stdin: Buffer.concat([assemblyFrame(__DM_AGENT_JOB_ASSEMBLY__), launchHeader, fileBytes, commandBytes]) }
}
