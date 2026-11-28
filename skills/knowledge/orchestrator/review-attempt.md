---
id: orchestrator.review-attempt
type: procedure
title: "Submit the attempt and review it against its own criteria"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
priority: 75
---

`submit_attempt` with worker outputs and evidence unless already submitted.

Verify every criterion independently or use `darkmechanicus-reviewer`: read the diff against the sprint integration branch and targeted evidence. Re-run targeted checks only if evidence is in doubt; no full sweep or per-ticket merge commit.

For visible UI changes, even without a screenshot criterion, open `evidence.attachments` via `get_attachment` (`as: "file"`) and inspect them against criteria/mockups, source/build, scenario, states and viewport. Screenshots do not prove behavior, security or native integration; missing visual proof stays unmet. Report capture gaps to the orchestrator, never routine capture requests to the person. Credentials, native consent and human checkpoint/card approval remain human-only.

`accept_attempt` with verified per-criterion `criteria`, or `reject_attempt` with actionable `reasons`; never accept missing proof. Acceptance unlocks dependents.

For the sprint acceptance node, submit after the acceptance round (`acceptance.claimed` facts).
