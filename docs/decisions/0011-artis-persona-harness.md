# 0011 — Artis persona harness: least-privilege persona, parent-routed task questions

- **Status:** proposed; native harness and grant probes complete, production rollout not verified
- **Date:** 2026-12-06
- **Source revision:** `0022aee9ed3da41e7435abb0b05538dc3baec3af`

## Scope and evidence

`Get-CimInstance Win32_OperatingSystem` and `RuntimeInformation.OSArchitecture` reported Windows `10.0.26300`, build `26300`, `X64`. Node/npm/Codex/uv/Claude versions were `24.16.0`, `11.13.0`, `0.166.0`, `0.12.11` and `2.1.319`. PATH OMP was `19.4.5`; the package and routing probes also ran on the locally preserved Windows `19.4.4` executable (SHA-256 `1d45dcd283fb75bff3582f1d7b0bfc3a9ceaa8da67a8ca3c8999342e3a1dfd78`). The earlier Mac evidence is not Windows proof.

Probes used an attempt-owned `%TEMP%` path with a space. OMP used a disposable `PI_CODING_AGENT_DIR` and an explicitly configured, keyless localhost Chat Completions fixture (`artisloop/*`). Responses were scripted; native OMP performed actual extension loading, task spawning, tool filtering and result delivery. No credentials were copied or read, and no paid model, global settings, install, GPU work or human-contact tool was used. The sanitized evidence attachment records commands, elapsed times, fingerprints, manifests, task results and authorization replies.

## Q1 — Top-level persona identity and role design

Use a fifth `ChatRole`, `artist`, with a dedicated server grant and root callsign `Artis`. A `persona: 'artis'` overlay on `worker` is smaller only if it changes display and instructions: the server still reports `worker`, the mailbox still filters it as `worker`, and MCP/CLI retain worker authority. A security-sensitive overlay would instead require a second trusted discriminator through grant issue, binding, redemption and authorization. Either overlay adds schema/create/patch/restore and UI changes, with absent `persona` defaulting to the existing identity. Estimate **medium** for a display-only overlay that does not meet the contract; **large** for either security-complete alternative.

Source inventory (`git grep` for `CHAT_ROLES`, `ChatRole`, `rootCallsignOf`, role enums and SQL `CHECK`s):

- **Role and persistence:** `src/shared/agents/{chat,chatApi,callsign}.ts`, `SessionRole` in `src/shared/domain/views.ts`, `src/core/{authz,commandSchemas}.ts`, `src/core/services/{grants,comments}.ts`, `src/core/db/migrations.ts`, and `src/core/repo/portable.ts`. Audit independent role enums such as `src/core/plan/experiments.ts`; do not add Artis to run-worker or reviewer-only positions. Test with `chat.test.ts`, `callsign.test.ts`, `authz.test.ts`, `migrations.test.ts`, `portable.test.ts`, CLI capability/refusal and command-inventory coverage.
- **Desktop identity:** `src/main/agents/{chatStore,chatHandlers,chatGrants,cliInstructions,plannerStart}.ts` (planner launch is a pattern, not a second planner), `src/main/agentChat/{agentChatSessions,agentChatWiring}.ts`, `src/main/terminals/{terminalFiles,terminalSessions,ompSession}.ts`, and `src/main/desktop/mcpJson.ts` where launch/transport binds the role. Cover creation/restoration, first prompt, descriptor, `allowSave: false` and terminal binding with `chatStore`, `chatGrants`, `cliInstructions`, `plannerStart`, `agentChatSessions`, `terminalSessions.firstPrompt` and `mcpJson` tests.
- **Adjacent boundaries:** `src/main/agents/toolingRecovery.ts` deliberately limits eligible callers to planner/orchestrator; keep Artis out. `src/main/browser/browserOwnership.ts` derives labels from trusted records; retain its Magos-specific behavior. Inspect `src/main/agents/agentMailDesktop.ts`, `src/core/services/{agentMail,agentMailStore}.ts`, `src/shared/domain/agentMail.ts`, `src/core/commandSchemas.ts` and `resources/skitarii/extension/messaging.ts` for peer filters and trusted roles. Cover `toolingRecovery`, `browserOwnership`, `agentMailDesktop`, `agentMail`, `agentMailStore` and bundled extension tool inventory.
- **Renderer:** `src/renderer/src/agentRoles/{agentRoles,AgentRolePicker}`, `agents/{ChatDialogs,ChatHeader,chatList}`, `epic/{AgentPickerDialog,agentTabs,epicAgentsView}`, `agentTree/chatAgentNodes`, `sidebar/ChatRow`, and `antics/{cast,anticsArt,useAnticsCast,engine/types,engine/behaviors}`. Preserve existing launch controls. Cover `AgentRolePicker.test.tsx`, `ChatDialogs.firstPrompt.test.tsx`, tabs/tree/list tests, `useAnticsCast.test.ts`, `AnticsStage.test.tsx` and atlas/engine tests; independently inspect the shipped card, tab and lead.

Do not relabel any existing chat: old JSON chat roles remain valid with the expanded enum, which restore tests must prove. SQLite needs a forward migration for restrictive role checks including sessions, grants, comments and mail peer roles. Portable actor schemas need a compatible reader before emitting `artist`; do not assume old binaries accept new records. MCP and CLI command names stay stable; `get_capabilities` reports `artist` and the smaller set, and dispatch rejects actions outside that set. Test dispatch and tool advertisement separately. Keep visual rollout and child isolation independently verifiable.

## Q2 — Grant and refusals

Authorize only `read`, `chat.name`, `human.ask`, `comment.write`, `attachment.write`, `mail.use`, and `browser.drive`. DM `read` is query authority, not an OMP filesystem sandbox. Exclude plan/save, run, attempts, Kanban reporting, metrics writes, cult and review capabilities.

On Windows the source CLI dispatcher redeemed a normal worker grant in a disposable SQLite project seeded through the desktop workspace API (scratch epic, no attempt). `get_capabilities` returned `worker`, `humanQuestions.available: false`, the seven capabilities above and six extras: `attempt.heartbeat`, `attempt.submit`, `attempt.fail`, `kanban.report`, `metrics.report`, `cult.act`. `add_attachment` succeeded for the Markdown fixture (SHA-256 `22373e6342c9683291eb1d6308fd39fa66002113908ff50cef64856551776b6c`); `add_comment` succeeded as `worker` and linked it. `save_plan`, `start_run` and `claim_ticket` each exited `1`, `unauthorized` for `plan.save`, `run.start` and `attempt.claim`. This tests an ordinary worker grant, not the future `artist` grant. Source cross-checks: `src/core/authz.ts`, `src/core/commands/capabilities.ts`, `src/core/services/comments.ts`, `src/core/commandSchemas.ts`.

## Q3 — OMP task question routing

On OMP 19.4.4, `-e <scratch-package>` with `package.json` → `omp.extensions: ["./index.ts"]` resolved the scratch `index.ts`. Before delegation, RPC `get_available_commands` listed `skill:artis-fixture` and the parent request's `task` description listed the package's named agents. The child request contained the exact scratch skill-body marker. The agent frontmatter used `tools: [read]`, `model: artisloop/fixture-child`, `autoload-skills: [artis-fixture]`, `blocking: true`, and no `spawns`.

Frontmatter does **not** remove extension tools. With the unmodified Skitarii extension, the child request still advertised `wait_for_human`, `contact_waiting_human`, `dm_call`, five mailbox tools and `recover_tooling`, besides `read` and `report_issue`. `ask_human` is a command via `dm_call` or direct CLI, not a separate OMP tool. Built-in `ask` is interactive-only: explicitly naming it in 19.4.5 JSON/print refused startup (`Built-in tool unavailable in this session: ask`). The interactive behavior of actually calling child `ask` was not exercised. `resources/skitarii/extension/humanWait.ts` rejects `wait_for_human` and `contact_waiting_human` execution outside the main context even when their definitions are advertised; that does not protect generic DM dispatch.

A scratch `session_start` gate narrowed the **subagent only** with `pi.setActiveTools` to `read`. Both guarded child requests advertised just `read` plus OMP's `report_issue`; the parent kept its tools. The active-tool getter still returned the previous list inside the hook, so use provider-facing request definitions as evidence. This proves a model-facing filter, not a sandbox. In product, exclude `ask`, `wait_for_human`, `contact_waiting_human`, and `ask_human` through generic DM/CLI routes. Keep registration/dispatch role-aware; do not give a child with shell/CLI/eval a human-capable credential. Where DM calls are required, use a narrow grant/route without `human.ask` and keep main-only execution checks.

The child returns a `## Questions for the Magos` block with concrete unknowns. The Magos answers from the saved plan, escalates under its existing rules only if needed, then resumes or re-spawns Artis with the answer. The guarded 19.4.4 `rpc-ui` run exposed `ask` to the parent but not to either child. The parent received “Which finish should the mock lantern use?”, provided “Magos-only answer: brushed bronze” in the second task, and received “Mock lantern finish: brushed bronze.” The only tool-call events were the parent's two `task` calls; no question form was emitted. This validates routing and exposure with a scripted backend, not hosted-model adherence.

## Q4 — Top-level question routing

Use existing [collaboration policy](../../skills/collaboration.md): ask in the top-level conversation while the person is engaged. If blocked on a reply, the interactive main chat records the question and reason with `wait_for_human`; only a current expired wait may use `contact_waiting_human`. `ask_human` requires an essential reply, a disengaged person and available Telegram; `get_human_answer` reads the reply. A pause is not disengagement and a wake is not consent. No new top-level transport is needed. This is source policy, not a live Telegram or UI test.

## Q5 — Model routing and render self-check

Under explicit parent `--model artisloop/fixture-parent` on 19.4.4, `model: "@artis"` ran `artisloop/fixture-parent`; `["@artis", "@default"]` ran `artisloop/fixture-parent:off` despite a distinct YAML `default`. `["@artis", "artisloop/fixture-default"]` selected the distinct `artisloop/fixture-default`, proving ordered selection in this fixture. Do not assume an unmapped alias produces a distinct model, or confuse selection with failover after a provider error. Use an explicitly eligible model or mapped role and verify the outgoing request. See [OMP model roles](https://omp.sh/docs/roles) and [subagent authoring](https://omp.sh/docs/subagent-authoring).

A model evaluating render pixels must accept image input, either directly or through an explicit `vision` route. `advisor` is independent review, not a modality guarantee. Blender bounds, file checks and glTF validation need no vision. Hosted-model availability, render-pixel transport and judgment quality were not tested; verify them on an authorized route before treating render self-check as GO.

## Q6 — Claude Code parity

Windows Claude Code 2.1.319 supports per-launch `--agents`, `--plugin-dir`, and `--append-system-prompt-file`. With a disposable `CLAUDE_CONFIG_DIR`, local plugin validation exited `0` (separate catalog diagnostics for absent author/icon/README/LICENSE). A `--bare --strict-mcp-config` stream-JSON `initialize` control request with the three flags returned the `artis-json` agent and the `dm1191-artis-probe:lantern-finish` skill. The plugin-defined `artis` agent was not in that response. The append flag accepted the local path; no model turn verified prompt delivery. See the [CLI reference](https://code.claude.com/docs/en/cli) and [Claude subagent format](https://code.claude.com/docs/en/sub-agents).

This proves isolated configuration and discovery, not a drop-in OMP package or parity of parent-only enforcement. Estimate **two tickets**: provider-specific package/launcher and independent grant/routing verification. Defer Claude execution parity under the one-ticket limit.

## Recommendation

Proceed with the explicit least-privilege top-level `artist` role and a separate named OMP task agent for summoned Artis. Adopt parent-only text handoff with enforced child tool and credential scoping; the guarded native fixture is GO for that harness mechanism. Unguarded Skitarii inheritance, implicit distinct-model selection, hosted image self-check and Claude execution parity are NO-GO on this evidence.

## Consequences for the build tickets

- **Top-level role and grant (large):** add the migration, portable validation, dedicated grant and role card. Preserve existing chat, mail and recovery semantics. Test attempt-less comment/attachment and plan/run/attempt refusals on the new role; product UI verification remains separate.
- **Summoned Artis (medium):** package the agent and skills, enforce child-only filter and credentials/dispatch, and reproduce the guarded manifest and parent handoff on the shipped Windows build. A prompt prohibition is not sufficient.
- **Render self-check:** make image-input reachability an observed check in the model/execution ticket. Keep deterministic validation even when no approved vision route is available.
- **Provider parity:** defer Claude execution until a provider-specific package and parent-only authorization can be verified. Do not expand provider or consent scope from discovery alone.
- No product code or visible UI changed. The native scenarios are the named ticket tests; project-wide gates belong to sprint acceptance.
