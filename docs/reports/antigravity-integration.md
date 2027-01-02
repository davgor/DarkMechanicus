# Antigravity integration probes (DM-1216, rerun live by DM-1414)

> **Status on agy 1.6.7 (macOS, DM-1414).** The questions left open by the account block were rerun live. Each section's
> "1.6.7" paragraph is the current result; the text below it is the 1.5.25 record it replaces. Live turns: **26 of 30**, no
> account refusal, all on `gemini-4-hydrogen-low` (`antigravity-acp.md` has the budget and the recordings).

Observed 2026-12-05 on Windows with `agy` **1.5.25** (ACP `agentInfo.version` 1.5.25; the planner saw 1.5.24, agy self-updated at 10:52Z). Probe code: `scripts/spike/antigravity/` (`integration.mjs` is the entry; `acp.mjs` is a minimal JSON-RPC client, `mcp-server.mjs` the throwaway MCP server that logs only booleans, never env values).

## Live-turn count and the account block

**Live turns: 2 attempted, 0 produced model output.** Every `session/prompt` (default model `gemini-4-neon-high`, and `gemini-4-hydrogen-low`) ended `end_turn` with only the text "This service has been disabled in this account for violation of Terms of Service" (HTTP 403 `PermissionDenied` from the cloudcode endpoint, visible in the ACP log). Sign-in, `loadCodeAssist`, `fetchAvailableModels` and `agy usage` (100% quota) all work, so this is a server-side account block. DM-1215 saw the same, also on a Claude model. The orchestrator ordered all live turns stopped. Every question that needs a model turn is therefore **UNVERIFIED**, with the zero-turn evidence that was obtainable and the fallback named. No model is "lowest Flash-tier" in `agy models` (Gemini 4 Neon/Carbon/Hydrogen, Orchestrator, Claude Opus/Sonnet 5.5); Hydrogen (Low) was used as the cheapest.

Other wire facts seen (useful to dependent tickets): `initialize` returns `agentCapabilities` with `loadSession`, `sessionCapabilities` `{resume, close, load, list, additionalDirectories, fork}`, `auth.logout`, and `_meta.antigravity` `{tier, systemPrompt:{append:true}, autoReview}`. `session/new` returns `sessionId`, `models` (20 ids such as `gemini-4-hydrogen-low`), `modes` (`default`, `accept-edits`, `auto`, `plan`), `configOptions` (`model`, `thought_level`, `mode`) and `_meta.antigravity.tier`. `session/set_model {sessionId, modelId}` returns `{}`. A failed turn still streams `config_option_update`, `available_commands_update`, `usage_update`, `agent_message_chunk`. `session/resume` returns `sessionId, models, modes, configOptions, _meta`. Auth comes from the OS keyring, so `HOME`/`USERPROFILE` overrides do not sign out.

## P1 MCP bridge: GO for the call; the inherited environment is readable by every configured server

**1.6.7.** The call works, and agy asks the client before it in Default, Auto, Accept edits and Plan (`mcp_*`, recorded with
test servers; for the real bridge's `dm_call` an inference).

- **Every MCP server agy starts can read agy's environment**, the globally configured ones included: a harmless marker variable
  set only on the `agy` process was seen by each of them. Whatever the launch puts there, the chat's grant too, is open to any
  configured server.
- **`mcpServers[].env` on disk, with the limits of the check.** agy 1.6.7, one zero-turn session, harmless markers, and a byte
  search of the probe's own app data folder only: the marker in the `env` entry and the inherited one were not found. On 1.5.25
  the `env` marker was found in plaintext in the conversation database (below). This does not make the field safe: older
  versions stored it, and nothing outside that folder was searched. The NO-GO for secrets in `env` entries stands.
- **The system prompt append is stored** in `<app data>/conversations/<id>.db` in plaintext (found by its marker in the same
  search), so it must never hold a secret. Read in the source, not tested: the app appends the chat's instructions file, which
  names `DM_SESSION_TOKEN` and, for a project-less chat, the path of its token file, but holds no token. A cult member's file
  also quotes the missions people and agents wrote, unmasked (`cultRules.ts`).

- Observed (zero turns): a stdio server in `session/new` `mcpServers` (`{name, command, args, env:[{name,value}]}`) starts at once, in the session `cwd`, **inherits agy's environment** (it saw `DM1216_INHERITED_CANARY`) and its `env` entries, and receives `server/discover` (we answer error -32601; harmless), `initialize`, `notifications/initialized`, `tools/list`, `notifications/roots/list_changed`. The tool schema is cached at `<app data>/mcp/<server>/echo.json`. stdin closes when the session process exits.
- **Resume:** `session/resume` with `mcpServers: []` in a new process starts **no** server; with the entry passed it starts it. The server must be passed again on every resume.
- **Canary search** (`grep` of all bytes under `~/.gemini`, UTF-8 and UTF-16): the canary present only in agy's inherited environment is found **nowhere**. The canary in the `env` entry is found **in plaintext in `<app data>/conversations/<id>.db`** (protobuf: `{name, command, args, env[]}` stored with the conversation, several copies). It is not in logs, transcript or the MCP cache. The search command (PowerShell/Node walk, any tool works): search every file under `~/.gemini` for the canary string; the hit list was exactly the one `.db` file for the entry canary and empty for the inherited canary.
- Not observed (needs a turn): how the call shows over ACP (tool name/input), whether mode `default` raises `session/request_permission` for it, and the tool call completing. Zero permission requests arrived during the failed turn.
- **Decision:** the MCP bridge is **GO only with the secret delivered through the inherited environment** (set the variable in the spawned `agy acp` environment; the server reads it from `process.env`). **NO-GO for putting a grant or token in a `mcpServers[].env` entry**, because it is persisted unencrypted in the conversation database. Fallback for the bridge ticket: inherited env var plus a non-secret `env` entry (server name, port); if a per-session secret is unavoidable, use a one-use token that the app invalidates when the session closes. The tool-call/permission behaviour stays UNVERIFIED until the account is restored: the bridge ticket must run that single live check first.

## P2 System prompt append: GO, also changed on a resume

**1.6.7.** The reply of a new session ended with the appended word (`ZEBRA`). Resumed in a new process with another append, it
ended with the new word (`WALRUS`) and still knew the number from before (`resume_servers`). The model's thought mentions two
conflicting instructions and prefers the later one, so the old text stays in the conversation beside the new. A resume without
any append was not tried with a turn.

- Observed (zero turns): `session/new` with `_meta:{antigravity:{systemPrompt:{append}}}` is accepted; the append text is **persisted in `<app data>/conversations/<id>.db`** (canary found there only). `session/resume` in a new process with a different `_meta` append is accepted but the new text is **not** written anywhere on disk (not found under `~/.gemini`); resume without `_meta` is accepted.
- Not observed: whether the instruction holds in each case (needs replies). Replies to quote: none, no model output exists.
- **Decision:** GO to send the append on `session/new` (persisted with the conversation, so it should survive resume without resending [INFERENCE]). On resume, a changed append is **not persisted**: whether it is applied in memory is UNVERIFIED. Fallback for the launch ticket: put the instruction in the first user prompt of a conversation, and re-send it as a prefix on a resumed conversation where the instruction must change.

## P3 Transcript: GO (from existing on-disk transcripts; sample committed; subagent rows UNVERIFIED)

Fixtures: `src/core/space/fixtures/usage/antigravity/main-session.transcript.jsonl` (13 of 78 rows, content trimmed, paths/e-mail replaced, ids replaced) and `text-only-session.transcript.jsonl`.

- **Path:** `<app data>/brain/<sessionId>/.system_generated/logs/transcript.jsonl` (default app data `~/.gemini/antigravity-cli`; the folder name is the session id). Also `transcript_full.jsonl` and `chunks/transcript/NNNNNNNN.jsonl`, `chunks/transcript_full/NNNNNNNN.jsonl` (chunks of about 100 KiB, same rows). The files exist even when the turn failed (one `USER_INPUT` row).
- **`transcript.jsonl` vs `transcript_full.jsonl`:** same rows and keys; the short file truncates long `content` (about 4100 chars) and `tool_calls` and adds `truncated_fields: ["content"|"tool_calls"]`; the full file has complete values. A usage reader needs only the token fields, which are identical in both.
- **Row fields:** every row: `step_index` (int, 0-based, order), `source` (`USER_EXPLICIT`, `MODEL`, `SYSTEM`), `type`, `status` (`DONE`, `RUNNING`, `ERROR`, `CANCELED`), `created_at` (UTC `Z`, second resolution), `content` (string). Extra: `error` on `ERROR` rows; `truncated_fields` in the short file.
  - `USER_INPUT` (`USER_EXPLICIT`): `content` is `<USER_REQUEST>…</USER_REQUEST><ADDITIONAL_METADATA>…local time…</ADDITIONAL_METADATA>` plus, when the model changes, `<USER_SETTINGS_CHANGE>` naming the model in human form.
  - `PLANNER_RESPONSE` (`MODEL`): `model` (slug), `input_tokens`, `cache_read_tokens`, `output_tokens`, optional `thinking` (string, reasoning text), optional `content` (final answer text, absent when only tools are called), optional `tool_calls[]` of `{name, args}` where each arg value is a JSON-encoded string (e.g. `"\"C:\\\\…\""`). Tool names seen: `read_file`, `run_command`, `search_web`, `ask_question`, `write_file`. A `CANCELED` row carries token fields but no `tool_calls`.
  - `GENERIC` (`MODEL`): tool results, `content` = `Created At:/Completed At:` header plus output; `RUNNING` for background tasks (`task-<step>` with `<sessionId>/task-N` id, log at `.system_generated/tasks/task-N.log`, completion message JSON under `.system_generated/messages/<uuid>.json`, delivery state in `messages/read.json`); `ERROR` rows have `error`.
  - `SYSTEM_MESSAGE` (`SYSTEM`): injected system notice, `content` starts "The following is a <SYSTEM_MESSAGE> not actually sent by the user".
- **Tokens (usage reader contract):** each `PLANNER_RESPONSE` is one model call. `cache_read_tokens` of call *k* equals `cache_read(k-1) + input(k-1) + 1`-ish (13170 = 13169+1; 31567 = 13170+18396+1; 53889 = 31567+22321+1). So **cached input is NOT inside `input_tokens`**: `input_tokens` is the new, uncached prompt part, and the full prompt is `input_tokens + cache_read_tokens` (one row has `cache_read_tokens` 154318 against `input_tokens` 2683, which would be impossible if cached were included). No cache-write field exists. **Thinking tokens have no field**: `thinking` is text only; whether `output_tokens` includes them is not provable from the file (UNVERIFIED; treat `output_tokens` as total output). Sum per row; do not take the last row as cumulative. `model` is per row (a model switch shows in later rows and in `USER_SETTINGS_CHANGE`).
- **Prompt storage:** a user prompt is a `USER_INPUT` row. A prompt sent while a turn is running (step 76 in the fixture, 8 s after the previous model row) is simply the next `USER_INPUT` row; the model call that follows it was `CANCELED` yet still records token counts. A mid-turn prompt sent over ACP was not observed (no live turn).
- **Native subagents:** none exists on this host and none can be created without a turn: UNVERIFIED. Evidence for later work: the sessions list agents named `DeepInvestigator`, `image-generator` (stored in the conversation db) and `agy conversations list` has a `ROLE` column (`main`), so subagents appear to be separate conversations with another role [INFERENCE]. Fallback for the usage ticket: read every `brain/*` folder in the folder's conversation list and attribute rows by session id; add parent linking when the first subagent sample exists.
- `agy conversations list` (id, size, modified, status, title) and `agy conversations clean -y <id>` work for cleanup.

## P4 `--dangerously-skip-permissions`: GO, nothing is asked

**1.6.7.** In Default mode with the flag, a shell command that wrote a file ran with no permission request (`unattended`); without
the flag the same kind of command was asked about (`approval_allow`). Other modes with the flag were not recorded.

Flag exists on `agy acp` (`Auto-approve all tool permission requests`). Needs a command and file-write turn in each mode; none possible. Observation: `session/request_permission` count was 0 in the failed turn (no tool ran). Fallback for the launch ticket: do not pass the flag; implement the permission request handler (our client already answers `session/request_permission`) and map the app's Ask/Auto chips to `session/set_mode` (`default`, `auto`, `accept-edits`, `plan`).

## P5 Concurrency: GO for two turns at once

**1.6.7.** Two `agy acp` processes on one app data folder, each in its own repository, ran overlapping turns; both ended
`end_turn` with their own replies (`turn_text` and `plan`). Two turns in one repository were not tried.

Two `agy acp` processes in one folder with the same `--app-data-dir`, each with a live `session/new`, ran with empty stderr and distinct session ids; the second process also `session/resume`d the first's live session without error. Stop reasons: not applicable, **no turn was run**, so the two simultaneous turns are UNVERIFIED. Fallback: one `agy acp` process per chat (never share), serialize turns per session id, unique `--app-data-dir` only for tests. Note `<app data>/presence/<sessionId>.lock` files exist per live session.

## P6 Terminal resume: GO for terminal opening an ACP conversation (zero-turn); the reverse not observed

**1.6.7.** Not rerun: the terminal has no `--app-data-dir`, so a live check would have to use the person's own conversations
folder, which this ticket may not touch. Whether ACP sees a turn made in the terminal stays open.

An empty conversation created over ACP in the default app data appears in `agy conversations list` as `(untitled)`. `agy --conversation <id>` (no pty, 12 s) opened it (`GetConversationDetail: found conversation …`, `Full redraw completed … items 1`), started the global MCP server and listed its tool. Afterwards `session/resume` of the same id from a fresh ACP process succeeded. A conversation *continued* in the terminal with a turn was not possible. The terminal has no `--app-data-dir` flag (`flags provided but not defined`), so only the default `~/.gemini/antigravity-cli` store is shared between ACP and terminal: **GUI chats that must move to the terminal must run with the default app data**. Fallback: none needed for the open path; for the return path re-verify with one live turn.

## P7 Sign-in status: GO for signed in; signed out not observed

**1.6.7.** Signed in, `agy models` lists the models and an ACP session starts in a fresh app data folder, so the sign-in does not
depend on that folder. The signed-out state needs a sign-out, which an agent may not do; `auth_required` stays synthetic.

`agy models` prints `Fetching available models...` then `slug<TAB>display name` lines, exit 0. An empty `HOME`/`USERPROFILE` still authenticates (OS keyring), and `agy models` has no `--gemini-dir` flag (`flags provided but not defined`), so the unauthenticated state cannot be reached without signing out. With a dead proxy (`HTTPS_PROXY=http://127.0.0.1:9`) it prints `Error: timed out waiting for available models`, exit 1 after about 10 s. Fallback: treat exit 0 with at least one model line as "signed in"; exit non-zero or no lines as "not signed in or unreachable" and show the Sign in action (the interactive login is `agy acp --login`).

## P8 Terminal tools and same-name servers: the configured server takes the name

**1.6.7.** The behaviour changed: both servers of one name now start. The **configured one keeps `darkmechanicus`, and the one the
app passes is renamed `darkmechanicus_466683aa` without notice**. A test call to `darkmechanicus` went to the configured server;
that `dm_call` and mail calls would go there too is an inference. The name of a server therefore proves nothing about whose it is.
A random name (`dm_computer_<32 hex digits>`) is kept whole. Project-level entries started no server, so their precedence is
unproven (`antigravity-acp.md` names the four that were tried).

`agy mcp add --env K=V <name> <cmd> [args]` writes `~/.gemini/config/mcp_config.json` (shared by every app data folder). The terminal started the global server in its working folder with the inherited environment and the entry's `env` and listed its tool. An ACP `session/new` with `mcpServers: []` also starts the global server (so GUI chats load the person's global servers). When the GUI passed a server with the **same name** as a global entry, **only the global entry started; the GUI one was ignored with no error**. Fallback for the bridge ticket: give the app's server a unique name (for example `darkmechanicus-<id>`) and never rely on overriding a global entry. `agy mcp list` was "No MCP servers configured." before and after (restored).

## Summary

| Q | Result | Fallback |
|---|---|---|
| P1 | GO; asked about in all four modes; the inherited environment is readable by every configured server | decide where the grant goes |
| P2 | GO; holds on new and, changed, on resume | none needed |
| P3 | GO (shape, tokens); subagent rows UNVERIFIED | scan all brain folders |
| P4 | GO; nothing asked in Default with the flag | only for an unattended chat |
| P5 | GO; two overlapping turns on one app data folder | one process per chat |
| P6 | GO open from terminal; a turn made in the terminal not observed | default app data only |
| P7 | GO signed in; signed out not observed | exit code and model lines |
| P8 | same name: the configured server takes it, ours is renamed | never trust a server by its name; random name |

Cleanup: scratch folders, `~/.gemini/dm1216-*` and the one default-store conversation created for P6 were removed. agy's own `~/.gemini/antigravity-cli/log/*` files that mention probe paths remain (agy-owned, no canary).
