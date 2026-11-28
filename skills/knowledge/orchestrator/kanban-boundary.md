---
id: orchestrator.kanban-boundary
type: convention
title: "Isolated tickets go on the Kanban board, not a new epic"
scope.roles: [orchestrator]
scope.events: [sprint.reported]
scope.topics: [retro-redraft]
priority: 60
---

An isolated ticket (one coherent change, no dependencies, finishable by one worker in one attempt) belongs on the folder's Kanban board via `create_kanban_card`, not a new epic. Multiple tickets, ordering or sprints require an epic. Agents create/edit cards; authorized orchestrators may explicitly launch named cards. Only a person approves, kicks back or deletes cards. Sprint discoveries stay in that epic's plan or retro.
