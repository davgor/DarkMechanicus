# 0011 — Codex GUI chats run over `codex app-server`, contained like every Codex Dark Mechanicus launches

- **Status:** accepted
- **Date:** 2026-12-03

## Context

Until Sprint 7, Codex was a terminal-only agent: Claude Code and Skitarii opened as GUI chats in their own structured
modes ([chat-shells.md](../design/chat-shells.md#superseded-in-part-2026-11-20)), and every Codex chat ran its TUI in a
PTY. Codex has a structured mode of its own, `codex app-server`: JSON-RPC over stdio, the protocol the Codex Desktop
app drives. Two things had to be settled before a Codex GUI chat could ship:

- **The adapters are gone, on purpose.** On 2026-10-30 the person removed every protocol adapter, including
  `adapters/codex.ts`, which ran `codex app-server` over JSON-RPC
  ([chat-shells.md](../design/chat-shells.md#chats-as-terminal-shells)). Their 2026-11-20 direction brought GUI chats
  back on one condition: main runs the person's own CLI in its own structured mode and reads its wire protocol, with no
  vendor SDK and no per-vendor adapter layer.
- **Codex can take the desktop.** The Codex Desktop app bundles computer-use and browser plugins and a `node_repl` MCP
  server that, turned on, give the model whole-desktop or browser control. In Dark Mechanicus desktop control is
  Skitarii-only (the person's s12 decision): only a Skitarii chat gets the desktop, and only with the on-screen border,
  the physical-ESC kill and the controls lock.

The wire behaviour was pinned by a live probe of the Codex Desktop MSIX's bundled CLI (codex-cli 0.171.0-alpha.13.2,
package `OpenAI.Codex` 26.1120.6357.0) on the Windows host: [`codex-app-server.md`](../reports/codex-app-server.md)
(DM-1094), with the schema bundle and golden pairs in `src/main/agentChat/__fixtures__/codex/`.

## Decision

- **Codex joins the GUI kinds** (`GUI_PROTOCOL_KINDS` is `omp`, `claude`, `codex`), so a new Codex chat starts on the
  GUI (`createChat` stores `surface: 'gui'`). It is Codex's **own structured mode, `codex app-server`, read by a thin
  pure translator** (`codexProtocol.ts`) inside the one GUI session manager (`AgentChatSessions`), exactly as Claude
  Code (`claudeProtocol.ts`) and Skitarii (`ompProtocol.ts`) are. It is not the removed `adapters/codex.ts`: there is
  no adapter registry, no SDK, no second session manager and no Codex-only transcript store, and the translator does no
  I/O.
- **One containment list for every Codex launch, GUI and terminal alike** (`CODEX_CONTAINMENT_ARGS`,
  `src/main/agentChat/codexContainment.ts`): `-c plugins.<id>.enabled=false` for `computer-use`,
  `unified-computer-use`, `browser` and `chrome` (all `@openai-bundled`, keys unquoted because Codex's `-c` parser keeps
  TOML quotes as part of the key), `-c mcp_servers.node_repl.enabled=false`, `-c computer_use.default_app_access="deny"`
  and `-c notify=[]`. Every GUI `turn/start` also carries `disabledPluginIds` with the same four plugin ids (Codex
  ignores it on `thread/start`) and `approvalsReviewer: 'user'`. A terminal launch adds `--no-daemon`. The reason is
  s12: a DM-launched Codex must never get whole-desktop control through its own plugins. The person's other plugins and
  MCP servers stay as they configured them, and no bypass or `danger-full-access` flag is ever passed.
- **API keys are stripped.** `OPENAI_API_KEY` and `CODEX_API_KEY` are removed in any letter case from every Codex chat's
  environment (`CODEX_REMOVED_ENV`, `terminalEnv`), so Codex runs on the person's signed-in ChatGPT account. The `dm`
  grant stays env-only (`DM_SESSION_TOKEN`); the probe saw it reach Codex's own commands with no
  `shell_environment_policy` override (report §14), so none is set.
- **Codex prompts are never arbitrated.** Only Claude is arbitrable (`ARBITRABLE_KINDS` in
  `src/main/magos/arbitrationRules.ts`); every Codex approval and question waits for the person, and the translator
  marks each prompt's arbitration `off`.
- **Codex has no mailbox.** Skitarii mail is OMP-only (`launchHasMailbox`); a Codex chat gets no mail client descriptor.
- **What a GUI chat cannot show is refused visibly, never left hanging.** A secret question (`isSecret`) gets an empty
  answer and an error item; MCP elicitation is declined (`{ action: 'decline' }`) with an error item; any other server
  request (`item/tool/call`, the legacy approvals, auth refresh, attestation, an unknown method) gets JSON-RPC error
  -32601 and an error item.
- **The Codex Desktop app is found by its Windows package, and re-resolved at every launch** (`codexLocator.ts`). Find
  for Codex, while no Codex is connected, tries `codex.exe`/`codex.cmd` on `PATH`, then the newest installed
  `OpenAI.Codex` package's bundled `app\resources\codex.exe` (asked of the system PowerShell by absolute path with a
  fixed `Get-AppxPackage` command, 5 s), then the install recipe's folders, and probes what it finds with `--version`.
  A stored path under `\WindowsApps\OpenAI.Codex_` holds the package version, so it goes stale at every app update:
  `currentCodexPath` resolves it again before each sign-in check and each GUI or terminal launch, updates the row when
  the folder changed, and refuses with "Codex Desktop app not found…" rather than run a stale path.
- **The terminal toggle keeps the same thread.** The GUI stores Codex's thread id as the chat's `sessionId`; the
  terminal resumes it with `codex resume <containment> --no-daemon [-m <model>] <threadId>`, and the GUI resumes it again with `thread/resume`
  (`excludeTurns: true`, since Dark Mechanicus keeps its own transcript).

## Consequences

- A Codex GUI chat has what the other GUI chats have: streamed replies and tool cards, docked approvals and questions,
  Stop and steer, To-dos, Changes, a model and effort chip, and **Terminal**/**GUI** on the same thread. The protocol
  details are in [`agent-chat-protocols.md`](../reports/agent-chat-protocols.md#codex-app-server-dm-s7) and the code map
  in [`architecture.md`](../architecture.md#gui-chats-srcmainagentchat).
- A Codex build that renames the bundled plugins, moves the bundled CLI inside its package or changes the `-c` key
  syntax silently weakens containment or breaks the lookup. The probe's server-side proof (`config/read`,
  `plugin/list`, `mcpServerStatus/list`) is the check to repeat on a new Codex; DM-1104's live smoke
  (`node scripts/e2e-agent-chat.mjs --live`) repeats it against the running app's own app-server and passed on its
  third run, after runs 1 and 2 failed on harness bugs, not on the app.
- The wire facts the probe could not trigger stay unproven: `turn/plan/updated` (the `plan_diff` golden's plan frames
  are synthetic), the permissions request, MCP elicitation, `item/tool/call` and the other server requests. The
  translator handles them from the schema.
- Known gaps, accepted for this sprint:
  - **Chat naming fails inside Codex's Windows sandbox** (seen in DM-1104's live smoke), so a Codex chat's title stays **Naming chat…** until the
    person renames it.
  - **The `codex_apps` connector tools stay reachable.** The person's ChatGPT connectors (298 tools in the live smoke)
    are left on as Codex ships them; containment removes only desktop and browser control.
  - **The Codex model list is cached in memory only** (`codexModels.ts`), so after an app restart the chip shows
    **Default** until the chat's app-server has listed its models again.
  - **The Codex sign-in terminal still passes the API keys.** `terminalLoginEnv` removes the grant but not
    `OPENAI_API_KEY`/`CODEX_API_KEY`, so `codex login` sees them if main's environment has them.
