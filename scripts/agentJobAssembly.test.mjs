import { describe, expect, it } from 'vitest'
import { agentJobAssemblyDefine, compileAgentJobAssembly } from './agentJobAssembly.mjs'

describe.runIf(process.platform === 'win32')('the Windows agent job assembly build', () => {
  it('inlines a .NET library image of the shipped supervisor source as base64', () => {
    const assembly = Buffer.from(JSON.parse(agentJobAssemblyDefine().__DM_AGENT_JOB_ASSEMBLY__), 'base64')
    expect(assembly.toString('latin1', 0, 2)).toBe('MZ')
    expect(assembly.includes(Buffer.from('OwnedAgentJob'))).toBe(true)
  })

  it('fails the build with the compiler diagnostics when the source does not compile', () => {
    expect(() => compileAgentJobAssembly('public static class OwnedAgentJob { int }'))
      .toThrow(/^Compiling the Windows agent job assembly with .*csc\.exe failed: .*error CS\d+/s)
  })
})
