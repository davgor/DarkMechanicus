/**
 * What every Codex that Dark Mechanicus launches runs without, GUI (`codex app-server`) and terminal alike.
 *
 * Desktop control in Dark Mechanicus is Skitarii-only (the person's s12 decision): only a Skitarii chat gets the
 * desktop, and only with the on-screen border, the physical-ESC kill and the controls lock. A DM-launched Codex must
 * therefore never get whole-desktop control through its own bundled plugins, so the four computer-use and browser
 * plugins, the `node_repl` MCP server and Codex's app access are switched off for the launch, and its `notify` hook is
 * emptied. The person's other plugins and MCP servers stay exactly as they configured them, and no bypass or
 * `danger-full-access` flag is ever passed.
 *
 * This is exactly the list `docs/reports/codex-app-server.md` ("Final containment list") proved from the server side
 * (`config/read`, `plugin/list`, `mcpServerStatus/list`) at codex-cli 0.171.0-alpha.13.2. The plugin keys are
 * deliberately unquoted: Codex's `-c` parser keeps TOML quotes as part of the key, so the quoted form
 * `plugins."computer-use@openai-bundled".enabled=false` creates a second, unrelated entry and leaves the plugin on
 * (that report, correction 1).
 */

/** The bundled plugins that would give Codex the desktop or a browser; also sent as `disabledPluginIds` on every `turn/start`. */
export const CODEX_DISABLED_PLUGIN_IDS: readonly string[] = Object.freeze([
  'computer-use@openai-bundled',
  'unified-computer-use@openai-bundled',
  'browser@openai-bundled',
  'chrome@openai-bundled'
])

/** The `-c` overrides every Codex launch carries, as argv, in this order. */
export const CODEX_CONTAINMENT_ARGS: readonly string[] = Object.freeze([
  ...CODEX_DISABLED_PLUGIN_IDS.flatMap(id => ['-c', `plugins.${id}.enabled=false`]),
  '-c', 'mcp_servers.node_repl.enabled=false',
  '-c', 'computer_use.default_app_access="deny"',
  '-c', 'notify=[]'
])

/**
 * API-key variables a Codex launch never inherits, so it runs on the person's signed-in ChatGPT account and never on
 * a key from main's environment.
 */
export const CODEX_REMOVED_ENV: readonly string[] = Object.freeze(['OPENAI_API_KEY', 'CODEX_API_KEY'])
