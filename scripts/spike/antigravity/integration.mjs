// DM-1216 probe entry point. Usage: node scripts/spike/antigravity/integration.mjs <scenario>
//   p1p2-zero      session/new + resume: MCP server start, systemPrompt append persistence (zero turns)
//   p8-zero        global `agy mcp add` entry vs a GUI-passed server of the same name (adds then you must `agy mcp remove dm1216g`)
//   p6-new-session creates an ACP conversation in the default app data folder (clean it with `agy conversations clean -y <id>`)
//   p5p6-zero      two concurrent acp processes + resume of a terminal-opened conversation (edit the id inside)
//   p1-live        ONE live model turn: refused unless --live (the account returned HTTP 403 "disabled" on 2026-12-05, see the report)
// Scratch output goes to %TEMP%/dm1216 and ~/.gemini/dm1216-* ; remove both afterwards.
const [scenario, flag] = process.argv.slice(2)
const known = ['p1p2-zero', 'p8-zero', 'p6-new-session', 'p5p6-zero', 'p1-live']
if (!known.includes(scenario)) { console.error('scenario: ' + known.join(' | ')); process.exit(2) }
if (scenario === 'p1-live' && flag !== '--live') { console.error('p1-live spends a live turn; pass --live'); process.exit(2) }
await import(`./${scenario}.mjs`)
