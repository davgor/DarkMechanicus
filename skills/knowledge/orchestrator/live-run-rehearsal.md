---
id: orchestrator.live-run-rehearsal
type: convention
title: "Rehearse a capped live run on the fake before spending it"
scope.roles: [orchestrator]
scope.topics: [time-box]
priority: 79
---

Before authorizing a capped live run (one run, a model-turn or cost limit, the person's own agent or account), require the worker's rehearsal of every step on the fake, from the same commit and arguments (in Dark Mechanicus `node scripts/e2e-agent-chat.mjs --live-rehearse`), and a passing `npm run lint`. A harness edit after the rehearsal needs a new rehearsal. A harness error in the live run still spends it: record the run as failed with its cause, never as a retry.
