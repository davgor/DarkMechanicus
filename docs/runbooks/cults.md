# Run a cult

A cult is a timed swarm of Skitarii (OMP) agents: one **Magos** that leads and the **acolytes** it summons. You found
the cult, start a run, talk to the Magos, watch the acolytes work, answer their petitions, and pause, resume, stop or
kill the run. The design, constants and security boundaries are in the [Cults design record](../design/cults.md).

Cults are verified on Windows only (packaged-app verification at the epic acceptance node, DM-621). See the record's
[verification status](../design/cults.md#verification-status-verified-on-windows-only).

Before you start, OMP must be installed and signed in: every member runs on a signed-in OMP chat model.

## Found a cult

1. In the sidebar's **Cults** section, press **Found a cult** (the `+` button).
2. Fill in the dialog:
   - **Name** and **Charter**: the charter is the Magos's first prompt, what the run serves.
   - **Archetype** (see [Archetypes and worker types](#archetypes-and-worker-types)); for Delivery, Audit / Red Team,
     Research / Creative and Custom, edit the roster slots.
   - **Workspace**: a tracked folder, or no folder (a private *sanctum* the app creates and owns). A Plan Forge works in a
     tracked folder, and you also choose its **Target plan** (an epic of that folder).
   - **Magos model** (cheapest first; **Refresh models** asks OMP again) and **Magos name** (or a generated one such as
     "Magos Vettius").
   - **Time limit**: a duration such as `30m`, `90hr`, `2d` or `1d 6h`, at least 1 minute, no upper bound. Units are
     `s`, `m`/`min`, `h`/`hr`, `d`, whole numbers only. Or tick **Unlimited** for a run with no time limit. Only running
     time counts: time spent paused does not.
   - **Acolyte cap**: 1 to 24 (6 to 24 for a Plan Forge), default 6. The most acolytes that may serve at once.
   - **Advanced timings**: **Acolyte grace** (default 3m) and **Magos window** (default 2m), each 30s to 60m. The dialog
     shows the backstop: an acolyte still running grace + window + 1 minute after shutdown starts is killed; the Magos
     stays open.
   - **Documents**: founding files every member may read, picked in a file dialog: PDF, DOCX, TXT, Markdown, PNG or
     JPEG, at most 10 MiB each and 20 per cult. The type is judged by the file's bytes, not only its name
     (`document_type`, `document_too_large`, `document_limit`, `document_unreadable` otherwise). A Job hunt cult needs at
     least one: your resume (`resume_required`).
   - **Portfolio folders**: up to 20 existing folders members may **read** without a petition; they never write there.
     A folder inside the app's own data is refused (`portfolio_refused`).
3. Save. The cult appears under **Cults**; open it to see its page.

The app keeps its own copy of each document, outside the cult's workspace, so no member can change it; a run reads the
list as it was when the run started. Documents and portfolio folders cannot change while a run is active (`run_active`):
end the run first. Members read documents through their model, so their contents reach your model provider.

## Start a run and talk to the Magos

Press **Start** in the command bar. You may override the run's time limit, cap and timings for this run only. The run
goes `starting` → `running`: the Magos is launched with the charter and its cult rules, and the countdown starts (or
"Unlimited · … elapsed").

The comms pane on the right opens on the **Magos** tab: the Magos's GUI chat (bubbles, tool cards and a composer), which
is interactive: type to it as to any chat. The Magos summons acolytes itself (`cult_summon_acolyte`), on the cheapest
model unless it gives a reason for a higher tier, and names each one (for example "Acolyte Ferrum-7"). Every member lives
only in its chat tab: no separate window opens for any member, and a member's chat offers no button to move it to another
surface. A cult member always runs where its supervisor started it; a switch is refused (`cult_member_surface`).

## Watch the acolytes

Each acolyte has a chip in the roster strip under the room. Select a chip to open the **inspector**: name, working or
idle, model, tier and its reason, worker type with its origin and report state, and latest activity. From there:

- **Watch chat** opens a watch-only tab in the comms pane: the acolyte's GUI chat with its bubbles and tool cards, but
  no composer, Stop or prompt answers. You cannot type to an acolyte; talk to the Magos instead. On the Magos's own chip
  the button reads **Open chat** and brings up its interactive tab.
- **Dismiss** (with a confirm) ends that acolyte.

## Pause, resume, stop, kill

All controls are in the command bar; each end is confirmed.

- **Pause**: every member's current turn is interrupted and told it is paused. The countdown freezes; mail between
  members no longer wakes idle ones. Nothing restarts.
- **Resume**: members are told to continue; the countdown runs again.
- **Stop** ("Stop gracefully"): the run spins down. The Magos is told to wind down and every acolyte to conclude.
  Acolytes have the acolyte grace to send final reports, then the Magos has its window to write the chronicle and conclude.
  The run ends as soon as the acolytes are gone and the Magos has concluded (or its window is over); any acolyte still
  running at the backstop (grace + window + 1 minute) is killed. The same happens when the time limit is reached or the
  Magos concludes the run. **The Magos is not ended**: see [After a run ends](#after-a-run-ends).
- **Kill now**: every member ends at once, the Magos included; the run ends `killed`.

Kill now and Stop also work while the run is still `starting`: the Magos start is abandoned (a Magos that starts late is
ended) and the run ends `killed` or `stopped`. A Magos that has not started within 3 minutes ends the run `failed` with
"The Magos did not start within 3 minutes."; press **Start** to try again.
- **Raise**: lift the cap by hand (never past 24).

Each acolyte is first told to shut down, ended gracefully after 2 s if it is still running, and killed after 5 s. When a
run ends, every pending petition is denied and every right a petition granted is taken back. Ended runs are in **Past
runs**, read-only, with their chronicle, their Shrine and their pipeline (and, for a Job hunt, their job board).

If the Magos's chat process exits on its own while the run is running or paused, the run ends `failed` and its acolytes are
killed.

## After a run ends

When a run ends gracefully (Stop, time out, or the Magos concluding), the Magos stays open so you can talk to it about the
work. With no active run the Cult page shows the latest ended run: the chamber stays dark, its viewscreen shows that run's
Shrine, and the comms pane opens on the Magos's chat (type to it as before), with the run's Pipeline and, for a Job hunt,
its Jobs board (Export to epic still works there). **Start** begins the next run.

The kept Magos is an ordinary conversation now: it holds no petition right any more (no Allow save, no folder access) and
its cult tools are refused, so it cannot summon acolytes, petition or record anything for the ended run. It ends when you
stop it in its chat, when you quit, when the next run of the cult starts (it is asked to exit first), or when you delete
the cult. A Magos whose process has already exited (for example after Kill now) starts again when you send it a message,
still with its cult tools closed.

**The next run inherits the earlier ones.** When a run starts, the app writes a handoff file for each of the cult's 5
latest ended runs (its chronicle, final reports and, for a Job hunt, the board with verdicts and resume copies) in its
own storage, and the Magos's and every acolyte's rules list them, with each run's Shrine, under **Previous runs**. The
members are told to read them first and build on that work instead of redoing it. Deleting the cult deletes them.

## Petitions

Only the Magos petitions; each petition appears as a banner over the top of the room with its kind, reason and
**Approve** / **Deny**.

- **More acolytes** (`acolytes`): the Magos hit its cap. Approve a count from 1 to what was asked; the cap rises by that,
  never past 24.
- **Allow save** (`allow_save`): the banner warns that approving lets the Magos save plans and change the board in this
  workspace for the rest of the run. Without it, the Magos cannot save a plan, even of an epic whose run it owns.
- **Folder access** (`folder_access`): names another tracked folder. Approving gives the Magos a separate grant there
  (without Allow save) through a private token file.

All three end with the run: Allow save is switched off, the folder grant revoked and its token file deleted. A crash is
cleaned up the same way at the next start.

## Read the chamber

The room on the left is decorative; every fact in it is also in the roster, inspector and pipeline as text.

- **The Magos at the helm**: it stands on the helm and acts out what it is doing; it is never tinted.
- **Acolytes**: each is a sprite in its roster colour with a name plate. They arrive in a beam on the teleport pad, wander,
  work, and leave through the door.
- **Bubbles**: over an acolyte, its last tool call phrased in a Mechanicus voice, the first line of a mail, or an idle quip.
- **Orders and reports**: a glowing packet flies from the Magos to an acolyte for an order and back for a report; an
  `order_all` sweeps a ring from the helm across the room to every acolyte. Peer mail flies between acolytes.
- **Warnings**: a pending petition and the last minute of a timed run (under 60 s) light up the room.
- **Stasis**: paused, everything freezes.
- **Shutdown and blackout**: while the run shuts down the lights dim once the acolytes have gone; at the end the room
  blacks out. With no active run the room is empty with its lights off.
- **Reduced motion**: with the system reduced-motion setting the room is static, effects are dropped, and orders show as
  outlines.

A Plan Forge page also shows **council coverage**: one item per required type, who holds it, whether it has reported,
and what the conclusion is waiting for.

## Read the pipeline

Open the **Pipeline** tab in the comms pane. It lists every message between the run's members and every run event
(summons, petitions, pause, shutdown, reports, worker types, Shrine), oldest first, each with sender → recipients, time
and kind. An `order_all` reads `<Magos> → all (N)` and expands to its recipients. Filter to one member's entries. A live
run follows the newest entry unless you scroll up. Messages show a 600-character preview; press **Show whole message** to
read one whole.
The pipeline keeps a copy of every body, so it outlives mail retention and departed members. It is read-only: reading it
never marks anything read for the agents.

## The Shrine

Any member can publish what the run makes as the run's **Shrine** with `cult_shrine` and one file in the run's own work
folder: `png`, `jpg`, `jpeg`, `svg` or `html`, at most 10 MiB, no symlink out of the folder. Editing the file updates
the Shrine live. It shows on the room's viewscreen, which takes most of the room: its window is at least half the room's
width in a room up to 1.9 times as wide as it is tall, and in a wider room at least 0.45 of the height down to the floor.
It never covers a prop, and petition banners sit top-left beside it or below it. **Enlarge** opens it large with the
file, publisher and update time.

The content is untrusted: images and SVG are shown as images (SVG scripts never run); HTML runs in a sandboxed frame
with no network and no access to the app.

### Example: Gerry the plant

Found a **Research / Creative** cult with no folder, a 2h time limit and this charter:

> Build a Shrine for Gerry, the office's potted fern. Make one self-contained `gerry.html` in the work folder: an
> animated portrait of Gerry, today's watering status, and a short heroic biography. No network requests, no external
> files. Publish it as the Shrine early and keep improving it. UI/UX owns the look, implementation engineering the
> page, quality checks it renders and stays self-contained. Conclude when all three have reported.

The Magos summons the three slot acolytes, one of them writes `gerry.html` and publishes it with `cult_shrine`, and the
viewscreen updates each time the file changes.

## Archetypes and worker types

A **worker type** is the professional perspective an acolyte reviews from. It changes only the acolyte's mission and
rules: it is not its authority (every acolyte holds the same `worker` grant) and not a ticket's `workType` (which routes
tickets to agents).

| Worker type | Reviews |
| --- | --- |
| UI/UX (`ui_ux`) | journeys, information architecture, interaction, accessibility and visual evidence |
| Implementation engineering (`implementation_engineering`) | source architecture, interfaces, dependencies, feasibility and implementation risks |
| Delivery/Scrum (`delivery_scrum`) | scope, ticket boundaries, graph, sequencing, resource risk and likelihood of success |
| Security (`security`) | authority, trust boundaries, privacy, abuse cases, unsafe defaults and mitigations |
| Quality (`quality`) | acceptance, deterministic tests, end-to-end proof, failure cases and release evidence |
| Architecture/team lead (`architecture_team_lead`) | boundaries, integration, tradeoffs, maintainability and conflicts between recommendations |
| Custom (`custom`) | the mission you wrote for that slot |

| Archetype | Roster | Defaults or enforced |
| --- | --- | --- |
| **General** | none: the Magos chooses who to summon | no slots allowed |
| **Plan Forge** | the six types above (not Custom), in order, all required | **enforced**: cannot be edited; cap at least 6 |
| **Delivery** | Architecture/team lead, Implementation engineering, Quality, Delivery/Scrum | defaults you may edit |
| **Audit / Red Team** | Security, Quality, Architecture/team lead, Implementation engineering, each analysis-only | defaults you may edit |
| **Research / Creative** | UI/UX, Implementation engineering, Quality | defaults you may edit |
| **Job hunt** | Job hunter, Disgruntled Recruiter, Outsourcing recruiter (required), Fact Checker (on demand) | **enforced**: cannot be edited; needs a resume |
| **Custom** | the slots you write | you supply them |

A roster's slot ids, labels and missions must be unique and the cap at least the number of required slots. Required
slots must report before the Magos may conclude (`reports_missing` otherwise).

## Plan Forge, end to end

A Plan Forge cult has six independent specialists review and improve one epic plan, then the Magos merges their
recommendations into one validated draft. Saving stays your decision.

1. **Choose the folder and target.** Found a **Plan Forge** cult in a tracked folder and pick the **Target plan**. The
   cap is at least 6.
2. **Start.** The run is bound to the target's current saved and draft revisions before the Magos starts.
3. **Six independent reports.** The Magos summons exactly one acolyte per slot. Each reads and validates the target and
   sends its report (evidence, risks, recommendations, acceptance impact, blockers) with `cult_conclude_service`. No report
   is passed to another specialist before it has reported. Watch them arrive in council coverage and the pipeline.
4. **Conflicts resolved.** The Magos names each conflict between recommendations and its decision, makes one edit of the
   target draft applying the reports, validates it, and records its **synthesis** (`cult_record_synthesis`): every
   recommendation accepted or rejected, with its worker type and a reason, naming every required type.
5. **Review the validated draft.** Open the epic's draft in the plan view. Acolytes never edited it: their `worker`
   grants cannot edit drafts or save. Only the Magos's edits are accepted by the council.
6. **Allow save, optional.** To save, the Magos petitions **Allow save**. Approve it and the Magos may press Save; deny
   it and the draft stays unsaved for you to save yourself.
7. **Conclusion.** The Magos concludes with `cult_conclude_run`; the run then shuts down as under Stop.

The conclusion is refused, and the run keeps running, when:

- `target_stale`: someone outside the run changed or saved the target since the binding. Re-read the target; if the
  change was wrong, revert it, otherwise stop the run and start a new one, which binds to the new revisions.
- `reports_missing`: a required type has no report from its own acolyte. The refusal lists the missing types; the Magos
  summons or orders that specialist and waits for its report.
- `synthesis_missing`: no synthesis for the Magos's latest draft edit, it misses a required type, or the latest draft
  revision was not the Magos's. The Magos records a fresh synthesis for its latest edit.
- `plan_invalid`: the draft does not validate; the refusal carries up to 20 errors to fix.

## A Magos-created specialist, end to end

When the roster lacks a perspective the charter materially needs, the Magos may create a worker type for this run.

Example: a Plan Forge for an epic that adds a translated UI. The fixed six do not cover translation, so the Magos:

1. **Creates** it: `cult_create_worker_type` with display name "Localization", a description, a mission ("Review
   string extraction, pluralization, locale formatting and translation workflow"), a rationale ("No fixed slot covers
   localization, and the charter adds three locales") and `requiredForConclusion: true`. The app gives it an id such as
   `dyn_1`; the pipeline records `worker_type_created`, and the roster and council coverage show it as Magos-created,
   required.
2. **Summons** an acolyte of it with `cult_summon_acolyte`, under the same cap (petition for more if the cap is full),
   on the cheapest model unless it gives a tier reason.
3. **Reports**: the Localization acolyte reports like the six; the conclusion now also waits for it, and the synthesis
   must name it.

Rules:

- **Run scope**: the type exists for this run only. A new run of the cult starts without it; the cult definition never
  gains it. `cult_list_worker_types` lists this run's types and who held each.
- **Required types are irreversible**: a required type can never be retired (`worker_type_required`). An optional type
  can be retired with `cult_retire_worker_type` and a reason only while no acolyte has ever held it
  (`worker_type_assigned`), and never gates conclusion.
- **It never replaces a Plan Forge slot**: the six stay as they are and each still needs its own report; a created type
  is added beside them.
- **Authority and cap unchanged**: a created type adds no permission, grant, folder, Save right, model or tier. Its
  acolytes hold `worker` grants under the same cap and petition rules.
- **Creation cap**: at most 24 created types per run, **counting retired ones** (`worker_type_limit`). Names that collide
  with a built-in type or one already in the run are refused (`worker_type_name_taken`).

## Job hunt, end to end

A Job hunt cult finds jobs that fit you, has them vetted, targets your resume to each one it keeps, and fact-checks
every targeted resume against what you supplied. **Agents never apply for a job, log in to any site, scrape behind a
login, or contact anyone** (employers, recruiters or references). Applying is yours, after Export to epic.

1. **Found it.** Choose **Job hunt**, with or without a folder. Add your resume under **Documents** (required) and any
   portfolio folders. The charter starts from a template: target salary, location and remote rules, roles, seniority,
   industries, exclusions, the number of ready jobs you want, links or files to consider, and portfolio notes. Fill it in.
2. **The four roles** (fixed; you cannot edit them):
   - **Job hunter** finds postings and records each one (`cult_record_job`) with company, title, link, location,
     remote kind, salary, source, why it matches and evidence. A link is recorded once per run (`job_duplicate`).
   - **Disgruntled Recruiter** keeps or rejects every job (`cult_record_verdict`). **A reject is final**: no later
     verdict changes it (`job_rejected`), and a job is kept only once (`verdict_exists`).
   - **Outsourcing recruiter** writes a targeted resume for each kept job, one `.md` file in the run's folder of at
     most 256 KiB (`cult_record_resume`; `job_not_kept`, `resume_refused`). The app keeps an unchangeable copy of each
     revision.
   - **Fact Checker** (on demand, not required to report) verifies or refutes the latest resume revision against your
     documents and portfolio (`cult_record_fact_check`); a check of an older revision is `resume_stale`.
3. **What Ready means.** A job is **ready** when the recruiter kept it, it has a targeted resume, and the Fact Checker
   verified that resume's latest revision. A new revision sends it back to waiting for a fact check. Other states:
   `candidate`, `resume_pending`, `fact_check_pending`, `refuted`, `rejected`, `withdrawn` (the Magos withdrew it with
   `cult_withdraw_job`).
4. **The Jobs tab.** In the comms pane, after Pipeline, the Jobs tab groups the run's jobs by state with each group's
   count in the tab label.
5. **Conclusion.** The Magos may conclude only when the three required roles have reported and every job is ready,
   rejected or withdrawn. Otherwise it is refused with `reports_missing` or `jobs_unsettled` (listing up to 20 unsettled
   jobs and their states), and the run keeps running. Stop and the time limit end the run regardless.

## Export to epic

From the Jobs tab, **Export to epic** turns ready jobs into an epic you work through yourself.

1. Tick the ready jobs, choose a **tracked folder** and optionally a title (default `Job applications - <cult> - <date>`).
2. In a **repo**-mode folder the dialog warns: "Resumes are written into this folder's Git repository and pushed with
   it. Use a private or database-mode folder for personal data." The warning does not block.
3. The app creates and saves a new epic. Sprint 1 holds one ticket per job, titled `Apply: <title> at <company>`, with
   the posting link as a reference; its body gives the job's details, why it was kept, the verified fact check and what
   the resume changed; the targeted resume is attached as both PDF (`application/pdf`) and Markdown. Its acceptance
   criteria are that the application was submitted through the posting link and the confirmation recorded as a ticket
   comment; the sprint's acceptance node covers every job.
4. **Re-export.** A job already in a saved export is refused (`already_exported`, naming that epic). If an export
   failed after its epic was created, the error names the epic, and exporting again rebuilds that epic instead of
   creating a second one.

## What happens on quit

Quitting the app while a run is live ends it: every member is ended at once and the run ends `interrupted`. A Magos kept
open after an earlier run ended is closed with every other chat. If the app
crashed instead, the next start marks such runs `interrupted`, ends any member process still running, and revokes every
right a petition granted. A run cannot be resumed after quit; start a new run.

## Troubleshooting

- **OMP signed out or not installed**: the Magos model list is empty with "OMP is not connected, so no model can be
  offered." Sign in to OMP, then press **Refresh models**. There is never a fallback model.
- **No models**: OMP is signed in but lists no chat model for your providers, or did not answer in time. Run `omp
  models` from a shell, then **Refresh models**.
- **Cap reached**: the Magos's summon is refused with `cap_reached`. It petitions for more acolytes; approve the banner,
  or press **Raise**. The cap never exceeds 24.
- **The Magos is quiet while paused**: a paused run does not wake members; press **Resume**.
- **A Shrine does not appear**: the file must be one `png`, `jpg`, `jpeg`, `svg` or `html` file of at most 10 MiB inside
  the run's work folder (`shrine_refused` otherwise).
- **A document is refused**: it must be a PDF, DOCX, TXT, Markdown, PNG or JPEG file of at most 10 MiB, and a cult
  keeps at most 20. **Documents cannot be changed**: end the active run first (`run_active`).
