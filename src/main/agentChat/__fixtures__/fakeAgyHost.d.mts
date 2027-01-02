/** Types of `fakeAgyHost.mjs`, the fake Antigravity's session store, MCP configuration and terminal, for its unit test. */
export function mcpKeyword(text: string): { tool: string; args: Record<string, unknown> } | null

export function terminalInputs(submit: (text: string) => void, interrupt: () => void): (chunk: string) => void
