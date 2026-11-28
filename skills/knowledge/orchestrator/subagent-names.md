---
id: orchestrator.subagent-names
type: procedure
title: "Name subagents by role and claimed ticket"
scope.roles: [orchestrator]
scope.events: [ticket.claimed, acceptance.claimed]
priority: 85
---

Set every subagent description to `<Role>:<ticket key> <short purpose>`, e.g. `Acolyte:DM-442 Add retry banner`: worker `Acolyte:<key>`; adversarial reviewer or red-team `Inquisitor:<key>`; planner `Lexmechanic` (plus `:<key>` on one ticket); other helper `Servitor:<key>`, or `Servitor-<n>` without a ticket.

Use the host's subagent description field: plain text, under 80 characters, no newlines or claim token. Never name a subagent `Magos`; the app grants that name only from its own records. Use the claimed ticket's key; the app checks it against the claim token in the spawn prompt, and the token wins over the label.
