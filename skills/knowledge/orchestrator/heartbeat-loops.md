---
id: orchestrator.heartbeat-loops
type: convention
title: "Keep a heartbeat loop honest: log it, check its notes, stop it on errors"
scope.roles: [orchestrator]
scope.topics: [time-box]
priority: 80
---

A background heartbeat loop dies silently: a shell reset ends it, and a note over 280 characters is refused (`invalid_input`) on every beat while the lease expires. Check the note's length before the loop sends it, have the loop log every response with its time and stop on any error but `busy`, and also heartbeat directly between your own steps. At each 5-minute check and alarm, read the claim's `heartbeatAt` (`get_run` attempts, `get_kanban_card` for a card): older than 4 minutes means the loop died, so heartbeat at once and restart it. Hand workers the same rule.
