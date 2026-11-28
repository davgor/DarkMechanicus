---
id: orchestrator.worker-pacing
type: convention
title: "Hold workers to the pacing, lease and shared-host rules"
scope.roles: [orchestrator]
scope.events: [ticket.claimed, kanban.claimed]
priority: 78
---

The worker skill carries these; restate them only where it is unread. Heartbeat at least every 4 minutes; retry only on `error.code` `busy`. Ignore a Delivery Standards notice for the pinned revision. First edit within about 10 minutes, then read where tests point. Targeted tests, `test:contracts`, `coverage:changed`; full gates and Fireguard in PR CI or `verify:ci`, not the shared host. No `pkill`, `killall` or pattern kills; long commands within the tool deadline or backgrounded.
