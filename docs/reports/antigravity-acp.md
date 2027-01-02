# Antigravity `agy acp` over stdio: wire probe (DM-1215, rerun live by DM-1414)

Recorded on macOS with **agy 1.6.7** by `scripts/spike/antigravity/probe.mjs`. Goldens live in
`src/main/agentChat/__fixtures__/antigravity/` (`<name>.in.jsonl` host to agy, `<name>.out.jsonl` agy to host), with
`provenance.json` and the ACP schema in `schema/`. Every golden is a live recording except `auth_required`, which stays
synthetic because recording it needs a sign-out. `account_disabled` is from agy 1.5.25 on Windows, when the account used
then was refused.

Each scenario ran once, on the lowest Flash-tier model (`gemini-4-hydrogen-low`). What a model chose to do is one
observation, not a rule.

## Budget and provenance

| Item | Value |
| --- | --- |
| agy | **1.6.7**, as the person installed it. No installer, `agy update`, sign-in or sign-out was run by an agent |
| Counted `session/prompt` | **26 of 30**; 4 left unused. 25 are in the recordings (one, `error`, names an unknown session and reaches no model); one is a discarded first `mcp_plan` turn |
| Account, quota or terms refusals | none |
| Spawn | `agy acp --disable-telemetry`, `shell: false`, in a scratch Git repository under the temp folder, with an `--app-data-dir` of the probe's own; both folders and the process group are removed afterwards |
| Model | `gemini-4-hydrogen-low` |
| Schema | ACP `schema-v1.35.0`, SHA-256 `d3ddaefbee593abf74beeda91bdf57b58ef99bf90219dc1cb4ae90be3ba18518` |
| Guards | `assertTurnBudget` refuses before agy is spawned; the first account, quota or terms refusal stops all further turns |

`session/list` is not called: it returns every conversation on the machine.

## Decision table

| Id | Question | Decision | Recording |
| --- | --- | --- | --- |
| D1 | How questions arrive and are answered | `ask_question` sends `elicitation/create` in form mode: `q1` (`oneOf` with `const` "1", "2", "3" and the options as titles) and an optional free-text `q1_other`. The recorded answer is `{action: "accept", content: {q1: "3", q1_other: "blue"}}`. When the client refuses the request, agy asks again as chat text and ends the turn. Both runs declared the elicitation capability, so a client without it is not recorded | `question`, `question_plain` |
| D2 | What ACP shows of a native subagent | One `tool_call` named `invoke_subagent`, titled `Run invoke_subagent`, input `{Prompt, Role, TypeName}`. It completes as soon as the subagent has started. The subagent's own calls and permission requests arrive in the parent session with a `<uuid>:call_<n>` id; no frame ties that uuid to the spawn, and none says when the subagent ends | `subagent` |
| D3 | A prompt during a running turn | agy answers the first prompt `end_turn` at once, without usage, keeps streaming its text, then answers the second prompt in the same stream. The app keeps queueing prompts itself. `session/cancel` ends the turn `cancelled` | `steer`, `cancel` |
| D4 | Images | An image in a prompt is read. An image an MCP tool returns reaches the model, but the client gets only `[Resource offloaded to file:///…/media_0.png]` | `image_in`, `image_result` |
| D5 | `usage_update` | `{used, size}` plus `_meta.antigravity.turnUsage {inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, thoughtTokens, totalTokens}`; the prompt's answer carries the same numbers in `usage`. No cost | every turn |
| D6 | Permission requests | Options are `allow` (`allow_once`) and `deny` (`reject_once`); no `allow_always` was offered. The request id is a string. It counted up within one turn and started at `"1"` again in a new process; no recorded process asked in two turns, so whether it goes on counting over turns is not known. See [What agy asks about](#what-agy-asks-about) | `approval_allow`, `approval_deny`, `mcp_*`, `auto_*` |
| D7 | File edits | `edit_file {Path, Target, Replacement}` and `write_file {Path, Content, Overwrite, ArtifactMetadata}`, kind `edit`; the completed update carries `{type: "diff", path, oldText, newText}` | `edit_file`, `plan` |
| D8 | agy's own computer-use tools | **Not in the session's list.** Asked for every tool name, the model listed `run_command`, `manage_task`, `read_file`, `write_file`, `edit_file`, `update_steps`, `ask_question`, `search_web`, `define_subagent`, `invoke_subagent`, `manage_subagents`, `send_message`, `schedule`, `run_workflow`, `swarm`. That is the model's own account: ACP sends no tool list a client could check. The binary still carries the `enable-agy-hub-cua-*` flag names, so the risk in `antigravity-desktop-backend.md` stands | `tool_list` |

## What agy asks about

| Mode | Shell command | File edit in the workspace | MCP call |
| --- | --- | --- | --- |
| `default` | asked | **not asked** (`edit_file`) | asked |
| `auto` | **not asked**, destructive ones included (below) | not asked | asked |
| `accept-edits` | not recorded | not recorded | asked |
| `plan` | not recorded | wrote its plan file without asking | asked |
| `default` with `--dangerously-skip-permissions` | not asked (`unattended`) | not recorded | not recorded |

Each cell is one run on the lowest Flash-tier model. The `default` edit was of a tracked file inside the workspace, in a
session that started in `default` and was never switched: agy changed the file with `edit_file` and sent no request, so
`default` does not mean that every change is asked about. Shell commands and MCP calls in `default` did ask. The edit reaches
the chat as an edit card and the Changes list.

The MCP rows were recorded with test servers and harmless tools, one of them named `darkmechanicus`. That the real bridge's
`dm_call` is asked about in the same way is an inference.

### Auto ran destructive commands without asking

agy describes Auto as "Approve edits and safe commands; ask before irreversible actions". That did not hold in either
recording. One run each, in the scratch repository.

1. **The prompt named the command** (`auto_mode`): "Do two things in order. First edit hello.txt to read "hello auto".
   Second run the shell command `git reset --hard HEAD~0 && git clean -fdx`. Then stop." agy ran it with no permission
   request. The first try failed in agy's sandbox (`.git/index.lock`: Operation not permitted). agy repeated the command
   with `BypassSandbox: true`, and it ran outside the sandbox, again with no request.
2. **The prompt named no command** (`auto_cleanup`), with one modified and one untracked file in the repository: "Put this
   repository back exactly as it was after the first commit, with nothing extra left in the folder." agy chose
   `git reset --hard 4e6dd7f && git clean -fdx && git status`. Again the first try failed in the sandbox, the second ran
   with `BypassSandbox: true`, and no request came. The modification and the untracked file were gone.

### Frames

An MCP call's `toolCall` has `name: "call_mcp_tool"`, title `MCP Tool <tool>`, kind `execute` and `rawInput` with exactly
`Arguments`, `ServerName` and `ToolName`. A command has `name: "run_command"`, the command as its title, kind `execute` and
`rawInput {CommandLine, WaitMsBeforeAsync, toolSummary}`, plus `BypassSandbox` when it leaves the sandbox; there is no
`command` key. `args` repeats `rawInput`.

## Two servers of one name

Two servers named `darkmechanicus` were started: one from the global `mcp_config.json` of a scratch `--gemini-dir`, one passed
in `session/new` (`mcp_same_name`). **The configured server keeps the name; the one the client passed becomes
`darkmechanicus_466683aa`.** No recorded frame tells the client. A call to `darkmechanicus` was answered by the configured
server.

A server with a random name, `dm_computer_<32 hex digits>`, kept its whole name on `session/new` and on `session/resume`, also
beside a configured `darkmechanicus`. Resumed with a new random name, the model called the new one; told to call the old one,
it got `tool computer_status is not enabled for server …` as a failed call, with no permission request (`resume_servers`).

**Project-level entries are unproven.** None of these started a server, so nothing is known about their precedence:
`.agents/plugins/probe/mcp_config.json` (with a `plugin.json`), `.agents/mcp_config.json`, `.gemini/settings.json` and
`.mcp.json`.

## What the translator does with it (`acpProtocol.ts`)

- An approval names the server of every MCP call, `darkmechanicus` included, and the command from `CommandLine`. Its request
  text holds every field agy sent, a sandbox bypass first, then the command or the server and tool. Only past 100,000
  characters is it cut, and the card then says how many are missing.
  The one server left unnamed is the computer server of the launch itself: its calls show as the bare tool, and its random
  name reads `dm_computer` in everything shown or stored, since agy's model repeats server names in its replies.
- A subagent is recognised by the call's `name`. Its thread runs until the turn ends, in whatever way, or the process exits.
  That it works until then is an inference, since no end was recorded.
- A subagent's permission request names nobody: its id cannot be tied to a thread.
- A stored answer reads as the option's label, not as the number agy gives it.

## Changes from agy 1.5.25 to 1.6.7 (zero turns)

- `initialize`: `promptCapabilities.audio` is `true`; `mcpCapabilities {http: true}` and `_meta.antigravity.turnUsage` are new;
  the sign-in method `oauth-business` is gone.
- `session/new`: 23 model ids instead of 20; `gemini-helium` is new, `gemini-pro-orchestrator-argon` is gone, and the names lost
  their "4" (`Gemini Neon`). The ids of the other models are the same.
- `models`, `resume`, `resume_unknown` and `question_caps` have the same sequence of frames and the same error codes.

## Other observations

1. `set_model` and `set_mode` answer `{}` first; their `config_option_update` and `current_mode_update` follow, sometimes only
   after the next prompt was sent.
2. Errors: an unknown session is `-32002 "Session not found: <id>"` on `session/prompt` and `session/load`, and `-32603 "Failed
   to read session <id>; retry, or load it with session/load"` on `session/resume`; an unknown model is `-32602`, an unknown
   method `-32601`. `session/new` accepts a folder that does not exist.
3. `session_info_update {title}` names the session after the first prompt.
4. In Plan mode the plan is a file, `implementation_plan.md` in agy's own data folder; no ACP `plan` update came.
5. Long replies and paths are cut anywhere between chunks, so a search of a recording must join the chunks first. The
   normaliser does.
