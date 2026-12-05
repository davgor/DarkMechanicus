---
id: orchestrator.skitarii-worker-models
type: procedure
title: "In Skitarii, register the catalog the app wrote and start each worker on its claimed model"
scope.roles: [orchestrator]
scope.topics: [host-catalog]
priority: 85
---

When you run in Skitarii (OMP), do not type the catalog. Your kickoff names `host-catalog.json` in your chat's own private folder, which the app wrote from OMP's model catalog: the latest model of each line plus the model you run on. Pass its JSON to `register_host` as written, with `canSelectWorkerModel: true`; drop a tool only if your session really lacks it.

Start each worker with OMP's task tool: set the task item's `model` to the claimed `modelId` (`provider/id`), with the claimed effort as its thinking level after a colon, for example a `tasks` item `{"task": "...", "solutionSpace": "...", "model": "anthropic/claude-haiku-5-5:low"}`. For orchestrator chats only, the app turns this on (`task.perCallModel: on`) and grants your task tool exactly the models of `host-catalog.json` (the chat role `darkmechanicus-workers` in your OMP config overlay), on every start and resume. If the task tool still refuses `model` (`is not approved`), register again with `canSelectWorkerModel: false` and a new `catalogRevision`, and claim the model you run on.

When you change models, or the catalog no longer matches what OMP offers, register again with a new `catalogRevision`.

A claimed model whose id starts with `agy/` is an Antigravity model. OMP's task tool cannot run it and your grants never include it: start that worker with `summon_agent`, never with the task tool. The catalog lists them only while Antigravity is connected and signed in; they carry no cost or latency tier, so matching ranks them without one. Map the claim to the arguments like this: `host: 'antigravity'`, `model` the claimed `modelId` without the `agy/` prefix, `effort` the claimed effort, `label` `<Role>:<KEY> <purpose>`, and the claim packet (with the worker guidance) in `prompt`. For example, a claim of `agy/gemini-4-neon` at effort `medium` for DM-12:

`summon_agent {"host": "antigravity", "model": "gemini-4-neon", "effort": "medium", "label": "Acolyte:DM-12 implement the parser", "prompt": "<the execution packet and the worker guidance>"}`

Then call `wait_agent` until the agent is no longer running, and heartbeat the attempt while you wait: the worker reports for itself, as a subagent does, but you hold the lease between its heartbeats.
