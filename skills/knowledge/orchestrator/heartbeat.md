---
id: orchestrator.heartbeat
type: procedure
title: "Heartbeat the attempt while the worker runs"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
priority: 80
---

Heartbeat every live claim every `heartbeatIntervalSeconds` yourself, with a long `leaseSeconds`, even when its worker also does; send the worker's latest status as `progress` `{note, step?}` (an object; note at most 280 characters, never a secret). Stop on `expired_claim` or `stale_claim`.
