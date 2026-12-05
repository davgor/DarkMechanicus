---
id: orchestrator.acceptance-gate-host
type: convention
title: "Gate what will land, on a quiet host"
scope.roles: [orchestrator]
scope.topics: [final-validation-ci]
priority: 88
---

Right before the acceptance gate starts, `git fetch origin` and merge the branch the sprint delivers into (its delivery target, else the default branch) into the integration branch, so the gate tests what will land. If that branch moves before the node is submitted, merge it again and rerun the gate on the merged head. While a perf or timing check runs (in Dark Mechanicus `antics-cpu`), run nothing else on that host, your own reviews and test suites included; a result measured under your own overlapping load is recorded failed with that cause.
