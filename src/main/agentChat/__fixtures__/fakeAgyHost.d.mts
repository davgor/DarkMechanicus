/** Types of `fakeAgyHost.mjs`, the fake Antigravity's session store, MCP configuration and terminal, for its unit test. */
interface McpServer { name: string; command: string; args?: readonly string[]; env?: readonly { name: string; value: string }[] }
interface McpResult { isError?: boolean; content: { type: string; text: string }[] }

export function createSession(): string
export function knownSession(sessionId: string | undefined): boolean
export function recordInput(sessionId: string, text: string): number
export function serverNamed(name: string, sessionServers?: readonly McpServer[]): McpServer | undefined
export function mcpCommand(argv: readonly string[]): { output: string; code: number }
export function mcpCall(server: McpServer | undefined, tool: string, args: Record<string, unknown>): Promise<McpResult>
export function resultText(result: McpResult | undefined): string
export function mcpKeyword(text: string): { tool: string; args: Record<string, unknown> } | null
export function terminalInputs(submit: (text: string) => void, interrupt: () => void): (chunk: string) => void
export function agyTerminal(options: {
  argv: readonly string[]
  io: { input: NodeJS.ReadableStream; write(text: string): void; stderr(text: string): void; exit(code: number): void }
}): void
