# 0011 — Artis persona harness: least-privilege persona, parent-routed task questions

- **Status:** proposed from Windows source inspection; native OMP probe incomplete
- **Date:** 2026-12-05
- **Evidence revision:** Windows work branch `work/artis-win-1191`, HEAD `92b39597` (includes DM-1198); native inventory below. The earlier Mac probe is not treated as Windows evidence.

## Scope and evidence

This is a bounded design recommendation, not a claim that an Artis implementation or Windows OMP routing has been proven. Native commands were executed on Windows x64: `cmd /c "ver & node --version & npm --version & omp --version & codex --version & uv --version & nvidia-smi --query-gpu=name,driver_version,memory.total,memory.free --format=csv,noheader"` returned Windows 10.0.26300.9974, Node v24.16.0, npm 11.13.0, OMP 19.4.4, Codex 0.166.0, uv 0.12.11 (x86_64), and NVIDIA GeForce RTX 5080 Laptop GPU / 617.42 / 16303 MiB total / 7421 MiB free. No credentials were read. `omp --help` confirms OMP supports `--extension`, `--no-extensions`, `--skills`, `--tools`, `--profile`, `--cwd`, `--plugin-dir`, and the bundled `agents` command, but does not by itself prove package discovery or effective tool availability. OS command output was not captured for `Get-CimInstance` or `.NET RuntimeInformation.OSArchitecture`; those exact OS/build and architecture probes remain outstanding. No Blender/MCP capability is inferred from the supplied Blender executable/version.

The source reviewed at this revision includes `src/shared/agents/chat.ts` (`CHAT_ROLES` is planner/orchestrator/worker/reviewer; saving roles are planner/orchestrator), `src/core/authz.ts` (the central capability vocabulary), `src/shared/agents/callsign.ts` (root identities derive from chat records; only Magos/Lexmechanic/Techmarine are root roles, while Acolyte/Inquisitor/Servitor are task labels), `src/main/agents/cliInstructions.ts` (folder grants are described as already present; Windows may use the explicit executable line rather than a `dm` launcher), `src/main/agents/plannerStart.ts` (planner startup is a role-specific path), and `skills/collaboration.md` (top-level human-question rules). The ticket's starting map identifies additional role consumers in renderer role cards, dialogs, epic picker/tabs/tree, Antics roles/LEADS, `toolingRecovery.ts`, `browserOwnership.ts`, `agentMailDesktop.ts`, mail peer role filters, and role-specific tests; this investigation did not exhaustively inspect every consumer/test and therefore does not claim a final file inventory.

## Q1 — Top-level persona identity and role design

A fifth `ChatRole` (`artist`) would be a distinct server-served session role and grant, not merely a display label. It necessarily expands the shared role schema and all exhaustive role consumers: `src/shared/agents/chat.ts` and its schema/serialization tests; `src/core/authz.ts` and grant tests; root callsign derivation in `src/shared/agents/callsign.ts`; renderer `AgentRole`/`AGENT_ROLES`, role picker, first-prompt dialog, epic picker/tabs/tree and Antics `AnticsRole`/`LEADS`; main role-specific start/CLI instruction paths (`plannerStart.ts`, `cliInstructions.ts`); and the cited recovery, browser ownership and agent-mail paths, mail peer role filters, plus tests for those integrations. The MCP command registry/authorization derives exposure from session grants; a fifth role would add another server-served grant identity and risks leaving a consumer's exhaustive role mapping incomplete. Existing chats persisted with one of the four roles remain parseable if schemas stay backward-compatible, but any exhaustive consumers or stored role unions that assume exactly four values need updating; a migration of existing worker chats is not justified by the requirement.

A `persona: 'artis'` tag on a chat record over `worker` could preserve the existing role/grant boundary, but would require adding and validating persisted persona state, defining its provenance and propagation through chat creation/restore and every UI/persona consumer, then branching in prompt, CLI/server behavior. If persona is used for authorization or root identity, it becomes a second security-sensitive identity path and existing stored chats need a defined absent-persona default. If it is display-only, it cannot safely mint a distinct server grant or callsign. The current root callsign logic does not treat worker chats as named roots.

**Recommendation:** use an explicit fifth `artist` role only if product code needs an independently grantable top-level Artis identity; define its minimal grant and root callsign in the same implementation ticket, update exhaustive consumers and tests together, and keep old persisted role records valid. Estimate **large** (cross-cutting; not a one-file role-card change). If the top-level Artis can instead be a worker identity with purely prompt-level persona, do not add persona metadata until all creation/restore consumers and authorization semantics are specified. The cited source inspection is not a complete consumer/test inventory, so this sizing is provisional.

## Q2 — Grant and refusals

The specified top-level artist should receive only `read`, `chat.name`, `human.ask`, `comment.write`, `attachment.write`, `mail.use`, and `browser.drive`, with `read` retained for repository/source access. It must not receive `plan.save`, run, claim, retry, checkpoint, or review powers. Existing `authz.ts` confirms those capabilities are distinct members of the capability vocabulary. The packet says worker grants already include `human.ask`, `comment.write`, `attachment.write`, `browser.drive`, and `mail.use`, but I did not invoke a no-attempt worker session and cannot claim runtime proof that `get_capabilities`, `add_comment`, or `add_attachment` succeeded. A live orchestrator `get_capabilities` result was observed in this worker chat; it is not evidence for worker-role enforcement. Native worker refusal/success behavior remains unverified.

## Q3 — OMP task question routing

OMP 19.4.4 is installed, but no isolated scratch package, discovered agent listing, resolved extension, effective tool manifest, task spawn, or parent/child transcript was captured in this attempt. Thus whether `ask` reaches the person, parent, or fails, and whether frontmatter can remove `ask`, `ask_human`, `wait_for_human`, and `contact_waiting_human`, are **unverified on Windows**. Do not treat the Mac 19.2.1 observation as proof.

Recommended safe task protocol pending that probe: `skitarii-artis` returns immediately with a fixed `## Questions for the Magos` block when requirements are ambiguous, with no person-facing request. The Magos answers from the saved plan; if genuinely necessary, the Magos follows its own human-question/consent policy, then resumes or respawns Artis with the answer in its task context. This is a behavioral instruction, not an authorization boundary. The effective child tool manifest and a parent-spawn transcript must prove the child cannot call person-facing tools (or demonstrate enforced refusal) before the protocol is considered validated. No transcript is attached because no such run occurred.

## Q4 — Top-level question routing

The checked-in `skills/collaboration.md` instructs agents to ask in conversation while the person is engaging, use `ask_human` only when a reply is necessary, the person is disengaged, and Telegram is available; a normal pause is not evidence of disengagement, and disengagement is not consent. This is the established top-level policy; no additional routing mechanism is recommended. This is source evidence, not an observed live top-level Artis conversation.

## Q5 — Model routing and render self-check

No configured model inventory, role-alias routing code path, or runtime request was inspected/probed in this attempt. Whether `model: "@artis"` falls back, whether `["@artis", "@default"]` works, or whether advisor/modality selects an image-capable model is **unverified**. Do not ship an alias or list-based fallback based on the Mac result or assumption. The build ticket should require explicit supported model selection and an image-capable model for image-based render self-checks only if the selected API actually receives render pixels; test the routed request with a non-secret provider/model identifier. Provider credentials and paid-service use are outside this ticket's authorization.

## Q6 — Claude Code parity

No Claude Code CLI/runtime probe was run. OMP help documents its own extension/skills and plugin mechanisms, not Claude Code parity. Whether `--agents` JSON, `--plugin-dir`, or `--append-system-prompt-file` can provide equivalent agents/skills without touching user-global Claude configuration is **unverified**. Do not adopt provider parity in this sprint on this evidence. Recommendation: keep parity as follow-up unless a bounded, no-global-config probe demonstrates it fits one ticket or less; no Claude installation/configuration was modified.

## Recommendation

Proceed with the role/grant architecture as a design candidate, not a validated implementation contract. Preserve strict separation between top-level Artis (person-facing under ordinary collaboration policy) and summoned Artis (Magos-facing task protocol). Before implementing task-agent frontmatter, complete the native OMP scratch-package discovery + manifest + parent/child test; security depends on effective tools, not prompt text. Explicitly specify an `artist` role grant rather than inheriting the worker grant wholesale. Keep provider and model routing uncommitted until native evidence establishes fallback and image input behavior.

## Consequences for the build tickets

- The top-level role/grant implementation needs an expanded cross-cutting file/test checklist covering all consumers named under Q1; size should be large unless code-level inventory shows otherwise.
- The summoned task-agent ticket must include a Windows OMP 19.4.4 scratch-package discovery/manifest and ambiguous-task parent/child transcript; no person-facing tool call in the transcript is a required safety condition. Frontmatter alone is not proof of enforcement.
- Add a native worker-grant verification case covering capability listing, comment and attachment writes, and explicit refusal for plan/run/claim operations.
- Keep model fallback, render-image input, and Claude Code parity as unverified decision points; defer provider expansion until bounded no-cost/no-global-config evidence is available.
- No product code was changed and no automated product tests were applicable or run.
