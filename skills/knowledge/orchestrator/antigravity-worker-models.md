---
id: orchestrator.antigravity-worker-models
type: procedure
title: "In Antigravity, register the catalog the app wrote and start every claimed worker with summon_agent"
scope.roles: [orchestrator]
scope.topics: [host-catalog]
priority: 85
---

In Antigravity, do not type the catalog: your kickoff names `host-catalog.json`, written by the app with Antigravity's models as `agy/<id>` and, when Skitarii is signed in, its models as `provider/id`. Pass it to `register_host` through `dm_call` as written, with `canSelectWorkerModel: true`.

Your native subagent tool cannot choose a model, so start each claimed worker with `summon_agent` on the claimed model's host: `host: 'antigravity'` for an `agy/` id (`model` is the id without `agy/`), `host: 'omp'` (Skitarii) for any other (`model` is the `provider/id`). Pass the claimed `effort`, `label` `<Role>:<KEY> <purpose>`, and the claim packet with the worker guidance in `prompt`:

`summon_agent {"host": "omp", "model": "anthropic/claude-haiku-5-5", "effort": "low", "label": "Acolyte:DM-12 implement the parser", "prompt": "<packet and guidance>"}`

Then call `wait_agent` in a loop, heartbeating the attempt between waits. Native subagents stay for unclaimed helpers; never pass a claim token to one unless it is the worker.

You start in Auto, and the app never arbitrates your prompts or an Antigravity worker's: what agy asks waits for the person, who can set another mode or Unattended. Do not count on being asked: with agy 1.6.7, Auto ran `git reset --hard` and `git clean -fdx` unasked, and Ask (agy's `default`) edited a workspace file unasked but asked for shell commands and MCP calls. Check an irreversible action against the ticket yourself first, and tell workers to.
