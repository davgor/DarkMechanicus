/** The supervisor assembly compiled from `source`, the shipped source unless a test passes a variant. Windows only. */
export function compileAgentJobAssembly(source?: string): Buffer
/** The `define` that gives windowsAgentJob.ts its assembly: base64, or empty when built off Windows. */
export function agentJobAssemblyDefine(): { __DM_AGENT_JOB_ASSEMBLY__: string }
