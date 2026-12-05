---
id: orchestrator.skitarii-agy-workers
type: procedure
title: "In Skitarii, start a claimed agy/ model with summon_agent, never the task tool"
scope.roles: [orchestrator]
scope.topics: [host-catalog]
priority: 85
---

A claimed model whose id starts with `agy/` is an Antigravity model. OMP's task tool cannot run it and your grants never include it: start that worker with `summon_agent`, never with the task tool. The catalog lists them only while Antigravity is connected and signed in; they carry no cost or latency tier, so matching ranks them without one. Map the claim to the arguments like this: `host: 'antigravity'`, `model` the claimed `modelId` without the `agy/` prefix, `effort` the claimed effort, `label` `<Role>:<KEY> <purpose>`, and the claim packet (with the worker guidance) in `prompt`. For example, a claim of `agy/gemini-4-neon` at effort `medium` for DM-12:

`summon_agent {"host": "antigravity", "model": "gemini-4-neon", "effort": "medium", "label": "Acolyte:DM-12 implement the parser", "prompt": "<the execution packet and the worker guidance>"}`

Then call `wait_agent` until the agent is no longer running, and heartbeat the attempt while you wait: the worker reports for itself, as a subagent does, but you hold the lease between its heartbeats.
