# Antics: the dooders behind the chat

Antics is the scene drawn behind the glass of a folder GUI chat and of the epic **Agent** tab: a side-view Mechanicus
workshop in the chibi style of the tech-priest mascot, where each of the chat's agents is a small character (a
*dooder*) acting out what that agent is doing. The lead herds a gremlin horde of sub-agents back to their cogitators,
dooders wave at the lead while their agent waits on the person, stumble when it fails and walk out when it is done, and
now and then one of them says a short line in a speech bubble. It is decoration: it never takes a click the UI wanted,
never reaches a screen reader and never changes what the chat does.

This page records what shipped in Sprint 6 of the agent-chat epic (DM-1080 to DM-1089, DM-1113, DM-1174), as the code
stands. The art, its pipeline and its provenance are indexed in [`docs/antics/`](../antics/README.md); the decision on
how the art is made and kept is [0010](../decisions/0010-antics-art.md).

## Where it shows, and the setting

| Surface | Stage | Cast from |
| --- | --- | --- |
| Folder GUI chat (`AgentChat.tsx`, `ChatStage` → `LiveChatStage`) | its own, behind the header, transcript, composer and Agents rail | the chat's record, its items, its pending prompt, the folder's needs-you list and the open repairs it escalated (`folderCastInput`) |
| Epic **Agent** tab (`EpicAgentPanel.tsx`, `EpicSurface` → `EpicStage`) | one stage behind the tab strip, the selected chat and the rail; the chat inside passes `backdrop={false}` and draws none of its own | the selected tab's chat (`useSelectedCast`): its lead, its sub-agents in the epic's agent tree, and the open repairs it escalated |
| Epic Agent tab with no chat | an empty stage (`cast={[]}`, seed 1): the scene with no dooders | — |

On the epic Agent tab a selected terminal chat or thread shows no composer, so the stage fills the surface with no
floor band (`measureStage` finds no floor edge).

On Antics, questions and forms float over the chat column. Answering them or closing them does not move the floor
or resize the scene. Approvals and browser site prompts still dock above the composer; Gradient keeps questions docked too.

**Settings → Appearance** (`AppearanceSettings.tsx`) chooses the backdrop: **Antics** (the default) or **Gradient** (the
still brass and crimson `--agent-backdrop` glow). Main owns the value (`src/shared/desktop/appearanceSettings.ts`,
stored in the app database under `appearanceSettings` by `src/main/desktop/appSettings.ts`, read and written through
`settings:getAppearance` and `settings:setAppearance`, which validate strictly). The renderer shares it through
`AppearanceProvider` (`settings/appearance.tsx`), so a choice switches every open chat at once. Each surface carries
`data-backdrop`: `antics`, `gradient`, or `pending` while main's value is being read. Only `antics` mounts a stage:
Gradient and pending mount no loop, load no art and open no floor band, so a person who chose Gradient never loads the
scene. Without a provider (previews, component tests) or when main's value cannot be read, the backdrop is Antics.

## The stage (`src/renderer/src/antics/AnticsStage.tsx`)

The stage is the surface's first child (`.antics-stage`, `anticsStage.css`): `position: absolute; inset: 0;
z-index: 0`, `pointer-events: none`, `aria-hidden`, never focusable. The surface makes no stacking context of its own,
and every later child is positioned with `z-index: auto`, so the panes paint over the stage while dialogs and any
z-index inside a pane keep their place in the page. Its `data-antics-*` attributes (`paused`, `seed`, `roles`, `lead`,
`states`, `band`, `floor`, `last-poke`, `poke-seq`, `actors`, `step`) are the read-only observation surface the e2e
harness and the captures read.

**The scene column.** On the epic Agent tab the scene is laid out over the centre column (`.eap-centre`), so no station
stands under the rail; anywhere else it spans the whole surface. The backdrop is sized to cover the whole reference
stage, rail included, with the empty three-line composer at its normal bottom edge. Pasting or removing screenshots,
dragging the composer's height or docking a card moves the backdrop and floor together without zooming. The scene
keeps its scale unless the actual room above the floor or the transcript's minimum height requires a smaller one.

**The floor line and the floor band (DM-1084, re-anchored by DM-1176).** With a composer or a card docked above it
(`FLOOR_EDGES`: `.chat-composer`, `.agent-prompt`, `.todo-card`, outside a rail), the scene's floor line rests on the
highest of their tops: `FLOOR_GAP` (4 px) above it. The turn's activity line ("Working …", "No activity for …") is not
a floor edge: it stays where it is, between the band and the composer, drawn over the scene on a plate of the surface's
own glass (`agentChat.css`: `--glass-bg` under `blur(var(--glass-blur))`, on an Antics surface only), so its text keeps
the Antics pane tint and blur `sceneContrast.test.ts` proves holds `--ink` and `--muted` at 4.5:1 under the
blurred-display rule. The band (`AnticsBand`, `.antics-band`) is an empty, `aria-hidden` flex item with no pointer
events between the transcript pane and the activity line or the composer and docked cards; its bottom edge stays put as
it opens, because the pane above it gives the room. A mounted stage sizes it through `--antics-band` on its surface,
by the first of these tiers (`floorRises`, recorded as `data-antics-band-tier`) that leaves the transcript pane at least
`MIN_TRANSCRIPT` (240 px):

1. **`props`**: the pane ends `HEAD_GAP` (8 px) above the top of the tallest **floor prop** or floor dooder. The floor
   props are every `floor`-layer prop except ladders (the door, the cogitators, the crates, the hopper, the cog pile
   and any joke prop on that layer). Ladders and platforms are climbable surfaces that run up behind the pane by
   design, so neither counts.
2. **`dooders`**: the DM-1084 band, the pane `HEAD_GAP` above the tallest dooder (`DOODER_RISE × unit`); the
   standing props' tops may run behind the pane.
3. **`closed`**: the band is 0, the floor still rests on the composer and the pane runs down over the scene.

**Shrinking the scene on short stages (DM-1106).** Where the scene's own unit is too tall for the `props` tier, the
band shrinks the scene rather than fall back (`shrunkStage` in `AnticsStage.tsx`): it caps the unit (`maxUnit` on
`layoutScene`) at the scene's own unit times the rise the room allows over the rise at that unit, re-measured up to
three times (a smaller unit may place a prop the larger one dropped), rounded down to 0.0001. The room is the shut pane
(the pane plus the band) less `MIN_TRANSCRIPT`; a band of 0 never squeezes the pane, so it always fits. The same rule
runs with a card docked. Only the props, the dooders and the station gap shrink: the backdrop, its floor line and the
floor spread stay those of the scene's own unit, so every station it keeps still fits. The unit never goes below
`MIN_SCENE_UNIT` (0.3 px: a dooder about 29 px tall, the door 72 px) and never above 1.2. A stage that would need less
keeps its own unit and opens `dooders`, else stays `closed`. The stage records the outcome as `data-antics-shrink`
(`none`, `fit` or `bound`) and the laid-out unit as `data-antics-unit`. A new unit is an ordinary relayout: the
dooders are carried over and the step count goes on. The contrast proof covers the smallest unit too (below).

With the current scene every floor-anchor capture cell opens `props`: the folder chat at its own unit at 1024x768 and
1440x900, with or without a card docked; the epic Agent tab at its own unit at 1440x900 and shrunk at 1024x768 (unit
about 0.36, dooders about 35 px); and the epic tab with a card docked, shrunk at 1440x900 (unit about 0.46). The one
exception is the epic tab with a card docked at 1024x768: its pane is already about 159 px with the band shut, under
`MIN_TRANSCRIPT`, so the band stays `closed` (`bound`) and about 69 px of the props stand behind the pane (see
[Known gaps](#known-gaps)). Without a stage (Gradient, pending) `--antics-band` is unset, the band is 0 px, the
activity line has no plate and the chat lays out as before. With Antics on the transcript is shorter by the band.

**Measuring.** The stage measures on mount and follows changes before paint: a `ResizeObserver` watches the surface,
epic centre column, floor edges and activity line; a `MutationObserver` notices cards and activity lines arriving or
leaving. A floor-only move preserves ongoing tasks. A window resize can change the reference scale, and if a docked
card leaves too little room, the band still fits the scene to the available space.

**Relayout never restarts the scene.** `nextScene` compares the new layout with the running one:

- **Floor-only move** (`layoutShift` in `sceneMap.ts`: same unit, width and column, the same props at the same x and
  size, every one moved by the floor line's own move): the same engine keeps running and every dooder is drawn `dy`
  lower or higher. A growing composer or a docked card does this.
- **Any other relayout** (a new unit, width or column, a prop dropped or kept): a new engine for the new layout, with
  the previous dooders carried over (`carriedScene`, `carryDooder`). Each keeps its role, state, lead and facing, at the
  same fraction of the same surface (a deck by id, or the floor; one in the air or on a dropped deck lands on the
  floor); a leaver keeps heading out, a saluted Techmarine does not salute again, and the step count carries on.
- The first layout of a stage starts a fresh scene; dooders come in through the doors.

**Cast changes** (`syncCast`) never restart the scene either: a newcomer comes in through a door, a dooder whose state
changed acts out the new one, and one dropped from the cast leaves. One first listed already leaving or failed is never
brought in.

## The scene map (`sceneMap.ts`, `assets/antics/scene/scene.json`)

`scene.json` places the scene art and names the engine surfaces each prop provides: platform decks, ladders, cogitator
stations with use-points and allowed actions, the carry pair (`crate-stack` → `cargo-hopper`), the door and the herd
spot. `loadSceneMap` validates it with zod plus cross-reference checks (unique ids, known grounds, art for every image,
a door). Nothing in it is an image pixel (each image's aspect and alpha > 16 box are fractions of its own size), so the
display-size downscale left it valid.

- **The unit.** `min(min(reference stage height, MAX_STAGE_HEIGHT) / designHeight, span / minWidth, room above the
  higher of the reference and actual floor lines / headroom)`, with `designHeight` 900 and `minWidth` 1000. `MAX_STAGE_HEIGHT` is 1080, so **one unit is at
  most 1.2 px** (DM-1087): a taller window keeps the 1920×1080 scene instead of growing it, so no layer is drawn above
  its committed size or with less relative blur than the contrast proof covers. A stage may cap it lower (`maxUnit`,
  down to `MIN_SCENE_UNIT`, 0.3 px) for a short chat's floor band; the cap never raises it.
- **Spread.** An x offset from the stage's own anchor is in the stage's spread, `max(unit, min(1, width / minWidth))`
  px, so a short stage shrinks the props but keeps their spacing; an offset on a deck shrinks with the deck. A capped
  unit keeps the spread of the scene's own unit.
- **Fitting.** Props are placed in file order and **dropped, never squeezed**, when they would leave the stage, overlap
  a placed prop they do not stand on or climb to, stand off their deck, or put a station nearer than `STATION_GAP`
  (80 px, shrunk by the same factor as a capped unit) to another station or to an end of its surface. A platform no
  door can reach is dropped with everything on it. `layoutScene` throws when no door fits; the stage then draws no
  scene.

## The engine (`src/renderer/src/antics/engine/`)

Pure TypeScript with no React or DOM, deterministic for a seed (xorshift32 in `world.ts`).

- **Fixed step.** `world.ts` steps at 30 Hz (`STEP_MS` = 1000/30). `advance` adds real elapsed time and runs the whole
  steps it covers, at most `MAX_STEPS_PER_ADVANCE` (5) per frame; a long frame (a hidden tab, a debugger pause) drops
  the rest. At most `MAX_ACTORS` (12) actors.
- **Pathing.** `graph.ts` builds a graph over the walk surfaces, ladders and jump links and searches it with Dijkstra.
  Speeds: walk 90 px/s, run 180 px/s, climb 95 px/s; a jump takes 520 ms. Gravity is the mascot's
  (`FALL_ACCELERATION`, `mascot/motion.ts`).
- **The seed.** Each chat's stage seed is FNV-1a over its folder and chat id (`stageSeed`, `cast.ts`), so a chat's
  scene plays the same way each time it opens.
- **CPU budget.** `node scripts/antics/bench.mjs` times the step on the fixture scene with 12 actors against a 0.5 ms
  mean budget (timing is printed, never asserted). Measured on the Windows execution host (Ryzen 7 PRO 5850U, Node
  24.22.3, 30,000 steps): engine step mean 0.00067 ms (p95 0.0026 ms), behaviours step mean 0.00359 ms (p95
  0.0076 ms). The whole renderer is held by the `antics-cpu` e2e step (below): Antics adds **4.3** points of one core
  over Gradient at 1440×900, under the **5**-point budget (DM-1089).

### Behaviours (`behaviors.ts`)

Each dooder has a target state set from outside and acts it out; every random choice draws from the world's
generator.

| State | What the dooder does |
| --- | --- |
| `arrive` | walks in from a door (`ENTRY_MIN` 100 px plus up to `ENTRY_SPREAD` 160 px; some run, gremlins sometimes hop) |
| `working` | claims a free station offering its role's best action and works there in slots of 3–8 s; after a slot a gremlin (not the lead or the Techmarine) wanders off with chance 0.45: up a ladder, onto a platform by a jump, crowding a busy cogitator or along its surface. A Servitor carries between the crate stack and the cargo hopper |
| `waiting` | goes beside the lead and waves at it until the state changes (from where it stands when stranded) |
| `idle` | steps aside from the use-point it stood on, freeing the station |
| `failed` | stumbles where it stands, stays down a moment (900 ms), then leaves through the nearest door |
| `leave` | walks out through the nearest door it can reach and is gone |
| `repairing` | the Techmarine: works at a station that allows `repair` (`cogitator-c`), with no detours |
| `fixed` | the Techmarine: one salute beside the lead, then at ease by the cogitator it repaired |

**Work actions per role**, best first: Acolyte `type`; Inquisitor `inspect`, `type`; Servitor `carry`, `type`;
Techmarine `repair`, `type`; Magos and Lexmechanic `type`.

**Floor first.** `claimStation` ranks candidate stations by the role's action preference, then **a free floor station
before a platform one for the same action**, then nearest (DM-1088), so dooders work in sight in the floor band rather
than up on the platforms.

**The lead herds.** A lead (Magos, Lexmechanic or Techmarine; worker and reviewer chats have none, so nobody herds
there) herds only while working, idle or repairing: it goes to the gremlin furthest off task (scored by how far it is,
or is heading, from its home station), plays `herd` beside it (`HERD_MS` 1 s) and sends it running back; a herded
dooder makes no detour for `HERDED_GRACE_MS` (8 s). With nobody to herd the lead potters between cogitators.

**Pokes and flings.** A poke hops the actor up and a little to one side; a fling throws it with the given velocity
(it shows `stumble` while airborne, and a wall reverses half its sideways speed). It lands, stumbles, recovers and goes
back to what its state says.

## Who is on stage: the binding table (`useAnticsCast.ts`, `cast.ts`)

The cast reads only what the renderer already holds; nothing in it starts, grants or writes.

**The lead**, from the chat's record (`rootCallsignOf` in `src/shared/agents/callsign.ts`, `leadOf` in `cast.ts`):

| Chat | Lead | Lead's state |
| --- | --- | --- |
| a tooling repair chat (`repairIncidentId` set, whatever its role) | **Techmarine** | on the epic Agent tab's Techmarine tab: `repairing`, or `fixed` once the repair's fix is available; in a folder chat: always `repairing` (see [Known gaps](#known-gaps)) |
| an orchestrator chat with a `runId` | **Magos** | `working` |
| a planner chat | **Lexmechanic** | `working` |
| any other chat (a worker's, a reviewer's, an ordinary chat) | none | — |

A lead whose own chat has a prompt waiting on the person with no thread (`leadWaiting`) shows `waiting`. Only the epic
Agent tab passes the repair's progress to the lead (`leadRepair` in `useSelectedCast`, `EpicAgentPanel.tsx`): a
Techmarine tab's lead is `repairing` while its repair's state is `repairing`, and `fixed` once it is `available` or
`restart_pending` (`repairState` in `epic/agentTabs.ts`). A folder chat's cast input (`folderCastInput`) carries no
`leadRepair`, so `leadOf` defaults it and a repair chat opened as a folder chat always shows its Techmarine lead
`repairing`.

**Sub-agents**, from the chat's agent tree (`chatAgentNodes` for a folder chat, the epic tree's nodes the chat owns on
the Agent tab):

| Callsign chip | Dooder |
| --- | --- |
| `Acolyte` | `acolyte`: the existing mascot |
| `Inquisitor` | `inquisitor` |
| anything else, or none | `servitor` (the helper) |

| `AgentStatus` | Dooder state |
| --- | --- |
| `running` | `working` |
| `needs_you` | `waiting` (waves at the lead) |
| `failed` | `failed` (stumbles, then leaves) |
| `done` | `leave` |
| `idle` | `idle` |

A sub-agent waits when the chat's pending prompt or a shown needs-you item names its thread. A new sub-agent shows
`arrive` for `ARRIVE_MS` (3 s) before its status. A sub-agent gone from the tree leaves. A leaving or failed dooder stays
in the cast for `EXIT_MS` (15 s). One first seen already finished (stored history on reopen) is never cast.

**The Techmarine visitor.** Each open repair the chat escalated (`OpenRepair.callerChatId` is the chat; a folder chat
reads them only for planner and orchestrator chats, the roles that can escalate) brings a Techmarine dooder
`techmarine-<incidentId>` into the caller's scene (`visitorState`): `repairing` while the repair's startup runs, `fixed`
once a fix is available, `idle` by the cogitator otherwise, and `leave` once the incident closes. So one repair shows
twice: as the visitor on the caller's stage, and as the lead of the repair chat's own stage (its Techmarine tab in the
epic, where the lead turns `fixed` with the repair, or its folder chat, where the lead stays `repairing`).

**The cap.** At most `CAST_CAP` (12) actors, ranked: the lead, then the Techmarine visitors, then arriving, working and
waiting dooders, then idle, then leaving and failed. Ties keep first-seen order, and so does the cast; a dooder past the
cap is not drawn until a slot frees.

## Drawing (`drawActor`, `snappedTransform`)

One `requestAnimationFrame` loop feeds elapsed time to the engine and redraws only on frames where a step ran. It runs
only while the page is visible (`usePageVisible`), the stage is on screen (`IntersectionObserver`; a hidden view or
tab pauses it) and the scene is laid out. Each dooder is one `.antics-actor` element in the scene column's actor layer;
a frame writes only the style properties and data attributes that changed (`writeChanged`).

A dooder is placed at the column's origin and moved by a **2D `transform: translate(x, y)`** (`transform-origin:
0 0`), its offset **snapped to whole device pixels** at the current `devicePixelRatio`; a mirrored dooder is flipped
about its snapped right edge (`translate(...) scaleX(-1)`), so its own pixels land on whole device pixels too. It has
**no compositor layer of its own** (no `will-change`, no `translate3d`). Why: DM-1089 first moved dooders by
`translate3d` with `will-change: transform` to cut Chromium's layout and paint from `left`/`top`; that rasterised each
sprite apart and resampled it at fractional offsets, and the pixel art came out soft. The shipped version keeps the
transform (no layout per frame) and the write-on-change, and paints into the stage on whole device pixels, so the art
stays sharp. `AnticsStage.test.tsx` holds the snapped transform, and the DM-1088 capture checks that every dooder's
offset is snapped.

A role without an atlas for the engine's action shows its `idle`. Every role's sheets come from `anticsArt.ts` (the
Acolyte's from `assets/mascot/`, the others' from `assets/antics/<role>/`; the Magos's `idle` and `herd` clips name the
Cults sheets `assets/magos/idle.png` and `assets/magos/speak.png`).

**Reduced motion** (`prefers-reduced-motion: reduce`): no loop. The stage runs `STILL_STEPS` (240) steps after each
cast change and draws one still frame with every dooder at `idle`, so they stand about the scene rather than in the
doors. Pokes are off; bubbles keep coming over the still frame.

## Speech bubbles (`bubbles.ts`, `AnticsBubble.tsx`, `jokes.ts`)

- **Whose text.** The lead speaks from the chat's own thread (assistant text with no `threadId`), a sub-agent from its
  own thread. Only `assistant_text` is read, from each thread's latest 3 texts: never the person's messages, tool calls
  or results, files, approvals or errors. A visiting Techmarine has no transcript in the caller's chat, so it has no
  lines of its own.
- **Which lines.** The text is masked with the same masker main applies to every stored or pushed chat payload
  (`maskAgentChatSecretsDeep`, `src/shared/agents/secretMask.ts`), then cut: fenced and indented code, tables and any
  line holding inline code are dropped, the rest is split into sentences, and a sentence naming a path, a file or a URL
  is dropped. A line is cut to `BUBBLE_MAX` (60) code points, never inside a surrogate pair, ending in `…` when longer.
- **Jokes.** A dooder with no line says a joke, and one with lines says a joke instead with chance `JOKE_SHARE` (0.3).
  `JOKES` (41 original lines: tacky 40k jokes and pokes at Necrons) are for every dooder but the Techmarine, whose
  voice set is `TECHMARINE_LINES` (14 serious, terse lines about duty and the machine spirit); it never says a joke.
- **Rate.** One bubble at a time per stage, shown `BUBBLE_SHOW_MS` (4 s), at least `BUBBLE_GAP_MS` (15 s) from one's end
  to the next one's start, the first `BUBBLE_FIRST_MS` (6 s) after the stage opens. Dooders arriving, leaving or failing
  say nothing. The order is seeded per chat. No bubble while the stage is out of sight or not laid out.
- **Rendering.** The line is plain React text: no Markdown, link, HTML or image is ever made of it. The bubble layer
  (`.antics-bubbles`) is part of the scene (DM-1211): the stage's next sibling at `z-index: 0`, so it paints over the
  stage's art and dooders and under every pane that follows it (header, tab strip, transcript, composer, rail, docked
  cards) with their menus and popovers, and under every dialog. A bubble under a pane is covered by that pane's glass,
  like the dooder under it; in the open floor band it reads clear. It is `aria-hidden` with no pointer events. The fill
  is `--antics-bubble` (`#2e2419`, opaque; `--ink` on it is 12.22:1).

## Poke and fling (`poke.ts`, DM-1086)

The rule: **a poke never steals a UI click.** One `pointerdown` listener on the chat's surface looks at a press only
after the hit-test says the point is empty backdrop space; before that verdict it never calls `preventDefault` or
`stopPropagation` and never moves focus.

- A press is a candidate only with the primary pointer's main button, no modifier key (Shift extends a selection), no
  text selected, and no menu or popover open anywhere on the page.
- The point is empty when `elementFromPoint` returns one of the surface's transparent containers (`.agent-chat`,
  `.agent-chat-body`, `.agent-chat-main`, `.eap`, `.eap-centre`) or the transcript pane (`data-antics-empty`) below
  everything it shows. The pane's padding beside the rows and its scrollbar are not empty. The stage and the floor band
  have no pointer events, so a press there hits their container.
- It must land within `HIT_RADIUS` (48 px) of a dooder's body (a vertical line from its feet up to its head).
- A taken press is followed on the window. A release within `POKE_SLOP` (6 px) of the press is a **poke**; otherwise a
  **fling** with the pointer's velocity over its last 80 ms, capped (`flingCap`, `sqrt(2gh)`) so the dooder's head never
  leaves the top of the stage. A cancel sends nothing.
- No pokes under reduced motion or while the stage is paused or hidden. The stage reports each impulse as
  `data-antics-last-poke` (`poke <id>` or `fling <id>`) and counts them in `data-antics-poke-seq`.

## Glass and contrast

While Antics is on, `styles.css` (`:where(.agent-chat, .eap)[data-backdrop='antics']`) turns every text-bearing tint on
the surface into the Antics pane tint and lowers the blur: `--glass-bg` and `--glass-bg-pane` become
`--glass-bg-pane-antics`, **`rgba(21, 18, 17, 0.86)`**, and `--glass-blur` becomes `--glass-blur-antics`, **4 px**
(the revision 19 cap, so the scene reads through). Menus keep `--glass-bg-strong` (0.9). The panes keep their
`backdrop-filter`, so a dooder or a speech bubble behind a pane is blurred and tinted like the rest of the scene. The
stage adds no dimming scrim. Gradient keeps the default 16 px blur and tints.

**The contrast rule (blurred display, revision 24).** `--ink` and `--muted` must keep WCAG 4.5:1 over what the pane
actually shows. Each layer of the contrast set (every scene layer, every actor sheet any role's `atlas.json` names, and
the bubble fill) is judged at its largest display size (which is real because the unit stops at 1.2), composited over
the ground under it, blurred by `--glass-blur-antics` with the CSS Gaussian, and seen under the tint. The bound is the
**maximum** over every pixel of every layer, never a percentile. The math is one function, `blurredDisplay` in
`scripts/antics/contrast.mjs`: `node scripts/antics/check-atlas.mjs --contrast-set` runs it over the whole set and
finds 0.86 the lightest two-decimal alpha that passes (the binding layer is the Lexmechanic's `herd` at `--muted`
4.50:1). It judges the set a second time at the smallest unit a short stage draws (`MIN_SCENE_UNIT`, the props and
actor sheets a quarter as wide, so more blurred; worst `--muted` 5.27:1): every blurred pixel there is a weighted mean
of pixels at the larger size, so it can only pass more easily, and the second pass shows it. `check-atlas.test.mjs`
holds the token to it; and `src/renderer/src/antics/sceneContrast.test.ts` imports `blurredDisplay` and proves every
text-bearing glass tint an Antics surface paints, at both units. The derivation is in the
[art bible](../antics/art-bible.md#scene-style-and-luminance-limit).

## The art

Six roles, one identity each (the Acolyte is the existing mascot, the Magos the Cults Magos; the Lexmechanic,
Inquisitor, Servitor and Techmarine are new), 1536×1024 atlases of 3×2 cells with the mascot's `atlas.json` schema, and
a scene of a backdrop and 18 prop layers. Everything was made at development time through the person's signed-in Codex
ImageGen; the app never generates images. The repository holds display-size copies; the full-size originals with their
C2PA manifests are on the `antics-art-originals-s6` release. See the [Antics docs index](../antics/README.md) and
[decision 0010](../decisions/0010-antics-art.md).

## Verification

- **Unit and component tests** (`src/renderer/src/antics/`): `engine/world.test.ts`, `engine/graph.test.ts`,
  `engine/behaviors.test.ts`, `sceneMap.test.ts`, `useAnticsCast.test.ts`, `bubbles.test.ts`, `AnticsBubble.test.tsx`,
  `poke.test.ts`, `AnticsStage.test.tsx`, `AnticsStage.poke.test.tsx`, `atlases.test.ts`, `sceneContrast.test.ts`; and
  `settings/AppearanceSettings.test.tsx`.
- **End to end on the built app** (`scripts/e2e-agent-chat.mjs --steps antics-cast,antics-poke,antics-hidden,antics-toggle,antics-cpu,antics-techmarine`,
  DM-1089), each reading the `data-antics-*` surface: `antics-cast` (a Lexmechanic chat's `[antics]` horde arrives,
  waits and waves, fails and stumbles, leaves), `antics-poke` (a CDP click on empty backdrop near a dooder pokes it; a
  transcript selection drag, composer focus and Send do not), `antics-hidden` (a minimised window pauses the stage and
  freezes its step counter), `antics-toggle` (Gradient removes the stage and band, survives a quit and relaunch; Antics
  restores them live), `antics-techmarine` (the visiting Techmarine repairs at `cogitator-c` on the Magos's stage, leads
  the Techmarine tab, salutes when fixed and leaves after the resume).
- **`antics-cpu`.** At 1440×900 it reads renderer main-thread CPU from CDP `Performance.getMetrics` **`ThreadTime`**
  (the thread's own CPU time, which a loaded host taking the core away does not inflate, unlike `TaskDuration`) over
  10 s windows, in **3 alternating rounds** (Antics, Gradient, ...), each Antics window on a fresh stage of the same
  cast and seed. The verdict is **median against median**: Antics may add at most 5 points of one core over Gradient
  (`cpuVerdict`); every sample and spread goes to the verdict.
- **Captures** (`node scripts/capture-agent-chat.mjs --out <dir>`, DM-1088): every Antics state at 1024×768 and
  1440×900 (`ANTICS_CAPTURES`: folder, epic, Lexmechanic, wave, stumble, bubble in a folder chat and on the epic Agent
  tab, bubble under an open menu, poke, still, off, and the Techmarine as lead, repairing and fixed), each with
  validated observations (roles, actions, boxes, feet in the band, snapped offsets, bubble legibility and the glass
  panes painting over the bubble layer).

## Known gaps

- **A folder repair chat's Techmarine lead never shows `fixed`.** Only the epic Agent tab passes the repair's progress
  to the cast (`leadRepair` in `useSelectedCast`, `EpicAgentPanel.tsx`). A repair chat opened as a folder chat builds
  its cast with `folderCastInput` (`useAnticsCast.ts`), which carries no `leadRepair`, so `leadOf` (`cast.ts`) defaults
  its Techmarine lead to `repairing` for the whole repair: it never salutes on that stage. The visiting Techmarine on
  the caller's stage, and the lead of the epic Techmarine tab, do turn `fixed`.
- **The docked epic tab at 1024x768 keeps props behind its pane.** With a card docked above the composer, the epic
  Agent tab's transcript pane is about 159 px with the floor band shut, already under `MIN_TRANSCRIPT` (240 px), so
  the band stays `closed` (`data-antics-shrink` `bound`): fitting the props under the pane would take a unit near
  0.15 (dooders about 14 px), well under `MIN_SCENE_UNIT`. About 69 px of the standing floor props stand behind the
  pane, and only while a card is docked; undocked, the tab shrinks the scene and opens `props` (DM-1106).
