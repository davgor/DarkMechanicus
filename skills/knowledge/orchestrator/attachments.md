---
id: orchestrator.attachments
type: convention
title: "Pass reference images and documents on to the worker"
scope.roles: [orchestrator]
scope.events: [ticket.claimed]
scope.topics: [record-keeping]
priority: 70
---

Reference images and documents (PDF or Markdown) a person attached to a ticket, card or comment show up as `attachments` on packets and records: pass them on to the worker, which opens them with `get_attachment`. You can attach an image or document to a comment with `add_comment` `attachments`.
