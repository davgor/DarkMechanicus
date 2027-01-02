# Notifications

Dark Mechanicus tells you when work needs you and when agents reach milestones, on two channels: **OS notifications** on the computer running the desktop app, and **Telegram** through your own bot and your private chat with it. The app does the sending on both, so it must be running.

Both are managed in one place: **Settings > Notifications & approvals**. The **Notifications** link in the sidebar footer opens it. The OS toggles are saved with **Save**; the Telegram controls below them are saved as you change them.

## What each channel receives

| Event | OS toggle | Telegram |
|-------|-----------|----------|
| A chat in the app waits on your approval | An approval needs you | Blocking events |
| A chat in the app waits on your answer | A question needs you | Blocking events |
| An agent calls `ask_human` | A question needs you | The question itself |
| An agent's wait for your reply passes ten minutes | A question needs you | Only the question the agent then sends, if any |
| A sprint checkpoint is ready | A checkpoint is ready | Blocking events |
| A run failed | A run failed | Blocking events |
| A ticket used all its retries | Retries exhausted | Blocking events |
| A Kanban card is ready for review | Card ready for review | Blocking events |
| An orchestrator or planner calls `notify_human` | Agent notices | Agent notices |
| A run went quiet for five minutes | A run went quiet (5 minutes) | Not sent |
| A website needs your approval | A site needs your approval | Not sent |
| Desktop control ended without you | Desktop control ended without you | Not sent |

`notify_human` is for a published release, a delivered sprint or completed epic, or a long task you asked about. Workers and reviewers cannot send one.

An agent that stops to wait for your reply in its conversation (Skitarii's `wait_for_human`) does not alert you at once. After ten unanswered minutes it contacts you: Telegram gets the question itself, when Telegram is available and the agent may use it, and the OS shows one alert that opens the chat. There is no separate Telegram notice for the wait. With Telegram off, that OS alert is best effort.

## OS notifications

- **Only when unfocused, by default.** No alert is shown while a Dark Mechanicus window is focused. Choose **Notify anyway** under **When Dark Mechanicus is focused** to change that. An alert held back this way is not shown later.
- **One alert per event.** A switched-off event shows nothing. **Play a sound** applies to every alert.
- **Clicking an alert** brings the app forward on its source:

  | Alert | Opens |
  |-------|-------|
  | Approval, chat question, wait, quiet run, site, desktop control | The chat (for an epic's chat, the epic's **Agent** tab) |
  | Checkpoint ready | The epic's checkpoint |
  | Run failed, retries exhausted | The epic |
  | Card ready for review | The card |
  | Agent notice, `ask_human` | The folder |

- The text is shortened, control characters are removed, and Dark Mechanicus claim and grant tokens are masked. Anything else is shown as written. The Telegram **Preview** setting does not change OS alerts.

### macOS permission

macOS asks whether DarkMechanicus may send notifications the first time the app shows one. Allow it. To change the answer later, open **System Settings > Notifications > DarkMechanicus**. Without permission, macOS hides the alerts and reports no error to the app.

### Windows

Windows shows and groups the alerts under the app id `com.davgor.darkmechanicus`, which matches the installed app's shortcut. A run with a non-default `DARKMECHANICUS_HOME` uses its own id, `com.davgor.darkmechanicus.isolated.<hash>`, so its alerts never activate your installed app. Check **Settings > System > Notifications** if nothing appears.

## Telegram

### Pair your bot

1. In Telegram, create a bot with BotFather and copy its token.
2. In the app, open **Notifications** in the sidebar footer and, under **Telegram**, choose **Pair from clipboard**. The app reads the token from the clipboard.
3. Send the `/start <code>` message shown there to your bot, in a private chat, within ten minutes. The status then reads **Recipient paired**.

The token is stored encrypted with your operating system's credential store; pairing is refused when no protected store is available. The **Telegram notifications** switch turns sending on and off. Turning it off cancels anything still waiting to be sent, so turning it on again does not send a backlog.

Telegram does not look at whether the app is focused, or at the OS toggles.

### Preview and categories

- **Preview**
  - **Masked preview** (default): the message names the folder and carries the title and body. A question carries its text. Control characters are removed, and only Dark Mechanicus claim tokens and grant tokens (`dmg_…`) are masked.
  - **Generic only**: a notice reads only `Dark Mechanicus: <category>`, for example `Dark Mechanicus: Checkpoint ready` or `Dark Mechanicus: Agent update`, with no folder, title or body. A question reads `An agent needs your answer. Open Dark Mechanicus or reply here.` and you can still reply to it.

Masking does not cover API keys, passwords, other services' tokens or private text: anything else in a title, body or question is sent to Telegram as written. A Dark Mechanicus token broken across lines is not masked either. Choose **Generic only** if you want no content sent.

- **Categories:** **Blocking events** and **Agent notices** can each be turned off. Questions are not affected.

## The shared queue

Workflow events, `notify_human` notices and questions are stored in one local database, `human-questions/questions.sqlite` under the Dark Mechanicus home. Each channel records its own result for a notice, so one channel failing or being off does not stop the other. Each picks up new notices within a few seconds. `notify_human` is accepted while either channel is available; `ask_human` needs Telegram.

## Limits and repeats

- A notice marked `sent` to the OS was handed to the OS. It does not mean you saw it.
- A `notify_human` `key` is used once per 24 hours for that repository, even if that notice was not delivered; a repeat answers `duplicate`, which does not mean the first one reached you. A key that contains a Dark Mechanicus claim or grant token is refused.
- Agent notices are capped at 6 per repository in a rolling hour. Further calls are refused, and the agent keeps the update in its conversation. Blocking events do not count toward the cap.
- A send that fails is not retried.
- A notice title holds at most 80 characters and its body at most 500. OS alerts are shortened further.
- A notice still unsent after one hour is dropped.

## Events while the app is closed

Nothing is replayed for the time the app was closed. On start, the app watches each tracked folder from its latest event, so check the app for anything that happened while it was shut. `notify_human` is refused while no channel is available, including when the app is closed.

## A notification never approves anything

Clicking an OS alert only opens its source. A Telegram notice is one-way: replies to it are ignored. A reply to a question is passed to the agent as your answer and nothing more. Checkpoint approvals, card approvals, retry grants and permission changes happen only in the desktop app.
