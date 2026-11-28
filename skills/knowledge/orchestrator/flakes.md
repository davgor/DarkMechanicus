---
id: orchestrator.flakes
type: convention
title: "Flakes and timeouts are failures"
scope.roles: [orchestrator]
scope.events: [row_check.failed, attempt.rejected, attempt.failed]
scope.topics: [final-validation-ci]
priority: 85
---

Flakes and timeouts are failures. A check that fails and then passes on a rerun has failed. Never rerun CI or a test to get green, and never accept, submit or merge on a rerun. Never raise a timeout, add retries or skip a test to make it pass: find out why it is slow or nondeterministic, fix that, and show the evidence. A worker or acceptance round that reports a check passing only on a rerun has failed that check.
