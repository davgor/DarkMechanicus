/** Types of `nativeSummon.mjs`, the fake Skitarii's `[mcp <tool>]` turn, for its unit test. */
export function nativeSummon(call: { tool: string; args: Record<string, unknown> }, extensionPath: string): Promise<string>
