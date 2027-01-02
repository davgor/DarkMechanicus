---
id: orchestrator.review-attempt
type: procedure
title: "Submit the attempt and review it against its own criteria"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
priority: 75
---

`submit_attempt` with worker outputs and evidence unless submitted.

Verify every criterion independently or use `darkmechanicus-reviewer`: read the diff against the sprint integration branch and targeted evidence. Re-run checks only if in doubt; no full sweep or per-ticket merge commit. Judge skip reasons; reject a skipped listed ticket test or undisclosed earlier failure.

For visible UI changes, even without a screenshot criterion, open `evidence.attachments` via `get_attachment` (`as: "file"`) and inspect them against criteria/mockups, source/build, scenario, states and viewport. Screenshots do not prove behavior, security or native integration; missing visual proof stays unmet. Never ask the person for captures. Credentials, native consent and human checkpoint/card approval remain human-only.

`accept_attempt` with verified per-criterion `criteria`, or `reject_attempt` with actionable `reasons`; never accept missing proof. Acceptance unlocks dependents.

For the sprint acceptance node, submit after the acceptance round (`acceptance.claimed` facts).
