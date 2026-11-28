---
id: orchestrator.dispatch-worker
type: procedure
title: "Start the worker at the claimed model and effort with its packet"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
priority: 90
---

Start the worker at the model and effort you claimed, with its packet, not the whole plan, in a worktree of its own branched from the sprint integration branch, following the worker skill (`darkmechanicus-worker`). The packet holds the secret claim token: hand it over only if the worker can call `heartbeat_attempt`, `submit_attempt` and `fail_attempt` with credentials of its own. Otherwise give it the ticket content without the token, take its result and make the calls yourself.

A `get_context` call with this ticket's `ticketId` ranks facts for that ticket's files first.
