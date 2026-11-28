---
id: orchestrator.deep-tickets
type: procedure
title: "Deep or high-risk tickets: edit plan and design review first"
scope.roles: [orchestrator]
scope.events: [ticket.claimed, checkpoint.approved]
priority: 72
---

For a `deep` or high-risk ticket, read the code and give the worker a code-level edit plan (files, functions, ordered changes, the failing test first) unless the body has one, and run a short `Inquisitor:<key>` review of the approach before coding. A serial same-file chain goes to one worker.
