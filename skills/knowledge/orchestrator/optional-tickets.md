---
id: orchestrator.optional-tickets
type: procedure
title: "Close an optional ticket the sprint will not dispatch"
scope.roles: [orchestrator]
scope.events: [attempt.accepted, sprint.reported]
scope.topics: [required-leftover]
priority: 65
---

An optional ticket the sprint no longer needs: `close_optional_ticket` with `runId`, `ticketId` and an honest `reason`, so it leaves `get_ready_tickets` as `not_needed`. Only an undispatched optional work ticket that no other ticket requires qualifies. It is never acceptance and changes no gate or count.
