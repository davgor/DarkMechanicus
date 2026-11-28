---
id: orchestrator.merge-accepted
type: procedure
title: "Merge each accepted ticket into the integration worktree"
scope.roles: [orchestrator]
scope.events: [attempt.accepted]
scope.topics: [integration-worktree]
priority: 90
---

Merge each accepted ticket into the integration worktree (`orchestrator.integration-worktree`), in dependency order, and resolve conflicts there. A sprint's acceptance node is the exception: it lands on the epic branch (`orchestrator.acceptance-landing`).

Once the sprint's last required work ticket is merged, and before you claim its acceptance node, `git fetch origin` and merge the branch the sprint delivers into (its `delivery` target, else the default branch) into the integration worktree, so the gate tests what will land. Resolve conflicts as integration work, with a security review when they touch authorization, grants or control code. If that branch moves before the node is submitted, merge it again and rerun the gate on the merged head.
