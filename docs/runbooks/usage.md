# Usage: tokens, estimated dollars and plan allowances

**Settings** (bottom of the sidebar) → **Usage** shows what the chats in the desktop app used: tokens or estimated dollars by day, folder, epic and model, and how much of your Claude and Codex plan allowances is left.

The figures come from the app's **usage ledger**, one table on this computer. It is not what ticket grades read: grading reads each folder's own metric observations ([`space-grading.md`](../space-grading.md#who-records-checks-and-reviews)). How the ledger is built is in [`architecture.md`](../architecture.md#usage-ledger-srcmainusage).

## The screen

- **Period:** **Last 7 days**, **Last 30 days** or **This month**, in this computer's calendar days.
- **Show usage in:** **Tokens** or **Estimated $** (the default). The choice is saved, and switching does not read anything again.
- **Total**, **By day**, **Where it went** (folders, then epics) and **By model**. Usage of a chat with no project is under **No folder**; usage with no epic is under **Chats and cards**. A folder you no longer track keeps its history, named by its path.
- **Not available** means nobody reported the figure. It is not zero. **covers 9 of 12 records** means the amount beside it leaves the other records out.
- The screen updates by itself when something new is recorded.

## What is recorded

Only chats of this app are recorded. A CLI you run outside the app is not.

| Chat | Read from |
|------|-----------|
| Claude Code, GUI or terminal | Claude Code's session file and its subagents' files |
| Skitarii (OMP), GUI or terminal | OMP's session files in the chat's session folder, subagents included |
| Codex, GUI only | The token totals Codex sends the app while the chat runs (`thread/tokenUsage/updated`) |

Claude Code and Skitarii usage is collected:

- 2 seconds after a GUI turn ends;
- when a chat's process exits, GUI or terminal;
- every 5 minutes while a terminal is running;
- once after the app starts, for chats updated in the last 7 days.

Collecting the same session again adds nothing twice. The first collection of a chat records every finished request in its session files, dated when the request finished, including requests made before you installed a release with the ledger.

A request is recorded once it can no longer change. In a Claude Code thread written to in the last 15 minutes, the last message waits until it names a stop reason.

Codex usage is recorded as it arrives, as the difference between one total and the next. When the app resumes a thread, the total Codex replays before the first turn is taken as the starting point, not as usage.

Each row keeps the chat's folder, epic, run and card. A row also names the ticket when it came from a subagent that held an attempt's claim. Codex rows name no ticket.

Deleting a chat keeps the rows already recorded. Nothing in this release deletes or changes a row.

No tool session records usage in this release. The ledger has room for it (a `source` of `tool:<name>`), but nothing writes it yet.

## What is not recorded

- **Cursor** chats.
- **Autonomous** chats.
- **Antigravity** chats, GUI or terminal. `dm usage` still reads their transcripts for a run's metrics; this ledger does not. A chat moved from Skitarii to Antigravity keeps the usage of its Skitarii turns.
- **Codex terminal chats.** Only Codex GUI chats are recorded.
- **Custom CLIs** you connected yourself.
- **The Magos arbiter's one-shot checks** of permission prompts.

The line at the bottom of the screen ("… do not report usage.") names Cursor Agent, Autonomous, Antigravity and Codex terminal chats when that agent is connected. It does not name custom CLIs or the arbiter.

## What can be missing or low

- **Claude Code subagent output tokens are a lower bound.** Most subagent messages never get a final stop reason in Claude Code's file, so the count written there can be short of the real one.
- **After `/clear`, `/resume` or `/branch` in a Claude terminal,** Claude Code writes to a session the app does not know. That usage is not recorded.
- **A row recorded without a ticket is not given one later.** Rows are never updated.
- **Codex:** only the chat's own thread is read, so usage of other threads Codex starts is not counted. If a resumed thread did not replay its total before the first turn, its whole history would be counted on that day. No recording shows this happening.
- Usage of a chat you delete before it was collected is lost.
- Claude Code and Skitarii usage is not collected once the app starts to quit. The next start picks up Claude Code and Skitarii chats updated in the last 7 days.

## Tokens by category

The categories (input, cached input, cache write, output, reasoning) are shown as each agent reports them, and are not added together:

- Codex counts cached input **inside** input. Claude Code and Skitarii count it **apart**.
- Codex counts reasoning inside output. Claude Code and Skitarii do not report reasoning on its own.

Adding the columns would count some tokens twice. The **Tokens** total is instead each record's own total: the one the agent reported, or, for Claude Code, which reports none, the sum of its categories that do not overlap (no total when that cannot be told).

## Estimated dollars are not a bill

**Estimated $** is what the tokens would cost at pay-as-you-go list prices. A subscription is not charged per token, and the figure is not your invoice.

- When the agent reports a cost (Skitarii does), that cost is used as reported. A reported 0 shows as $0.00, even for a model the app's table does not know.
- Otherwise the app prices the tokens from its own table, **version 2027-01-02** (`src/shared/usage/prices.ts`), read from the [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) and [OpenAI](https://developers.openai.com/api/docs/pricing) pricing pages. A row keeps the estimate it was given; a newer table does not reprice it.
- A row with no reported cost whose model is not in the table stays unpriced. It is counted in records and tokens, shown as **Not available** or left out of a partial amount, and never priced at $0 by the app.

The table does not model, so an estimate may be off:

- the higher rates above a prompt-size threshold (Claude Haiku 5.5 above 100,000 prompt tokens, OpenAI above 272,000 input tokens);
- cache writes with a longer lifetime (Anthropic 1 hour, OpenAI 12 hours);
- regional processing and data residency;
- the Batch, Flex, Fast and Ultrafast tiers.

## Plan allowances

One card each for Claude and Codex, with a meter for every window the CLI reported (for example 5 hours and 7 days): the share left, whether it is ahead of an even pace, and, on hover or focus, when it resets.

| Source | When it is read |
|--------|-----------------|
| `omp usage` (needs Skitarii connected and signed in) | When the app starts, unless it ran in the last 5 minutes, and when you press **Refresh** |
| A running Claude Code GUI chat | When the CLI reports its limits |
| A running Codex GUI chat | When the CLI reports its limits |

Nothing reads allowances on a timer, so an app left open can show an old reading. A reading older than 15 minutes is dimmed and says how old it is ("as of 3h ago"). A window is dropped once its reset has passed. The last readings survive a restart.

If **Refresh** gets no report, the screen says "Could not read the allowances." and keeps the last readings. Accounts are shown as **Account 1**, **Account 2** (a live chat's reading beside several accounts is **Current session**); no name or email is kept.

## Where it is stored

Both are in `app.sqlite` in the app's `userData` folder ([where things are kept](agents.md#where-things-are-kept)), never in a repository, and they do not travel with a pull:

| What | Where |
|------|-------|
| Usage rows | Table `usage_events` |
| Last allowance readings | Table `app_meta`, key `usageAllowances` |
| The chosen unit | Table `app_meta`, key `appearanceSettings` |

| System | File |
|--------|------|
| macOS | `~/Library/Application Support/dark-mechanicus/app.sqlite` |
| Windows | `%APPDATA%\dark-mechanicus\app.sqlite` |

**Going back to an older release does not work with this database.** An app from before the ledger refuses a newer `app.sqlite` (`incompatible_schema`). Keep a copy of the file, made while the app is closed, if you may need to go back. The saved unit would be harmless on its own: an older app's reading of the appearance setting ignores `usageUnit`, logs a warning and keeps your backdrop.

## Verify it on macOS or Windows

Run a released build that has **Settings** → **Usage**, or build this repository and give it a folder of its own, so your real data is not touched:

```sh
# macOS
npm run build
export PROFILE="$(mktemp -d)"
DARKMECHANICUS_HOME="$PROFILE/home" npx electron . --user-data-dir="$PROFILE"
```

```powershell
# Windows (PowerShell)
npm run build
$env:PROFILE_DIR = Join-Path $env:TEMP "dm-usage-check"
$env:DARKMECHANICUS_HOME = "$env:PROFILE_DIR\home"
npx electron . --user-data-dir="$env:PROFILE_DIR"
```

1. Open **Settings** → **Usage**. With nothing recorded it says "No usage recorded for …".
2. [Connect](agents.md#connect-an-agent) Claude Code, Skitarii and Codex, and sign in. Track a folder that has a saved epic.
3. Run one turn in a Claude Code GUI chat that uses a subagent, one in a Skitarii terminal chat and one in a Codex GUI chat, each started from the folder (**+** on its **Agents** group). Then start a chat from the epic: open the epic, choose **Agent** and press the **Lexmechanic** card. If the epic already has an agent, press **+** (**Start or reopen an agent**) first to see the card. The Lexmechanic runs on Skitarii when it is signed in, and its first turn starts by itself.
4. Open **Settings** → **Usage**. The GUI turns appear within seconds; the terminal turn within 5 minutes, or when the terminal exits. Under **Where it went**, check the folder: the chats started from the folder are under **Chats and cards**, and only the chat started from the epic is under that epic. Check each model under **By model** and today under **By day** → **Daily values**.
5. Switch between **Tokens** and **Estimated $**. Categories nobody reported read **Not available**.
6. Check both allowance cards for a reset time, and press **Refresh**.
7. Quit the app and start it again (on macOS, closing the window does not quit it). The history and the chosen unit are still there, and a reading keeps its age.
8. Quit, then read a **copy** of the database (needs Node 22.13 or newer). The query prints counts only:

```sh
# macOS. A released build: PROFILE="$HOME/Library/Application Support/dark-mechanicus"
COPY="$(mktemp -d)" && cp "$PROFILE"/app.sqlite* "$COPY"/
node -e 'const { DatabaseSync } = require(`node:sqlite`); const db = new DatabaseSync(process.argv[1], { readOnly: true }); console.table(db.prepare(`SELECT host, source, model, cost_source, COUNT(*) AS records, SUM(total_tokens) AS tokens, ROUND(SUM(cost_usd), 4) AS usd FROM usage_events GROUP BY 1, 2, 3, 4`).all())' "$COPY/app.sqlite"
```

```powershell
# Windows. A released build: $env:PROFILE_DIR = "$env:APPDATA\dark-mechanicus"
$copy = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))
Copy-Item "$env:PROFILE_DIR\app.sqlite*" $copy
node -e 'const { DatabaseSync } = require(`node:sqlite`); const db = new DatabaseSync(process.argv[1], { readOnly: true }); console.table(db.prepare(`SELECT host, source, model, cost_source, COUNT(*) AS records, SUM(total_tokens) AS tokens, ROUND(SUM(cost_usd), 4) AS usd FROM usage_events GROUP BY 1, 2, 3, 4`).all())' "$copy\app.sqlite"
```

To check only the screen's layout, `npm run capture:usage` writes images of it to `out/usage-captures`. The data in them is invented, so they say nothing about your usage.
