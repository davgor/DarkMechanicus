---
id: orchestrator.heartbeat
type: procedure
title: "Heartbeat the attempt while the worker runs"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
priority: 80
---

For a worker that cannot call the reporting tools itself, call `heartbeat_attempt` every `heartbeatIntervalSeconds` from the packet, with the worker's latest status as a `progress` note (at most 280 characters, never a secret or the claim token). Stop on `expired_claim` or `stale_claim`.
