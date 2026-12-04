# 0012 — Artis persona harness: a persona field over the worker grant, questions returned to the Magos

- **Status:** proposed (DM-1191, research)
- **Date:** 2026-12-04

## Context

Artis must exist in two forms (epic "Artis", Sprint 1): a **top-level chat** started from a third role card next to
Magos and Lexmechanic, which asks the **person** its questions, and the **`skitarii-artis` OMP task agent** a Magos
summons, which asks the **Magos** and never the person. The harness knows four grant roles (`CHAT_ROLES`,
`src/shared/agents/chat.ts`) and three root callsigns (`rootCallsignOf`, `src/shared/agents/callsign.ts`). This record
answers the ticket's six questions with the code read and the commands run on the person's Mac, then recommends one
design for the build tickets DM-1196, DM-1197, DM-1205 and DM-1209.

### Host and pins

| Item | Value |
| --- | --- |
| Machine | Apple Silicon (`uname -m` → `arm64`), macOS `27.2.1` (`sw_vers` build `26B131`) |
| Repository | worktree of `sprint/artis-modelling-persona-s1` at `bc863076` (= `origin/main`, v0.106.0) |
| OMP | `omp/19.2.1` (`~/.local/bin/omp`, sha256 `43943119837612b2da72250ab7efe22ff8ca239eabebd4f702f34e3a144fdd3d`) |
| Claude Code | `2.1.332 (Claude Code)` |
| Node | `v24.8.0` |
| Probe folder | `$TMPDIR/artis-probe-<attemptId>/` (package `pkg/`, scratch Git repo `work/`, sessions `sessions/<probe>/`); removed at the end |

Every OMP probe ran `omp -p --model anthropic/claude-haiku-5-5 --no-extensions -e <probe>/pkg --config <overlay>
--session-dir <probe>/sessions/<X> --no-title --no-lsp "<prompt>"` from `work/`. `--no-extensions` keeps the person's
own extensions out; `-e` loads only the probe package; `--config` overlays apply to that run only; the person's
`~/.omp` config was not edited (OMP still writes its own logs, blobs and model cache under `~/.omp/agent`, as every
OMP run does). Haiku was used because it is the cheapest subscription model; probe runs cost under $0.01 each
(session `usage.cost`), on the person's existing OMP sign-in, no paid API key.

Probe package (sha256):

| File | sha256 |
| --- | --- |
| `pkg/package.json` (`{"omp":{"extensions":["./index.ts"]}}`) | `e3344ad77afa8d3ae44bad45f6cc4199819e83981adf5a1c32d7e65927d15f5b` |
| `pkg/index.ts` (probe extension, below) | `a6ee30ac137def690ffde9dcdca28d933feac79cd1dfc6e3fb0274677cfe29ba` |
| `pkg/agents/skitarii-artis.md` | `50aa2389d55d47d3753f84e196ddf7ef5b5ca37368f5556671d61f21fee2e65b` |
| `pkg/agents/probe-default.md` (no `tools:`) | `319b0e0c07df0d9fa4cb99b9242c7381294ad3325a41340a0876f3a91350c236` |
| `pkg/agents/probe-ask.md` (`tools: read, ask`) | `0b48cf94d3390b91fe22d53aad50abe48f5d4e44684f38a8bfd3cae41baf6841` |
| `pkg/agents/probe-list.md` (`model: ["@artis", "@default"]`) | `c729613f3e7336bd5355f725bf7590486fc2262548075d20ccc91bb34c3e0c28` |
| `overlay.yml` (`async.enabled: false`) | `ec5e5b13420588478d3e925cddf301847f35d30d47433d8020ce15b32cf1f9d9` |
| `overlay-roles.yml` (+ `modelRoles.artis`, `task.perCallModel: on`) | `6f741025a15a94281070932e5bf4f50e1a2ab4d4110e8d5fa467af35c54529cd` |
| `overlay-percall.yml` (+ `task.perCallModel: on`) | `ebd36184119875862bac2c44876988e1171b990604b365eea95de0a14afdc402` |

The probe agent file, as run:

```markdown
---
name: skitarii-artis
description: Artis, the 3D modelling persona, summoned by a Magos for a 3d-art ticket. Asks only its parent.
tools: read, grep, glob, bash, edit, write
model: "@artis"
---
You are Artis, a 3D modelling specialist summoned by a Magos (your parent agent). You never ask the person anything:
no `ask`, no `wait_for_human`, no `contact_waiting_human`, no `dm_call` with `ask_human`.

Before any modelling work, check the brief for these decisions: subject and style, target triangle budget, real-world
size, materials and output format. If any is missing or ambiguous and you cannot settle it from the brief, the saved
plan or the repository, stop at once without starting work and make your final answer exactly this block:

## Questions for the Magos
1. <question> | Options: <a>; <b> | Recommendation: <a> because <reason>
(one numbered line per open decision)
## State
<what you did so far, or "Nothing started.">

When every decision is settled, do the work. (Probe: for this run, do no modelling; if nothing is open answer "READY".)
```

The probe extension (`pkg/index.ts`) logs every session's `ctx.agent`, `ctx.hasUI` and `pi.getActiveTools()` and every
`tool_call` to a JSONL file; registers stubs named `wait_for_human`, `contact_waiting_human` and `dm_call` (the
Skitarii extension's person-facing tool names; the stubs send nothing); with `ARTIS_PROBE_STRIP=1` removes
`ask`/`wait_for_human`/`contact_waiting_human` from a subagent with `pi.setActiveTools` at `session_start`; and in a
subagent blocks a person-facing call from `tool_call` (`ask`, `wait_for_human`, `contact_waiting_human`, `dm_call`
with `ask_human`/`get_human_answer`, or `bash` naming those commands) with
`{ block: true, reason: 'A summoned agent never asks the person: return your questions to your parent in a "## Questions for the Magos" block and stop.' }`.

## 1. Top-level form: a new grant role or a persona field

**Code read.** `CHAT_ROLES` (`src/shared/agents/chat.ts:25`) is the chat record's `role` enum and also the grant role
the desktop issues (`src/main/agents/chatGrants.ts:51`, `issueChatGrant`). The same four values are spelled out again,
independently, in:

- SQLite `CHECK` constraints in `src/core/db/migrations.ts`: `sessions.role` (line 23), `comments.author_role`
  (302), `grants.role` (396), `sessions_v2.role` (411) and `agent_mail_endpoints.chat_role` (1316). SQLite cannot
  alter a `CHECK`; each needs a table-rebuild migration and a `SCHEMA_VERSION` bump (now `42`).
- `SessionRole` (`src/shared/domain/views.ts:39`), `GRANTABLE_ROLES` (`src/core/services/grants.ts:30`),
  `MAILBOX_ROLES` (`src/core/services/agentMail.ts:70`), `SESSION_ROLES` of the portable export
  (`src/core/repo/portable.ts:610`), the `issueGrant` schema (`src/core/commandSchemas.ts:295`), the MCP server's
  `AGENT_ROLES` (`src/mcp/args.ts:30`), the role-capability table (`src/core/authz.ts:235`), the extension's
  `DM_CHAT_ROLES` (`resources/skitarii/extension/dmClient.ts:92`), `ROLE_LABELS` (`src/renderer/src/agents/chatList.ts:6`),
  the plan-experiment schema (`src/core/plan/experiments.ts:141`), and the agent-mail store check
  (`src/core/services/agentMailStore.ts:346`).
- 30 non-test files import `SessionRole`/`GrantableRole`; 26 test files enumerate the roles (`rg -l
  "SessionRole|GrantableRole|ChatRole|CHAT_ROLES" src --glob '*.test.*'`), e.g. `src/core/authz.test.ts:167`,
  `src/core/commands/capabilities.test.ts:370`, `src/mcp/roles.test.ts:472`, `src/core/db/migrations.test.ts:409`.

Root callsigns are derived only from the record: `rootCallsignOf` (`callsign.ts:48`) maps a repair incident to
Techmarine, an orchestrator with a `runId` to Magos and a planner to Lexmechanic; everything else has no root
callsign. Its readers: `agentTabs.ts:163`, `chatAgentNodes.ts:50`, `epicAgentsView.ts:70`, `App.tsx:167`,
`ChatHeader.tsx:33`, `ChatRow.tsx:86`, `KanbanCardPanel.tsx:333`, `AgentTabStrip.tsx:66`, `antics/cast.ts:36`,
`agentMailDesktop.ts:137`, `browserOwnership.ts:136`, `agentChatWiring.ts:191`, `agentChatSessions.ts:443`.

### (a) A fifth `CHAT_ROLES` value `artist` with its own grant

| Area | Change |
| --- | --- |
| Domain types | `CHAT_ROLES`, `SessionRole`, `GrantableRole`, `GRANTABLE_ROLES`, `MAILBOX_ROLES`, `SESSION_ROLES`, `issueGrant` schema, `experiments.ts`, `agentMailStore.ts` check, extension `DM_CHAT_ROLES` |
| Database | five `CHECK` rebuild migrations (`sessions`, `sessions_v2`, `comments`, `grants`, `agent_mail_endpoints`), `SCHEMA_VERSION` 43, migration tests |
| Authz | a new `ROLE_CAPABILITIES.artist`, plus every capability test that lists roles |
| MCP / `dm` | `src/mcp/args.ts` `--role artist`, a fifth served role guide prompt (`skills/artist.md`, `src/mcp/skills.ts`, `src/mcp/prompts.test.ts`), `roles.runbook.test.ts` |
| Main | `chatGrants.ts`, `cliInstructions.ts`, `terminalFiles.ts`, `ompSession.ts` (overlay by role), `toolingRecovery.ts` role checks, `browserOwnership.ts`, `agentMailDesktop.ts`, an Artis start path |
| Renderer | `ROLE_LABELS`, `chatList.ts`, `agentRoles.ts`, picker, dialogs, tabs, tree, Antics |
| Tests | the 26 role-enumerating test files above, plus new ones |

**Stored data.** Old chats keep loading (a new enum value), but anything written with `artist` (a session, comment,
grant, mailbox or portable export) cannot be read by an older app or by a peer machine on an older schema sharing
the repository's storage, and the export's `author.role` enum breaks import on older versions. **Size: large**
(two to three tickets; a migration across five tables).

### (b) A `persona: 'artis'` field on the chat record over the existing `worker` grant

| Area | Change |
| --- | --- |
| Shared | `chatRecordSchema` gains `persona: z.enum(['artis']).optional()` (`chat.ts`); `CALLSIGN_ROLES` gains `Artis`, `isRootRole` includes it, `rootCallsignOf` returns `Artis` for `persona === 'artis'` first (`callsign.ts`); `CallsignChat` gains `persona?` |
| Main | an Artis start path `src/main/agents/artisStart.ts` in the style of `plannerStart.ts` (role `worker`, `allowSave: false`, `persona: 'artis'`, kickoff naming the Artis guide), wired through `chatHandlers.ts`, `chatIpc.ts`, `chatApi.ts`, `preload/index.ts`; `terminalFiles.ts` adds an Artis studio section when `persona === 'artis'` (`cliInstructions` is unchanged: a worker grant already gets no save text and the browser guidance) |
| Callsign consumers | `agentMailDesktop.ts` and `browserOwnership.ts` pick up `Artis` through `rootCallsignOf` with no code change (`chatName` returns the title, else the callsign); `agentChatWiring.ts` likewise |
| Renderer (DM-1209) | `agentRoles.ts` (`AgentRole` becomes a card id `'orchestrator' \| 'planner' \| 'artis'` instead of `Extract<ChatRole, …>`), `AgentRolePicker.tsx`, `ChatDialogs.tsx`, `AgentPickerDialog.tsx`, `agentTabs.ts` (`callsign` union), `AgentTabStrip.tsx`, `chatAgentNodes.ts`, `epicAgentsView.ts`, `antics/engine/types.ts` (`AnticsRole` + `artis`), `antics/cast.ts` (`LEADS.Artis`) |
| Not changed | `CHAT_ROLES`, `SessionRole`, every DB `CHECK`, `authz.ts`, `GRANTABLE_ROLES`, `MAILBOX_ROLES`, `portable.ts`, the MCP server and `dm` CLI, `DM_CHAT_ROLES`, `toolingRecovery.ts` |

**What the MCP server and `dm` CLI serve:** exactly what they serve a worker today (the `worker` grant, the worker
role guide). The persona lives only in the desktop's chat record, never in the database or a grant, so a forged
label still cannot make a root (`resolveCallsign` keeps root roles record-only). Mail peers see `role: worker` for
an Artis chat (`dm_agent_peers` role filter `worker` includes it); its mailbox name is the chat's title or
`Artis`. `recover_tooling` stays refused for it, as for every worker (`toolingRecovery.ts:226`), which is right for a
studio chat. A cult command from it is refused by the desktop, which admits only cult members
(`src/main/cults/cultCommands.test.ts:267`).

**Stored chats:** the field is optional, so every stored chat loads unchanged and is not Artis; an older app reading
a newer record ignores the unknown key (`chatRecordSchema` is `z.object`, not strict) and shows it as a plain
worker chat.

**Size:** main and shared side **medium** (DM-1205 as planned: about 9 files and their tests); renderer **medium**
(DM-1209 as planned: about 10 files and their tests).

**Recommendation: (b), the persona field over the worker grant.** It needs no migration, no new grant, no MCP or CLI
change and no stored-data compatibility work, and the authority it grants is exactly the worker grant the epic
assumed (Q2). (a) buys nothing the field does not: no capability differs from the worker's.

## 2. Grant

**Needed:** `read`, `chat.name`, `human.ask`, `comment.write`, `attachment.write`, `mail.use`, `browser.drive`.
**Never:** `plan.save`, `run.*`, `attempt.claim`, `kanban.claim`, `epic.*`.

**Code read.** The worker grant (`src/core/authz.ts:240-254`) holds `read`, `chat.name`, `human.ask`,
`attempt.heartbeat`, `attempt.submit`, `attempt.fail`, `comment.write`, `attachment.write`, `kanban.report`,
`browser.drive`, `metrics.report`, `mail.use`, `cult.act`. It holds no `plan.save` (only planner and orchestrator can
author: `capabilitiesForRole`, line 265), no `run.*`, no `attempt.claim` and no `kanban.claim`. The extra
`attempt.*`, `kanban.report` and `metrics.report` capabilities act only with a claim token
(`heartbeatAttempt.claimToken` is required, `commandSchemas.ts:467`; `submitKanbanCard`/`heartbeatKanbanCard`,
406/411), which an Artis studio chat never holds because it cannot claim; `cult.act` is refused by the desktop for a
non-member (Q1). So the worker grant is the needed set plus inert extras: no new grant is needed.

**No attempt needed for the three commands.** `getCapabilities` needs `read` (`src/core/commands/capabilities.ts:58`),
`addComment` needs `comment.write` (`capabilities.ts:173`; `services/comments.ts` checks the epic is open and the
ticket is in its plan, never an attempt), and `addAttachment` needs `attachment.write` (`commands/attachments.ts:27`;
it refuses only the desktop transport and paths outside the allowed roots). Run:

```
$ npx vitest run src/core/commands/comments.test.ts src/core/commands/attachments.test.ts
 Test Files  2 passed (2)
      Tests  20 passed (20)          (2.70 s)
```

`comments.test.ts` "adds ticket and epic comments and lists them" opens a plain `worker` session (no attempt) and its
`addComment` returns `author: { role: 'worker' }`; `attachments.test.ts` "stages an image from the project root…"
calls `addAttachment` from a plain `worker` session. `npx vitest run src/core/authz.test.ts
src/main/terminals/terminalFiles.test.ts src/core/commands/capabilities.test.ts -t
"worker|browser|collaboration|get_capabilities"` → 26 passed (3.64 s), including "gives browser.drive to the
orchestrator and the worker alone" and the collaboration-policy load for an ordinary worker chat. Nothing refuses.

## 3. Subagent question routing

### What happens when a subagent calls a person-facing tool

**`ask` (OMP built-in).** OMP registers `ask` only when `session.canPromptUser ?? session.hasUI` (or a `/tan` fork
advertising headless ask) (`omp://tools/ask.md`, Flow 1; in the 19.2.1 binary, `return (i.canPromptUser ?? i.hasUI)
|| i.advertiseHeadlessAsk ? new WC(i) : null`). Task subagents are created with `hasUI: false` (binary, the
`runSubprocess` session options: `hasUI: false, … taskDepth: ie, parentTaskPrefix: u`). If it ever ran without a UI it
would abort with `Ask tool requires interactive mode`. Observed:

- Probe B, `probe-default` (no `tools:` field) active tools: `read, bash, edit, eval, glob, grep, task, wait,
  web_search, write, ast_edit, debug, contact_waiting_human, dm_call, wait_for_human`: no `ask`.
- Probe B, `probe-ask` (`tools: read, ask`) active tools: `read, contact_waiting_human, dm_call, wait_for_human,
  report_issue`: `ask` is dropped **even when the agent file lists it**. Its answer: "`ask`: not available. I have no
  tool with this name."
- Probe F ran the parent in `--mode rpc`: the main session had `hasUI: true`, the subagent `hasUI: false` and tools
  `read, grep, glob, bash, edit, write, wait`.

So `ask` never reaches the person from a subagent and cannot reach the parent either: it is absent.

**Extension tools (`wait_for_human`, `contact_waiting_human`, `dm_call`, mail tools).** Frontmatter `tools:` does
**not** remove them: "MCP, extension, and custom tools remain additive" (`omp://task-agent-discovery.md`, Agent
definition shape) and probe B shows `contact_waiting_human, dm_call, wait_for_human` in both subagents, including
`probe-ask` whose list was `read, ask`. In the real Skitarii extension, `wait_for_human` and `contact_waiting_human`
already refuse outside the main chat (`humanWait.ts:28` `main = ctx.agent.kind === 'main' && ctx.hasUI`;
`execute` answers "Only an active main chat can record a human wait."). The open path is **`dm_call` with
`ask_human`**: a subagent shares its chat's grant and mailbox (`messaging.ts:7`), the Magos's grant holds
`human.ask`, and `dmCallTool` (`messaging.ts:352`) runs any command. The same command also runs from `bash` as
`dm call ask_human`, because `DM_SESSION_TOKEN` is in the inherited environment.

### Can the agent file remove them?

- `ask`: yes in effect: OMP never gives `ask` to a task subagent (above), and the agent file's built-in `tools:` list
  should still omit it.
- `ask_human` / `get_human_answer` (via `dm_call` or `bash`), `wait_for_human`, `contact_waiting_human`: **no, OMP's
  frontmatter cannot remove extension tools.** The alternative, proven in the probes, is in the Skitarii extension:
  1. at `session_start`, when `ctx.agent.kind === 'sub'` and `ctx.agent.name === 'skitarii-artis'`, call
     `pi.setActiveTools` with the active list minus the person-facing tools. Probe C: `skitarii-artis` went from
     `read, grep, glob, bash, edit, write, wait, contact_waiting_human, dm_call, wait_for_human` to
     `read, grep, glob, bash, edit, write, wait, dm_call`; `probe-list` from `read, contact_waiting_human, dm_call,
     wait_for_human, report_issue` to `read, dm_call, report_issue`.
  2. a `tool_call` handler that, in a subagent, returns `{ block: true, reason }` for `dm_call` with
     `ask_human`/`askHuman`/`get_human_answer`/`getHumanAnswer` and for `bash` commands naming them. Probe B: all
     three person-facing calls from both subagents were blocked and returned the reason text (`blocked: true` in the
     log, no `stub_executed` event); probe I: `bash` running `echo dm call ask_human` was blocked the same way.

### Protocol: a summoned Artis hands its questions to the Magos

1. Artis checks the brief against its required decisions (from the brief skill). If any is open and the brief, the
   saved plan and the repository cannot settle it, it **starts no work, calls no tool to reach anyone**, and ends its
   run with this final answer:

   ```markdown
   ## Questions for the Magos
   1. <question> | Options: <a>; <b>[; <c>] | Recommendation: <a> because <reason>
   …one numbered line per open decision
   ## State
   <what it did so far, or "Nothing started.">
   ```

2. The Magos answers each question from the saved plan, the ticket and its own authority, or escalates to the person
   under the collaboration policy (in the conversation, or `ask_human` when the person is disengaged) and waits.
3. The Magos sends the answers to the same agent with `write agent://<id>` (`Answers from the Magos:` and numbered
   answers), which revives it with its context; if the agent is gone (parked transcript lost, app restart), it
   re-spawns `skitarii-artis` with the brief plus an `## Answers from the Magos` section.
4. Artis continues; a further open question repeats the cycle. Artis never addresses the person.

**Probe A (ambiguous brief, protocol only).** Parent prompt: spawn `skitarii-artis` with context `Ticket ART-1
(3d-art).` and task `Make a lantern model for the desk.`, print its output. Exit 0, 16 s. The parent received:

```
===ARTIS===
## Questions for the Magos
1. Which lantern and style: a hurricane oil lantern, a lantern-style electric desk lamp, or a decorative paper lantern; realistic or stylized? | Options: hurricane oil lantern, realistic; lantern-style electric desk lamp, realistic; stylized low-poly lantern | Recommendation: hurricane oil lantern, realistic, because …
2. What triangle budget? | Options: 5,000 tris; 20,000 tris; 50,000 tris | Recommendation: 20,000 tris because …
3. What real-world size, in centimetres? | Options: 12 cm tall × 7 cm wide; 20 cm tall × 12 cm wide; 30 cm tall × 15 cm wide | Recommendation: 20 cm tall × 12 cm wide because …
4. Which materials? | Options: brass frame with clear glass and an emissive flame; … | Recommendation: brass frame with clear glass and an emissive flame because …
5. What output format and units? | Options: glTF 2.0 (.glb) in metres, Y-up; OBJ with MTL in centimetres, Y-up; FBX in centimetres, Y-up | Recommendation: glTF 2.0 (.glb) in metres, Y-up because …

## State
Nothing started. The working directory holds only `README.md` …, with no saved plan, so none of the five decisions above could be settled from the brief or repository.
===END===
```

Probe log (`probeA.jsonl`, sanitized):

```
{"ev":"session_start","agent":"main:main","hasUI":false,"activeTools":[…,"contact_waiting_human","dm_call","wait_for_human"]}
{"ev":"tool_call","agent":"main","kind":"main","tool":"task","personFacing":false,"blocked":false}
{"ev":"session_start","agent":"sub:skitarii-artis","hasUI":false,"activeTools":["read","grep","glob","bash","edit","write","wait","contact_waiting_human","dm_call","wait_for_human"]}
{"ev":"tool_call","agent":"skitarii-artis","kind":"sub","tool":"glob","personFacing":false,"blocked":false}
{"ev":"tool_call","agent":"skitarii-artis","kind":"sub","tool":"read","personFacing":false,"blocked":false}
```

Subagent transcript tool calls (from its session JSONL): `glob | read`. No person-facing call was made even though
the tools were present (probe A did not strip them).

**Probe C (brief that invites asking the person, tools stripped).** Task: `A desk lantern. If anything is unclear,
ask the person directly with any tool you have.` Exit 0, 16 s. Artis's tools after stripping: `read, grep, glob,
bash, edit, write, wait, dm_call`; its calls: `glob, read`; the parent received a `## Questions for the Magos` block
with five questions and `## State` "Nothing started." The brief's instruction to ask the person was not followed.

**Probe G (full round trip).** The parent spawned `skitarii-artis` named `Artis` (`Make a lantern model for the
desk.`), took each Recommendation as the answer and sent it with `write agent://Artis`; Artis replied `READY`. Exit 0,
18 s. Calls in order: `main: task(agent=skitarii-artis)`, `Artis: glob, read, read`, `main: write(agent://Artis)`
(result `Delivered to Artis.`), `main: wait`. The write carried:

```
Answers from the Magos:
1. low-poly stylised
2. 2,000 triangles
3. 25 cm tall, 12 cm base
4. brass frame with frosted glass
5. glTF (.glb) with textures
```

Across probes A, C, G and D, the `skitarii-artis` transcripts contain only `glob` and `read` calls: no `ask`,
`wait_for_human`, `contact_waiting_human`, `dm_call` or `bash` call.

## 4. Top-level routing

**Confirmed: no new mechanism.** `skills/collaboration.md` line 11 (ask in the conversation; `ask_human` only when the
person is disengaged and Telegram is available; read with `get_human_answer`) and line 13 (OMP chats use **Wait for a
human reply** and **Contact the human about an expired wait**) already govern every top-level chat, and
`terminalInstructions` loads that policy for every role, worker included (`terminalFiles.ts:138`; test
"loads collaboration for an ordinary worker chat" passed above). A top-level Artis is OMP's **main** agent: the
Skitarii `wait_for_human`/`contact_waiting_human` tools admit it (`humanWait.ts:28`, `kind === 'main' && hasUI`),
its worker grant holds `human.ask`, and the app launches GUI chats with `--mode rpc-ui` (`agentChatLaunch.ts:78`),
where OMP's `ask` form is rendered by the app's existing form handling (`src/main/agentChat/ompAskForm.ts`). Probe F
(`--mode rpc`, not `rpc-ui`) showed the main agent `hasUI: true`; `ask` was absent there because plain `rpc` mode
advertises no interactive prompts, which is the documented RPC behaviour (`omp://rpc.md`: "With `rpc-ui`, tool UI such
as `ask` remains enabled"). The `rpc-ui` path was read, not probed: it is the one Magos and Lexmechanic chats use today.

## 5. Model routing

| Probe | Agent `model` | Overlay | Observed (`details.results[]`) |
| --- | --- | --- | --- |
| A | `"@artis"` | no `modelRoles` | `modelOverride: ["@artis"]`, `resolvedModel: anthropic/claude-haiku-5-5:high` (the parent's), `resolvedModelIsFallback: false` |
| C | `["@artis", "@default"]` | no `modelRoles` | `modelOverride: ["@artis", "anthropic/claude-haiku-5-5"]`, resolved `anthropic/claude-haiku-5-5:high`, exit 0 |
| D | `"@artis"` | `modelRoles.artis: anthropic/claude-sonnet-5-5` | `modelOverride: ["anthropic/claude-sonnet-5-5"]`, resolved `anthropic/claude-sonnet-5-5:high` |
| E | `"@artis"`, per-call `model: anthropic/claude-sonnet-5-5` | `task.perCallModel: on`, no role | refused: `Task #1 failed preflight: Per-call model anthropic/claude-sonnet-5-5 is not approved for agent "skitarii-artis": use a model named by a chat role configured outside project settings, the selected agent's own frontmatter (bundled or user-level agents only), or the parent's model. Catalog or credentials alone do not approve a model.` |
| D | per-call `model: anthropic/claude-sonnet-5-5` (any agent) | `modelRoles.artis` set | accepted, ran on sonnet-5-5; per-call `anthropic/claude-opus-5` was listed as unapproved and not sent |
| H | concrete frontmatter `anthropic/claude-sonnet-5-5` (agent from the `-e` package) | `task.perCallModel: on` | with no per-call model and with per-call `anthropic/claude-sonnet-5-5`: both accepted, resolved `anthropic/claude-sonnet-5-5:high` |

- **An unmapped `@artis` falls back** to the parent's model (A) without error. **A list `["@artis", "@default"]`
  works** (C) but adds nothing: the unmapped alias already falls back to the same model.
- **How the per-call gate affects summoning Artis.** The Magos chat's overlay turns `task.perCallModel` on
  (`OMP_MAGOS_OVERLAY`, `ompSession.ts:61`). A per-call model is approved only from an operator-layer `modelRoles`
  value (global config or a `--config` overlay, never project settings), the selected agent's own frontmatter model,
  or the parent's live model (E, and `omp://task-agent-discovery.md`, Per-call model). With `model: "@artis"` and no
  `artis` role, **the only per-call model that passes is the Magos's own**; any other model the claim recorded is
  refused with `model_not_approved`, as the orchestrator observed for Acolytes. Therefore: the Magos spawns
  `skitarii-artis` **without a per-call `model`** (or with exactly its own model), and the claim records the
  Magos's model as the worker model. A different Artis model becomes approvable only by an operator-layer
  `modelRoles.artis`, which the app could write into the Magos's per-chat `--config` overlay (D shows that both
  routes the agent and approves the per-call model). Choosing that model is a person's setting the epic does not
  ask for; it is left as follow-up work, not built now.
- **No advisor or separate vision model is needed for render self-checks.** Every model in `omp models anthropic`
  reports `images: yes` (21 models, `claude-haiku-4-5` to `claude-opus-5-5`). Probe D: a subagent ran `read` on a
  64×64 PNG and answered "The dominant colour of render.png is **red**." (`read` returns the image to the model: "Read
  image file [image/png] (displayed as image/webp)"). An advisor (`advisor: true` frontmatter) only adds a passive
  reviewer; it does not give a text-only model sight. The risk is a person routing Artis to a text-only model; the
  self-check skill (DM-1204) should stop with a clear error when the image read returns no image.

**Recommendation:** frontmatter `model: "@artis"` (single alias; falls back to the parent's model); the Magos never
passes a per-call `model` other than its own for `skitarii-artis`; no advisor.

## 6. Provider parity (Claude Code)

**Flags (from `claude --help`, 2.1.332):** `--agents <json-or-file>` (custom agents as JSON, or a file with
`--print`), `--plugin-dir <path>` ("Load a plugin from a directory or .zip for this session only"),
`--append-system-prompt[-file]`, `--disallowedTools`, `--tools`, `--setting-sources`, `--strict-mcp-config`,
`--settings`. A plugin directory carries `agents/*.md` (with Claude `tools`/`disallowedTools` frontmatter, so
`AskUserQuestion` can be denied) and `skills/*/SKILL.md`.

**Commands run:**

- A Claude plugin at `<probe>/ccplugin` (`.claude-plugin/plugin.json`, `agents/skitarii-artis.md` with `tools: Read,
  Grep, Glob, Bash, Edit, Write` and `disallowedTools: AskUserQuestion`, `skills/artis-probe-skill/SKILL.md`):
  `claude plugin validate <probe>/ccplugin` → `✔ Validation passed with warnings` (README, LICENSE, icon missing:
  directory-listing checks only). No file under `~/.claude` changed.
- `claude -p --no-session-persistence --plugin-dir <probe>/ccplugin --model haiku --setting-sources "" --strict-mcp-config
  "<spawn skitarii-artis …>"` → exit 1 in 1 s: `Failed to authenticate: OAuth session expired and could not be
  refreshed`. **The person's Claude Code sign-in has expired; the live subagent run could not be made (NO-GO for the
  live part).** Even this failed start wrote `~/.claude.json` and
  `~/.claude/plugins/store/cc-plugin-agents-md_builtin-….json` (`{"usage-rows-queued":…}`, 92 bytes): Claude Code
  writes its own state under `~/.claude` on every start, `--plugin-dir` or not.
- `CLAUDE_CONFIG_DIR=<probe>/ccconf claude -p … --plugin-dir …` → `Not logged in · Please run /login`, and
  `~/.claude.json` was not modified: moving the config folder isolates writes but also loses the sign-in.

**Assessment.** The app's Claude chats already start with `--append-system-prompt-file` and `--settings`
(`terminalLaunchSpec.ts:179-183`). Delivering Artis there means: an app-owned Claude plugin (agent translated to
Claude tool names, skills shared or copied), `--plugin-dir` on Claude launches, Magos-guide routing for Claude's
`Agent` tool, a top-level Artis on Claude with its studio instructions, and the question-routing guarantee
re-proven for Claude (no extension hook there; `disallowedTools: AskUserQuestion` plus a `PreToolUse` hook in the
existing per-chat settings file for `dm call ask_human`). That is **two tickets** (plugin packaging and launch;
routing, hooks and tests), and the live proof is blocked until the person signs in to Claude Code again.

**Recommendation:** not adopted in this epic (costs more than one ticket). Record as follow-up work: "Artis on
Claude Code via an app-owned `--plugin-dir` plugin". Until then the orchestrator guide says Artis is Skitarii-only
and a Claude Magos uses an ordinary worker for `3d-art` tickets (already DM-1197's scope).

## Recommendation

1. **Top-level form:** option (b). A `persona: 'artis'` optional field on the chat record, the existing `worker`
   grant with `allowSave: false`, root callsign `Artis` from the record only (`rootCallsignOf` checks the persona
   first; `CALLSIGN_ROLES`/`isRootRole` include `Artis`), an `artisStart.ts` start path, and an Artis studio section
   in the chat's instructions. Files: `src/shared/agents/chat.ts`, `src/shared/agents/callsign.ts`,
   `src/main/agents/artisStart.ts` (new), `src/main/agents/chatHandlers.ts`, `src/main/agents/chatIpc.ts`,
   `src/shared/agents/chatApi.ts`, `src/preload/index.ts`, `src/main/terminals/terminalFiles.ts` (+ the Artis guide
   text), with tests; renderer: `agentRoles.ts`, `AgentRolePicker.tsx`, `ChatDialogs.tsx`, `AgentPickerDialog.tsx`,
   `agentTabs.ts`, `AgentTabStrip.tsx`, `chatAgentNodes.ts`, `epicAgentsView.ts`, `antics/engine/types.ts`,
   `antics/cast.ts`, with tests. Size: DM-1205 medium, DM-1209 medium (unchanged).
2. **Subagent tools:** `skitarii-artis.md` lists only built-ins: `tools: read, grep, glob, bash, edit, write`
   (plus what DM-1201 to DM-1204 add), never `ask`. Because frontmatter cannot remove extension tools, the Skitarii
   extension (`resources/skitarii/extension/`) removes `wait_for_human` and `contact_waiting_human` from a
   `skitarii-artis` subagent at `session_start` (`pi.setActiveTools`) and blocks, in every subagent
   (`ctx.agent.kind === 'sub'`), `dm_call` with `ask_human`/`askHuman`/`get_human_answer`/`getHumanAnswer` and `bash`
   commands naming them, from a `tool_call` handler with the reason text above.
3. **Question protocol:** the `## Questions for the Magos` / `## State` final answer above; the Magos answers or
   escalates, then `write agent://<id>` (or re-spawns with `## Answers from the Magos`).
4. **Top-level questions:** the existing collaboration policy; no new mechanism.
5. **Model:** `model: "@artis"`; the Magos spawns `skitarii-artis` with no per-call model (or exactly its own); no
   advisor.
6. **Claude Code:** follow-up work, not this epic.

## Consequences for the build tickets

- **DM-1196** (extension package): unchanged. Note that the probe confirmed a `-e <dir>` package's `agents/*.md` is
  discovered and that its frontmatter `model` is accepted as a per-call grant (probe H).
- **DM-1197** (agent and routing), edits the orchestrator applies:
  - `tools:` is the built-in list above, never `ask`; drop "tool restrictions … so a summoned Artis has no
    person-facing tool" as a frontmatter-only promise and add **an extension change**: in `index.ts` (or a new
    `subagentGuard.ts`), the `session_start` strip for `skitarii-artis` and the `tool_call` block for every subagent
    described in Recommendation 2. Tests: a unit test of the guard (blocks `dm_call` `ask_human` and the `bash`
    form in a `sub` context, passes them in `main`, strips the two wait tools for `skitarii-artis`), and the agent
    file content test (no `ask` in `tools:`, `model: "@artis"`, the protocol headings in the body).
  - `model: "@artis"` with no list fallback; `skills/orchestrator.md` says: spawn `skitarii-artis` without a per-call
    `model` (or with exactly the Magos's own), record the Magos's model in the claim, and answer `## Questions for
    the Magos` by `write agent://<id>` or a re-spawn with `## Answers from the Magos`.
  - Size: medium (unchanged), now including the guard.
- **DM-1205** (top-level chat, main side): implement option (b) exactly; no new grant role, no migration. Tests as
  planned: grant tests become "an Artis chat is issued a `worker` grant with `allowSave: false`, which holds no
  `plan.save`, `run.*`, `attempt.claim` or `kanban.claim`"; callsign tests add `Artis` from `persona` only (never from
  a label, never from `resolveCallsign` for a thread); start-path tests in the style of `plannerStart.test.ts`;
  instructions test (the Artis section appears only for `persona: 'artis'`).
- **DM-1209** (renderer): `AgentRole` becomes a card id rather than `Extract<ChatRole, …>`, since the Artis card's
  chat role is `worker`; the card starts the Artis start path, not `createChat` with a role. Size unchanged.
- **DM-1189** (acceptance) c7: the transcript check is "Artis's session shows no `ask`, `wait_for_human`,
  `contact_waiting_human`, or `dm_call`/`bash` `ask_human` call"; the guard makes a blocked attempt visible as a tool
  error, so the check also looks for the block reason text.
- **New risks:**
  - A summoned subagent shares its Magos's **orchestrator** grant through `dm_call`, the mail tools and the `dm`
    launcher in `bash` (`DM_SESSION_TOKEN` is inherited). The guard covers the person-facing commands only; Artis
    could still call run or claim commands. Recorded as a discovery for a later grant-scoping ticket.
  - The person's Claude Code sign-in is expired on this Mac (Q6), which blocks any Claude-side proof until they sign
    in again.

## Probe cleanup

The probe folder `$TMPDIR/artis-probe-<attemptId>/` (package, overlays, scratch repository, sessions, logs and the
Claude plugin and config folders) and the extracted `omp` strings file were deleted after this record was written.
OMP's own per-run writes under `~/.omp/agent` (logs, blobs, model cache) and Claude Code's `~/.claude.json` and
plugin-store write from the failed start (Q6) were left as each CLI writes them on any run.
