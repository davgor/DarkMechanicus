# Telegram notifications

Dark Mechanicus can message you on Telegram when work needs you and when agents reach milestones. It uses your own bot and your private chat with it. The desktop app does the sending, so it must be running.

## Pair your bot

1. In Telegram, create a bot with BotFather and copy its token.
2. In the app's sidebar footer, open **Notifications** and choose **Pair from clipboard**. The app reads the token from the clipboard.
3. Send the `/start <code>` message the dialog shows to your bot, in a private chat, within ten minutes. The dialog then reads **Recipient paired**.

The token is stored encrypted with your operating system's credential store; pairing is refused when no protected store is available. The **Telegram notifications** switch turns sending on and off. Turning it off cancels anything still waiting to be sent, so turning it on again does not send a backlog.

## What is sent

| Kind | Sent when |
|------|-----------|
| Blocking events | A sprint checkpoint is ready, a run failed, a ticket used all its retries, or a Kanban card is ready for review. The app queues these by itself. |
| Agent notices | An orchestrator or planner calls `notify_human` for a published release, a delivered sprint or completed epic, or a long task you asked about. Workers and reviewers cannot. |
| Questions | An agent calls `ask_human` because it needs your answer to continue while you are away from its conversation. |

Once paired, the dialog has two settings:

- **Preview**
  - **Masked preview** (default): the message names the folder and carries the title and body. A question carries its text. Text shaped like a secret is masked and control characters are removed. Masking is a safeguard, not a guarantee.
  - **Generic only**: a notice reads only `Dark Mechanicus: <category>`, for example `Dark Mechanicus: Checkpoint ready` or `Dark Mechanicus: Agent update`, with no folder, title or body. A question reads `An agent needs your answer. Open Dark Mechanicus or reply here.` and you can still reply to it.
- **Categories:** **Blocking events** and **Agent notices** can each be turned off. Questions are not affected.

## Limits and repeats

- Agent notices are capped at 6 per repository in a rolling hour. Further calls are refused, and the agent keeps the update in its conversation. Blocking events do not count toward the cap.
- A `notify_human` call with a `key` is sent once per 24 hours for that repository; a repeat answers `duplicate`. Each blocking event queues one notice.
- A notice title holds at most 80 characters and its body at most 500.
- A notice still unsent after one hour is dropped.

## Events while the app is closed

Nothing is sent for events that happen while the app is closed. On start, the app watches each tracked folder from its latest event, so it does not replay history. Check the app for anything that happened while it was shut. `notify_human` is refused while Telegram is unavailable, including when the app is closed.

## Telegram never approves anything

A notice is one-way: replies to it are ignored. A reply to a question is passed to the agent as your answer and nothing more. Checkpoint approvals, card approvals, retry grants and permission changes happen only in the desktop app.
