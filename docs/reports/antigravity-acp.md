# Antigravity `agy acp` over stdio: wire probe (DM-1215)

Probed on the Windows host with `scripts/spike/antigravity/probe.mjs`. Goldens live in
`src/main/agentChat/__fixtures__/antigravity/` (`<name>.in.jsonl` host to agy, `<name>.out.jsonl` agy to host,
`<name>.synthetic.out.jsonl` for unrecorded behaviour), with `provenance.json` and the ACP schema in `schema/`.

**O** = observed on the wire. **S** = synthetic: written from the ACP v1 schema and `docs/reports/autonomous-acp.md`, validated
against the schema, never produced by agy. Anything built on an S row is a guess.

## Headline finding: the signed-in account cannot run a model turn

Every `session/prompt` on this host, with `gemini-4-hydrogen-low` and with `claude-sonnet-5-5-low`, is answered with a single
`agent_message_chunk` and then `{"stopReason":"end_turn"}`:

> This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using
> this product. Submit Appeal: https://antigravity.google.com/appeal

No thought chunks, tool calls, permission requests or real usage figures ever arrive (`usage_update` stays `used: 0`).
Real recording: `account_disabled`. Consequence: **every scenario that needs model output is synthetic and every D1 to D7
row is UNVERIFIED.** Live work was stopped after the second disabled turn on the orchestrator's decision. The account needs
an appeal or another account before these can be recorded; rerun `node scripts/spike/antigravity/probe.mjs <scenario>`
(the scenarios and prompts are already written) and `fixtures.test.ts` will require the `.synthetic` label to be dropped
(delete the entry from `provenance.json` `synthetic`).

## Budget and provenance

| Item | Value |
| --- | --- |
| agy | **1.5.25** (`%LOCALAPPDATA%\agy\bin\agy.exe`). The planner saw 1.5.24; agy updated itself at 2026-12-05T10:52:42Z (exe mtime). No installer or `agy update` was run by an agent. |
| Spawn | `agy acp --disable-telemetry`, `shell: false`, cwd a fresh scratch git repo under the temp folder, process tree killed by PID and folder removed afterwards |
| Counted `session/prompt` | **3 of 40**: 2 disabled-account model turns, 1 prompt to an unknown session id (`error`, no model) |
| Model slug | `gemini-4-hydrogen-low` (lowest tier listed by `agy models`); the recorded `account_disabled` pair used `claude-sonnet-5-5-low` |
| Schema | ACP `schema-v1.35.0` `schema.json`, SHA-256 `d3ddaefbee593abf74beeda91bdf57b58ef99bf90219dc1cb4ae90be3ba18518` |
| Guard | `assertTurnBudget` refuses before agy is spawned (exit 1, "turn budget exhausted"); asserted in `fixtures.test.ts` |

## Fixtures

| Fixture | Kind | Shows |
| --- | --- | --- |
| `init` | O | `initialize` + `session/new` |
| `question_caps` | O | `initialize` with `clientCapabilities.elicitation.form`: `agentCapabilities` are identical to without it |
| `models` | O | `set_model`, `set_config_option` (thought_level, mode), `set_mode`, unknown model |
| `resume` | O (lifecycle only) | `session/list`, `close`, `resume`, `load` of a live session; context proof turn not possible |
| `resume_unknown` | O | errors for an unknown session |
| `error` | O | unknown-session prompt, unknown method, bad cwd accepted |
| `account_disabled` | O | the disabled-account turn |
| `turn_text`, `tool_command`, `edit_file`, `approval_allow`, `approval_deny`, `auto_mode`, `unattended`, `question`, `question_plain`, `plan`, `image_in`, `image_result`, `cancel`, `steer`, `subagent` | **S** (`.synthetic.out.jsonl`, listed in `provenance.json`) | The shapes a working account would be expected to produce. `auth_required` (-32000) is also unrecorded because it needs signing the person out. |

## Observations (all O)

1. `initialize` returns `protocolVersion: 1`, `agentInfo {name: "Antigravity ACP Server", version}`, `promptCapabilities {image: true, audio: false, embeddedContext: true}`, `sessionCapabilities {resume, close, load, list, additionalDirectories, fork}`, `auth.logout`, `_meta.antigravity {tier, systemPrompt: {append}, autoReview}`, four `authMethods` (`oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`). It also duplicates keys in snake case (`load_session`, `session_capabilities`): clients must tolerate unknown keys.
2. `session/new {cwd, mcpServers}` returns `sessionId`, `models.availableModels` (20 ids), `modes` (`default`, `accept-edits`, `auto`, `plan`; `auto` is described "Approve edits and safe commands; ask before irreversible actions") and `configOptions` (`model` with 8 base values, `thought_level` 4 values, `mode` 4 values). A nonexistent cwd (`Z:/no/such/dir`) is accepted.
3. Config model ids differ from model ids: `session/new` lists `gemini-4-hydrogen-low` while the `model` config option lists `gemini-4-hydrogen` (the level is `thought_level`).
4. After `session/new` agy pushes `available_commands_update` (goal, compact, schedule, browser, plan, grill-me, teamwork and others) and `usage_update {used: 0, size: 1048576}`.
5. `set_model` answers `{}` then a `config_option_update`. `set_config_option` answers `{configOptions}`; changing `mode` through it also emits `current_mode_update`. `set_mode` answers `{}` plus `current_mode_update {currentModeId}` and `config_option_update`. Unknown model: `-32602 "Unknown model ID: <id>"`.
6. Errors: unknown session on `session/prompt` and `session/load` is `-32002 "Session not found: <id>"`; `session/resume` of an unknown session is `-32603 "Failed to read session <id>; retry, or load it with session/load"`; unknown method is `-32601 "Method not found: <method>"`. `session/close` of an unknown session succeeds with `{}`.
7. `session/list {cwd}` is not filtered by cwd: it returns every stored session on the machine (`sessionId`, `cwd` as `/C:/...`, `title` = first prompt, `updatedAt`), including sessions of other probes. Never show it unfiltered.
8. `session/resume` and `session/load` of a live session both return the full `session/new` shape (including `models`, `modes`, `configOptions`) and no history replay was seen for a session with no turns.
9. Every message carries `"jsonrpc":"2.0"`; responses to requests arrive with the same integer id. Client-to-agent frames and agent frames all validate against the committed schema.

## Decision table

All rows are UNVERIFIED because the account is disabled; "Expected" is what the synthetic fixture assumes and what a translator may code against only behind a feature flag.

| Id | Question | Decision | Fixture | Expected (synthetic) / observed |
| --- | --- | --- | --- | --- |
| D1 | How questions arrive and how an answer is returned | **UNVERIFIED** | `question` (S), `question_plain` (S), `question_caps` (O) | Observed: declaring `elicitation.form` does not change `agentCapabilities`. Assumed: with the capability the `ask_question` tool sends an `elicitation/create` form request (`mode: "form"`, `requestedSchema`) answered `{action: "accept", content}`; without it the question is chat text and the answer is the next prompt. |
| D2 | What ACP shows of a native subagent and whether its permission requests reach the client | **UNVERIFIED** | `subagent` (S) | Assumed: one outer `tool_call` titled `invoke_subagent` with `tool_call_update` content carrying inner progress and the final result; inner permission requests are forwarded with their own `toolCallId`. |
| D3 | What a prompt during a running turn does and how a queue would be observed | **UNVERIFIED** | `steer` (S), `cancel` (S) | Assumed: the first prompt ends `cancelled`, the second runs. Either queueing (both end `end_turn` in order) or a `-32xxx` busy error is equally plausible; do not rely on it. `session/cancel` is a notification and the turn ends `stopReason: "cancelled"` (ACP spec). |
| D4 | Shape of image results | **UNVERIFIED** | `image_result` (S), `image_in` (S) | Assumed ACP `ImageContent` (`type: "image"`, `mimeType`, base64 `data`) inside `tool_call_update.content[].content`. Image prompt blocks are advertised (`promptCapabilities.image: true`, O). |
| D5 | Fields of `usage_update` | **UNVERIFIED for non-zero use; GO for the idle shape** | `init` (O), `turn_text` (S) | Observed: `{sessionUpdate: "usage_update", used, size}` with `size: 1048576`, `used: 0`. No `cost` field was seen. |
| D6 | Permission option kinds offered | **UNVERIFIED** | `approval_allow`, `approval_deny` (S) | Assumed ACP kinds `allow_once`, `allow_always`, `reject_once` (`reject_always` possible); the client answers `{outcome: {outcome: "selected", optionId}}` or `cancelled`. `auto` mode is described to ask only for irreversible actions (O, mode description). |
| D7 | Tool names and inputs file edits carry | **UNVERIFIED** | `edit_file` (S), `auto_mode` (S) | Assumed `kind: "edit"`, content `{type: "diff", path, oldText, newText}`, `locations [{path}]`. Real tool names and `rawInput` keys are not known; the synthetic names are placeholders. |

## Synthetic fixtures (all UNVERIFIED)

`turn_text`, `tool_command`, `edit_file`, `approval_allow`, `approval_deny`, `auto_mode`, `unattended`, `question`,
`question_plain`, `plan`, `image_in`, `image_result`, `cancel`, `steer`, `subagent`. The unattended run (`--dangerously-skip-permissions`) is the
only fixture whose argv differs (see `provenance.json`). `question_plain` and `question_caps` split the with/without
elicitation case.

## Not recorded

`auth_required` (-32000): needs signing the person out. MCP servers, system-prompt append, on-disk transcripts and the terminal
belong to the integration probe ticket.
