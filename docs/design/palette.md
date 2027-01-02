# Mechanicus palette

**Status:** approved at the sprint 1 checkpoint of the "Mechanicus UI revamp" epic (DM-4) and applied: DM-6 put these values into `:root` of `src/renderer/src/styles.css`, and DM-7 (shell) and DM-8 (epic workspace) apply the roles below. `src/renderer/src/theme.contrast.test.ts` keeps `:root` and the section 3 tables in step and enforces the contrast pairs in section 5, so a token change means updating both.

**Source:** the chibi tech-priest in [`build/icon.png`](../../build/icon.png). The master [`build/mechanicus-cute-master.png`](../../build/mechanicus-cute-master.png) is the same artwork at 1254 px; its region means match the icon's within 1/255 per channel.

**Rendering:** the app forces Chromium's sRGB colour profile (`applyColorProfile` in `src/main/windowPolicy.ts`, called from `src/main/index.ts` before ready), so the hex values here are rendered as exact sRGB on every display instead of being colour-managed to the display's ICC profile. Evidence: [`docs/verification/DM-447/notes.md`](../verification/DM-447/notes.md).

**Unchanged:** IBM Plex Sans / Mono / Serif, and the current layout. This doc only sets token values and roles. The Mechanicus palette is the default theme; section 3 "Light theme" and section 5.7 cover the light one.

## At a glance

- **Crimson** (the hood) becomes the **primary accent**: primary buttons, focus ring, selection, active sidebar row.
- **Brass** (the fittings) stays the **secondary accent**: rules, highlights, links, warnings. It keeps the token name `--accent`.
- **Bone** (the cog trim) is the **display ink** for headings, and the text color on crimson.
- **Gunmetal** (the respirator) sets the hue of every surface and line. Lightness stays as it is today.
- **Lens green** is the brand glow and the running state. It appears nowhere else.
- No state sits on the crimson hue any more: failed and danger move to a signal rose, awaiting checkpoint moves to orchid, blocked to a stronger orange, and accepted to jade so it stays clear of the lens green.
- Today's contrast failures are fixed: `--muted` on `--panel-2` (4.45:1), `--faint` on `--panel` and `--panel-2` (2.90:1 and 2.70:1), `--danger-ink` on `--danger` (4.27:1).

## 1. Colors sampled from the icon

**Method.** Each sample comes from the opaque pixels of `build/icon.png` (1024 × 1024 px) inside a box around one part of the figure. The pixels are filtered by hue and lightness (for example, "red-hued, saturation above 60%" for the hood), sorted by luminance, and summarised by their mean and percentiles. Coordinates are pixels in `icon.png` (x, y from the top left).

| Icon part | Box (x0,y0)–(x1,y1), pixels | Sample used | Statistic, sample point | Goes to |
|---|---|---|---|---|
| Hood, crown | (380,40)–(640,130), 19,231 px | `#b51a1f` | 25th percentile, at (412,104) | `--primary` |
| Hood, crown | same | `#c51e21` | mean (median `#c91f22` at (484,99)) | `--primary-hover` |
| Hood rim, lit edge | 5 × 5 around (672,128) | `#ea4134` | mean (centre pixel `#ef4235`) | `--ring` |
| Hood, inner shadow | (790,420)–(930,580), 13,153 px | `#350000` | median, at (884,490) | `--danger-ink` |
| Bone cog trim, hood | (200,110)–(900,470), 32,906 px | `#f2d7ae` | mean (median `#f5d8b2` at (840,361)) | `--ink-display` |
| Bone cog trim, lit | same | `#fbe9c8` | 90th percentile, at (570,190) | `--primary-ink` |
| Brass forehead plate | (470,220)–(560,380), 2,344 px | `#d69b4a` | median, at (536,333) | `--accent` |
| Brass forehead plate | same | `#dfbb72` | 90th percentile, at (556,324) | `--accent-hover` |
| Brass goggle rings and fittings | (280,320)–(800,640), 21,186 px | `#e2aa55` | 90th percentile, at (446,362) (mean `#ab793c`) | `--btn-primary-hover` (retired in DM-7, when `.btn-primary` moved to crimson) |
| Gunmetal mask | (280,240)–(760,640), 19,996 px | `#28211d` | median, at (697,556) | `--panel-2`, and the hue of all surfaces and lines |
| Green lens, glowing iris | pixel (400,420) | `#84c20a` | single pixel (region median `#2b7a02` is the dark iris) | `--lens`, `--st-running` |

The ticket's starting estimates hold up. Crimson `#b3201c`–`#c62a22` matches `#b51a1f`–`#c51e21`. Shadow `#480101` is about the 90th percentile (`#470102`–`#4e0203`); the median is darker. Bone `#deba94`–`#e9dcc0` matches the shaded trim (10th percentile `#e5c39b`, robe median `#e8c8a1`); the lit hood trim is a little lighter and warmer (mean `#f2d7ae`). Brass `#b5893a` is the shaded rings (mean `#ab793c`); the lit plate is brighter. Gunmetal `#2a2624` is `#28211d`. The lens `#84c20a` is exact.

## 2. Roles

### Primary accent: crimson (`--primary`, `--ring`)

- **Use for:** primary buttons (fill `--primary`, text `--primary-ink`, hover `--primary-hover`); the keyboard focus ring; selection (`::selection` and selected rows, filled with `--primary-soft`); the active sidebar row (`--primary-soft` fill plus a 2 px `--ring` bar); the selected node ring and selected edge in the plan graph; the active tab underline; the active onboarding step dot.
- **Never:** as a text color (crimson text reaches at most 3.2:1 on these surfaces), as a state color, or as a fill larger than a button.
- **Why two crimsons:** the deep hood crimson carries bone text at 5.62:1, but it shows at only 2.2–2.8:1 against the surfaces. That is below the 3:1 that WCAG 1.4.11 requires for a focus indicator. The lit hood rim `#ea4134` reaches 3.65–4.71:1. So every crimson **fill** uses `--primary`, and every crimson **line** (ring, bar, underline, edge) uses `--ring`.

### Secondary accent: brass (`--accent`)

- **Use for:** links; rules (hairlines under the brand bar and section headings, the active sprint heading); highlights (search hits, the draft badge, inline code, the "new" change tone); warnings ("Save pending", inline warnings).
- Brass is the only accent used as **text**. It keeps today's token name, so the ~20 places that use `--accent` as text stay readable the moment DM-6 lands.

### Display ink: bone (`--ink-display`)

- **Use for:** screen and plan titles (IBM Plex Serif), the brand wordmark, and large numerals.
- Body text stays `--ink`, because bone is too saturated for paragraphs. The lit bone `#fbe9c8` is also `--primary-ink`, the same bone-on-crimson pairing the icon uses for its trim.

### Lens green (`--lens`, `--st-running`)

- **Allowed:**
  - The brand glow: a halo on the mascot and on the sidebar brand mark.
  - The running indicator: the running pill and dot, and the running card's glow ring (today's 16% ring on `.pg-card.ew-tone-running`).
- **Not allowed:** buttons, links, success messages, accepted or completed states, large fills, or decoration. Any further use is a palette change, not a component choice.

### Surfaces and lines: gunmetal

- Each surface and line keeps today's OKLCH lightness and chroma, and takes the hue of the gunmetal mask (52°). `--panel-2` lands exactly on the sampled `#28211d`.
- The shift is subtle, from olive-grey to a warm grey-brown that sits better under crimson. Contrast moves by 0.1 or less.
- Text greys already sit near the bone hue (78°), so `--ink` and `--ink-2` stay as they are. `--muted` and `--faint` only get lighter.

## 3. Token table

Tokens marked (DM-3) were added by the token-consolidation ticket for colors that component stylesheets used to hardcode: `--ink-soft`, `--accent-hover`, `--btn-danger-hover`, `--tone-ok`, `--tone-edited`, `--edge`, `--edge-waiting` and `--node-bg`. A tenth, `--btn-primary-hover` (the brass primary button's hover), was retired in DM-7 once `.btn-primary` hovered to `--primary-hover`. "New" tokens do not exist yet; DM-6 adds them, and DM-7 and DM-8 put them to use.

### Surfaces

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--bg` | `#141310` | `#151211` | App background, graph canvas |
| `--bg-canvas` | `#171511` | `#181412` | Canvas tint (currently unused) |
| `--panel` | `#1f1c17` | `#211b18` | Cards, panels, dialogs |
| `--panel-2` | `#26221c` | `#28211d` | Raised rows, hover fills, Markdown blocks (gunmetal sample) |
| `--panel-3` | `#2e2922` | `#302823` | Focused menu item, graph handles |
| `--sidebar` | `#1b1915` | `#1c1816` | Sidebar |
| `--code-bg` | `#0f0e0b` | `#100d0c` | Code blocks, inputs |
| `--overlay` | `rgba(8, 7, 5, 0.72)` | `rgba(9, 7, 6, 0.72)` | Dialog backdrop |
| `--node-bg` (DM-3) | `#1d1a16` | `#1e1917` | Plan graph node cards |
| `--hover-wash` (DM-1357) | — | `rgba(236, 230, 218, 0.04)` | Hover and selection wash over surfaces: `--ink` at 4% |
| `--hover-wash-strong` (DM-1357) | — | `rgba(236, 230, 218, 0.06)` | Hover wash of the small chat-list toggle: `--ink` at 6% |

### Lines

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--line` | `#3a342b` | `#3d332d` | Borders, canvas dots |
| `--line-soft` | `#2a261f` | `#2c2520` | Dividers |
| `--line-strong` | `#4a4439` | `#4e423b` | Button and input borders |
| `--edge` (DM-3) | `#8a8070` | `#8f7d73` | Graph edges, accepted (solid) edge, sprint divider |
| `--edge-waiting` (DM-3) | `#6a6254` | `#6f6057` | Waiting (dashed) edge and divider |

### Text

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--ink` | `#ece6da` | `#ece6da` (unchanged) | Body text |
| `--ink-display` (new) | — | `#f2d7ae` | Display and heading ink (bone trim) |
| `--ink-2` | `#c9c1b2` | `#c9c1b2` (unchanged) | Secondary text |
| `--ink-soft` (DM-3) | `#a8a092` | `#a8a092` (unchanged) | Ledes, notes, ghost buttons, dialog descriptions, sidebar and footer icons (13 rules) |
| `--muted` | `#8f8778` | `#9c9284` | Labels and metadata; lighter to pass 4.5:1 on `--panel-2` |
| `--faint` | `#6b6458` | `#797165` | Decorative only (dots, hints); lighter to pass 3:1 |

### Primary accent: crimson (new)

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--primary` (new) | — (role held by `--accent`) | `#b51a1f` | Primary button fill, active step dot, update-banner restart button |
| `--primary-hover` (new) | — | `#c51e21` | Primary button hover (brightens) |
| `--primary-ink` (new) | — | `#fbe9c8` | Text and icons on crimson |
| `--primary-soft` (new) | — | `rgba(181, 26, 31, 0.24)` | Selection, active sidebar row fill |
| `--ring` (new) | — (role held by `--accent`) | `#ea4134` | Focus ring, selected-node ring, selected edge, active tab underline, active-row bar |

### Secondary accent: brass

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--accent` | `#e0a24a` | `#d69b4a` | Links, rules, highlights, warnings, inline code, draft badge, "new" tone |
| `--accent-ink` | `#1a1408` | `#1a1408` (unchanged) | Text on a brass fill |
| `--accent-soft` | `rgba(224, 162, 74, 0.14)` | `rgba(214, 155, 74, 0.14)` | Search-hit and warning backgrounds |
| `--accent-hover` (DM-3) | `#f0c27a` | `#dfbb72` | Link hover |
| `--tone-edited` (DM-3) | `#e8b86a` | `#e8b86a` (unchanged) | "Edited" tone in draft changes |

### Lens (new)

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--lens` (new) | — | `#84c20a` | Brand glow only (mascot, brand mark) |

### Role colours (DM-1110)

The Techmarine (the tooling repair chat `recover_tooling` starts) wears this lit Mars red on its role chips, with brass (`--accent`) trim, in the chat header, the agent tree, the epic's agent tabs and the Kanban card panel; its icon's armour uses the crimson ramp. `agentRoles/roleColours.test.ts` holds it to 4.5:1 on `--panel`, `--panel-2`, `--panel-3`, `--sidebar` and on each glass tint over the brightest backdrop glow.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--role-techmarine` (new) | — | `#f07a60` | Techmarine role chip text and tab mark |

### States, attention and danger

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--st-accepted` | `#5fbf8a` | `#4cc7a8` | Accepted, completed (jade, away from the lens) |
| `--st-review` | `#a78bfa` | `#a78bfa` (unchanged) | Submitted, in review |
| `--st-running` | `#e0a24a` | `#84c20a` | Running, claimed, in progress (the lens) |
| `--st-ready` | `#6aa7ff` | `#6aa7ff` (unchanged) | Ready, queued |
| `--st-waiting` | `#8f8778` | `#9c9284` | Waiting, backlog, paused, canceled (follows `--muted`) |
| `--st-failed` | `#e06a5a` | `#ef6b8f` | Failed, rejected (signal rose) |
| `--st-blocked` | `#d4855a` | `#e5793f` | Blocked, needs reconciliation, lease expired, paused run |
| `--attention` | `#f08e78` | `#e889d0` | Awaiting checkpoint (orchid); also form and snippet errors today |
| `--danger` | `#c4503c` | `#e5547c` | Destructive button fill only (light rose) |
| `--danger-ink` | `#fff4f0` | `#350000` | Text on the danger fill (hood shadow) |
| `--btn-danger-hover` (DM-3) | `#d4604c` | `#f07894` | Destructive button hover fill |
| `--danger-text` (DM-1357) | — | `#e5547c` | Error text and thin error lines on a surface; the same rose as `--danger` here |
| `--tone-ok` (DM-3) | `#86cfab` | `#84d6be` | Success text (`.tone-ok`), a lighter tint of the new accepted |

### Chat terminals (DM-324)

The 16 ANSI colors a chat's CLI paints with. The terminal pane reads them, and its background (`--code-bg`), text (`--ink`), cursor (`--accent`) and selection (`--primary-soft`), from `:root` with `getComputedStyle` (`agents/terminalTheme.ts`). The normal colors reuse the palette's hues; the bright ones are lighter tints of them.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--term-black` (new) | — | `#2c2520` | ANSI black (follows `--line-soft`) |
| `--term-red` (new) | — | `#e0574f` | ANSI red |
| `--term-green` (new) | — | `#84c20a` | ANSI green (the lens) |
| `--term-yellow` (new) | — | `#d69b4a` | ANSI yellow (brass) |
| `--term-blue` (new) | — | `#6aa7ff` | ANSI blue (follows `--st-ready`) |
| `--term-magenta` (new) | — | `#c78bd8` | ANSI magenta |
| `--term-cyan` (new) | — | `#4cc7a8` | ANSI cyan (jade, follows `--st-accepted`) |
| `--term-white` (new) | — | `#c9c1b2` | ANSI white (follows `--ink-2`) |
| `--term-bright-black` (new) | — | `#797165` | ANSI bright black (follows `--faint`) |
| `--term-bright-red` (new) | — | `#f07068` | ANSI bright red |
| `--term-bright-green` (new) | — | `#a5dc3a` | ANSI bright green |
| `--term-bright-yellow` (new) | — | `#f2d7ae` | ANSI bright yellow (bone, follows `--ink-display`) |
| `--term-bright-blue` (new) | — | `#93c0ff` | ANSI bright blue |
| `--term-bright-magenta` (new) | — | `#e0a8ee` | ANSI bright magenta |
| `--term-bright-cyan` (new) | — | `#84d6be` | ANSI bright cyan (follows `--tone-ok`) |
| `--term-bright-white` (new) | — | `#f5f0e6` | ANSI bright white |

### Diff view (DM-134)

Colors for the source-control diff. Ink on tint is the text of an added or deleted line and its marker; the gutter ink is the line-number column, which sits on the same tints.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--diff-add-bg` (new) | — | `#1b2a1f` | Added line tint |
| `--diff-add-ink` (new) | — | `#8fdca8` | Added marker and text accent |
| `--diff-del-bg` (new) | — | `#33191f` | Deleted line tint |
| `--diff-del-ink` (new) | — | `#f29ab0` | Deleted marker and text accent |
| `--diff-hunk-bg` (new) | — | `#2b2532` | Hunk header row |
| `--diff-gutter-ink` (new) | — | `#a39a8c` | Line-number gutter text |

### Glass (DM-1026)

The Agent surface's frosted panels. `--agent-backdrop` lays the two glows over `--bg` (brass top right, crimson bottom left). The right rail, docked prompt cards and composer use `.glass` (`--glass-bg`); the transcript uses `.glass-strong` (`--glass-bg-strong`). Both blur what is under them by `--glass-blur` (16 px) and fall back to solid `--panel-2` when `backdrop-filter` is unsupported or the person prefers reduced transparency. `styles.test.ts` holds `--ink` and `--muted` on both glass tokens, composited over both glows at full strength (the backdrop's brightest point), to 4.5:1.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--glass-bg` (new) | — | `rgba(33, 27, 24, 0.7)` | Frosted panel: `--panel` at 70% |
| `--glass-bg-strong` (new) | — | `rgba(21, 18, 17, 0.9)` | Near-solid reading surface: `--bg` at 90% |
| `--glass-bg-pane` (new) | — | `rgba(21, 18, 17, 0.5)` | Transcript pane tint: `--bg` at 50% |
| `--glass-bg-pane-antics` (new, DM-1079; DM-1174) | — | `rgba(21, 18, 17, 0.86)` | Transcript pane tint while Antics is on: `--bg` at 86%, the lowest alpha that keeps `--ink` and `--muted` at 4.5:1 by the blurred-display rule over every scene layer, actor atlas and the bubble fill (derivation in docs/antics/art-bible.md) |
| `--antics-plate` (new, DM-1359) | — | `transparent` | Plate under text that stands on the Antics scene with no glass of its own: the to-do card, the chat's status detail, an answered prompt's line and the epic's terminal and no-agents notes. Light ink reads on the dark art, so it is clear here |
| `--glass-edge` (new) | — | `rgba(242, 215, 174, 0.12)` | Glass 1 px light edge: `--ink-display` at 12% |
| `--glow-brass` (new) | — | `rgba(214, 155, 74, 0.28)` | Backdrop glow: `--accent` at 28% |
| `--glow-crimson` (new) | — | `rgba(181, 26, 31, 0.3)` | Backdrop glow: `--primary` at 30% |

### Antics speech bubble (DM-1085)

The fill of an Antics dooder's speech bubble (`.antics-bubble`, `antics/anticsStage.css`), drawn in the scene behind the panes' glass (DM-1211) with `--ink` text, a `--line-strong` edge and a tail. Opaque and a shade browner than `--panel-3`, so a bubble belongs to the scene rather than reading as a menu. `--ink` on it is 12.22:1. It is the bubble fill in the Antics contrast set (`node scripts/antics/check-atlas.mjs --contrast-set`), which holds `--glass-bg-pane-antics` over it.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--antics-bubble` (new) | — | `#2e2419` | Antics speech bubble fill |

### Cult chamber (DM-664)

The cult chamber's run-state theatrics (`cults/chamber/chamber.css`): the sparks Kill now throws, the shade that dims and blacks out the room, and the STASIS plate shown while a run is paused. They are scene lighting, not text on a surface, so section 5 holds no pair for them.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--chamber-spark` (new) | — | `#ffd27a` | Spark fill |
| `--chamber-spark-glow` (new) | — | `#ff9b2e` | Spark glow |
| `--chamber-shade` (new) | — | `#000` | Lights-dim and blackout shade |
| `--chamber-stasis-edge` (new) | — | `#9fc4e0` | STASIS plate border |
| `--chamber-stasis-ink` (new) | — | `#cfe6f5` | STASIS plate text |

### Cult Shrine (DM-632)

The canvas behind a published HTML Shrine (`cults/shrine.css`): a member's page that sets no background reads as on a browser's white page, as its author saw it. The page paints its own text, so section 5 holds no pair for it.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--shrine-canvas` (new) | — | `#fff` | Canvas behind a sandboxed HTML Shrine |

### Desktop control (DM-1165)

The light red of desktop control: the Skitarii chat header's "Desktop control on" badge (`.agent-chat-desktop-badge`, `agentChat/agentChat.css`), dark ink on a pale fill inside a soft border, and the lock on the owning chat's root row in the chat tree (`.at-desktop-lock`, `agentTree/agentTree.css`), the same red lightened for the dark rail. The badge always carries its text, so the colour is never the only cue.

| Token | Today | Proposed | Role |
|---|---|---|---|
| `--desktop-badge-border` (new) | — | `#f2a6a6` | Desktop control badge border |
| `--desktop-badge-bg` (new) | — | `#ffd6d6` | Desktop control badge fill |
| `--desktop-badge-ink` (new) | — | `#6b0a14` | Desktop control badge text |
| `--desktop-lock` (new) | — | `#ff9b9b` | Desktop control lock in the chat tree |

### Light theme (DM-1357)

The light theme (`:root[data-theme='light']` in `styles.css`) overrides every color token above with the values below. The roles of section 2 and the rules of section 4 stay the same, and its contrast is held to the same pairs as the dark theme (section 5.7). The Mechanicus values above are unchanged.

- **Danger keeps its polarity:** the destructive button is dark ink on a pale rose (`--danger`), beside the light-on-deep-crimson primary button. That rose is too pale to read as text on paper, so error text uses `--danger-text`.
- **Antics:** the scene's art is the same in both themes, so the light pane tint (`--glass-bg-pane-antics`) and the light menu tint (`--glass-bg-strong`) are `--bg` at 94%, the lowest two-decimal alpha that keeps `--ink`, `--muted` and `--accent` at 4.5:1 even over solid black. The speech bubble (`--antics-bubble`) is warm paper. Text that Mechanicus leaves straight on the scene gets a plate in that pane tint (`--antics-plate`), because dark ink on the dark art does not read. The plate is held to every text color painted on it: `--ink`, `--ink-2` (the epic's no-agents note), `--muted`, `--accent`, `--danger-text` and `--st-failed`.
- **Chat terminals:** every ANSI color, white and bright white included, reads at 4.5:1 or more on the light `--code-bg`, because a CLI prints them as text on the terminal's own background. So that text on a colored ANSI background reads too, a terminal on a light `--code-bg` lifts each cell's text to 4.5:1 against the cell it sits on (xterm's `minimumContrastRatio`). Dark themes, and a Skitarii chat in OMP's own colors, print every color as it is. So does every terminal while private-details mode is on: xterm would lift the text under a cover too, and make it readable again.
- The Cult chamber and Shrine tokens keep one value in both themes: they light a scene or back a published page, and carry no text on an app surface.

| Token | Light |
|---|---|
| `--bg` | `#f4f0e8` |
| `--bg-canvas` | `#ede7db` |
| `--panel` | `#fbf9f4` |
| `--panel-2` | `#f2ede3` |
| `--panel-3` | `#e9e2d4` |
| `--sidebar` | `#ece6da` |
| `--code-bg` | `#faf7f1` |
| `--overlay` | `rgba(9, 7, 6, 0.5)` |
| `--hover-wash` | `rgba(31, 26, 22, 0.05)` |
| `--hover-wash-strong` | `rgba(31, 26, 22, 0.08)` |
| `--line` | `#d3c9b8` |
| `--line-soft` | `#e4ddcf` |
| `--line-strong` | `#a69b8a` |
| `--ink` | `#1f1a16` |
| `--ink-display` | `#5a3410` |
| `--ink-2` | `#3d342c` |
| `--ink-soft` | `#5a5046` |
| `--muted` | `#6b6056` |
| `--faint` | `#857a6d` |
| `--primary` | `#9e1419` |
| `--primary-hover` | `#7f1015` |
| `--primary-ink` | `#fff5f0` |
| `--primary-soft` | `rgba(158, 20, 25, 0.14)` |
| `--ring` | `#c0282d` |
| `--accent` | `#8a5a1a` |
| `--accent-hover` | `#6e4712` |
| `--accent-ink` | `#fffaf0` |
| `--accent-soft` | `rgba(138, 90, 26, 0.14)` |
| `--lens` | `#3d6b00` |
| `--role-techmarine` | `#a3401c` |
| `--antics-bubble` | `#f3e8d3` |
| `--glass-bg` | `rgba(251, 249, 244, 0.72)` |
| `--glass-bg-strong` | `rgba(244, 240, 232, 0.94)` |
| `--glass-bg-pane` | `rgba(244, 240, 232, 0.6)` |
| `--glass-bg-pane-antics` | `rgba(244, 240, 232, 0.94)` |
| `--antics-plate` | `rgba(244, 240, 232, 0.94)` |
| `--glass-edge` | `rgba(90, 52, 16, 0.14)` |
| `--glow-brass` | `rgba(138, 90, 26, 0.18)` |
| `--glow-crimson` | `rgba(158, 20, 25, 0.12)` |
| `--st-accepted` | `#0b6e58` |
| `--st-review` | `#6535b8` |
| `--st-running` | `#3d6b00` |
| `--st-ready` | `#1f5fbf` |
| `--st-waiting` | `#6b6056` |
| `--st-failed` | `#b0264d` |
| `--st-blocked` | `#9a4a10` |
| `--attention` | `#86207a` |
| `--danger` | `#f2a9b8` |
| `--danger-ink` | `#350000` |
| `--btn-danger-hover` | `#e88ea2` |
| `--danger-text` | `#a8233f` |
| `--tone-ok` | `#1d6b55` |
| `--tone-edited` | `#8a5a1a` |
| `--desktop-badge-border` | `#f2a6a6` |
| `--desktop-badge-bg` | `#ffd6d6` |
| `--desktop-badge-ink` | `#6b0a14` |
| `--desktop-lock` | `#b3261e` |
| `--edge` | `#6f6259` |
| `--edge-waiting` | `#8c8072` |
| `--node-bg` | `#fdfbf7` |
| `--term-black` | `#2c2520` |
| `--term-red` | `#b3261e` |
| `--term-green` | `#3d6b00` |
| `--term-yellow` | `#8a5a1a` |
| `--term-blue` | `#1f5fbf` |
| `--term-magenta` | `#86207a` |
| `--term-cyan` | `#0b6e58` |
| `--term-white` | `#5a5046` |
| `--term-bright-black` | `#6b6056` |
| `--term-bright-red` | `#c0282d` |
| `--term-bright-green` | `#4a7a0a` |
| `--term-bright-yellow` | `#966010` |
| `--term-bright-blue` | `#2a6ccf` |
| `--term-bright-magenta` | `#a13a94` |
| `--term-bright-cyan` | `#137a66` |
| `--term-bright-white` | `#3d342c` |
| `--diff-add-bg` | `#e2f4e6` |
| `--diff-add-ink` | `#1c5f34` |
| `--diff-del-bg` | `#fbe4e9` |
| `--diff-del-ink` | `#8a1f3a` |
| `--diff-hunk-bg` | `#ebe5f2` |
| `--diff-gutter-ink` | `#6b6056` |
| `--chamber-spark` | `#ffd27a` |
| `--chamber-spark-glow` | `#ff9b2e` |
| `--chamber-shade` | `#000` |
| `--chamber-stasis-edge` | `#9fc4e0` |
| `--chamber-stasis-ink` | `#cfe6f5` |
| `--shrine-canvas` | `#fff` |

### Own themes (DM-1358)

A person's own theme is four colors (background, text, accent, primary) on a dark or light base. `deriveTheme` (`src/shared/desktop/themeDerivation.ts`) works out every color token the base declares:

- **Surfaces and lines** step from the background as far as the base's own do, in the background's hue. **Text greys** sit as far between background and text as the base's do. Titles (`--ink-display`) take the accent's hue.
- **`--accent`, `--primary` and `--ring`** are the person's colors. The primary button stays light ink on a deep fill, so a pale primary darkens; the danger button keeps the opposite polarity.
- **States, tones, diff tints and terminal colors** start at the base's values.
- A token that misses a contrast pair moves in OKLCH lightness only, no further than it must, and the move is listed. An own theme is held to every pair of sections 5.1–5.5 and 5.7, and to the pairs other checks hold the built-in themes to: the Antics panes and menus (and, on a light base, the text plates) over solid white as well as solid black; `--ink` and `--muted` on menus (`--glass-bg-strong`) where both backdrop glows overlap; `--role-techmarine` on every panel and on each glass tint over those glows, at 4.5:1; `--edge` and `--edge-waiting` on `--bg` and `--desktop-lock` on `--sidebar`, at 3:1.
- A dark base is not held to two kinds of pair in 5.7, as Mechanicus is not. `--antics-plate` stays clear. `--term-black` and `--term-bright-black` keep the base's values instead of reading on `--code-bg`: a CLI also paints them as backgrounds, and lifting both to one grey hides the text on them.
- A color that is the background again, or a background no text can read on, is a fault, and the theme is refused with the failing pair named.

The base values live as data in `src/shared/desktop/baseTokens.ts`, which `theme.contrast.test.ts` holds equal to `styles.css`: a token change edits both, and this doc.

## 4. Collision rules

Hue (h) and lightness (L) are OKLCH. ΔE is the OKLab distance: about 0.02 is just noticeable, and above 0.1 is clearly different. Every state is always shown with its text label (the existing rule in `epic/tones.css`), so color is never the only cue.

### Crimson must not read as failed or danger

Today failed (h 30), danger (h 32) and attention (h 34) all sit on the hood crimson's hue (h 26–29). Four things now separate them:

1. **Hue:** failed and danger move to a signal rose (h 5–7), 20–24° from every crimson.
2. **Lightness:** crimson is deep (L 0.50–0.53); failed is light (L 0.70).
3. **Form:** crimson is a solid fill (buttons) or a 2 px line (focus, selection). Failed is text, a dot, a thin border or a faint tint (10–18%) behind its label (FAILED, REJECTED, "Run failed"); it is never a solid fill.
4. **Polarity:** the primary button is bone text on deep crimson; the danger button is dark text on light rose. Side by side, they never look alike.

| Pair | ΔE | Hue distance |
|---|---|---|
| `--primary` / `--st-failed` | 0.211 | 21° |
| `--primary` / `--danger` | 0.164 | 20° |
| `--primary-hover` / `--danger` | 0.138 | 20° |
| `--ring` / `--st-failed` | 0.113 | 24° |
| `--primary` / `--attention` | 0.294 | 49° |

Rule: no state tone uses crimson, and no brand element uses rose.

### Lens green must not read as accepted

Today accepted is mint (h 157), only 28° from the lens (h 129). Accepted moves to jade `#4cc7a8` (h 173): 44° away, ΔE 0.138, and still 0.138 under simulated deuteranopia. Running also carries the glow ring, and accepted edges are solid. Labels read RUNNING and ACCEPTED.

### Every state stays distinct

| State | Proposed | Hue | Nearest state, ΔE today → proposed | Label |
|---|---|---|---|---|
| accepted | `#4cc7a8` | 173 | waiting 0.157 → running 0.138 | ACCEPTED, COMPLETED |
| review | `#a78bfa` | 294 | ready 0.096 → ready 0.096 | IN REVIEW |
| running | `#84c20a` | 129 | blocked 0.084 → accepted 0.138 | RUNNING, IN PROGRESS |
| ready | `#6aa7ff` | 258 | review 0.096 → review 0.096 | READY, QUEUED |
| waiting | `#9c9284` | grey | blocked 0.114 → blocked 0.134 | WAITING, BACKLOG, PAUSED |
| failed | `#ef6b8f` | 5 | blocked 0.064 → attention 0.096 | FAILED, REJECTED |
| blocked | `#e5793f` | 47 | failed 0.064 → failed 0.113 | BLOCKED, NEEDS RECONCILIATION |
| attention | `#e889d0` | 337 | blocked 0.064 → failed 0.096 | AWAITING CHECKPOINT |

The closest pair improves from 0.064 (failed/blocked) to 0.096 (review/ready, which are unchanged). Review and ready already converge under deuteranopia (ΔE 0.014). They are left alone here because they don't collide with the brand; their labels carry the difference.

## 5. Contrast

**Method.** Ratios use the WCAG 2.x formula and were computed by a script, not estimated:

- Each sRGB channel is linearised: c ≤ 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055)^2.4.
- Luminance L = 0.2126 R + 0.7152 G + 0.0722 B.
- Ratio = (L_light + 0.05) / (L_dark + 0.05).
- Translucent colors are composited over the named surface first.

Values are rounded to two decimals, and bold marks a failing value. The smallest margins in 5.1–5.5 are `--st-waiting` inside its pill (4.66 against 4.5) and `--faint` on `--panel-2` (3.29 against 3).

**Thresholds:** 4.5:1 for body text and state labels; 3:1 for `--faint` (decorative) and for non-text indicators (`--ring`, edges, allowance bars).

`theme.contrast.test.ts` enforces every pair in 5.1–5.5 on both themes, and holds the light ratios in 5.7 to what it computes. The pair list and the math are in `src/shared/desktop/contrast.ts`, which `deriveTheme` shares. The pairs in 5.6 are recommended checks.

### 5.1 Text on surfaces (min 4.5; `--faint` min 3)

Each cell reads today → proposed.

| | `--bg` | `--panel` | `--panel-2` | `--sidebar` |
|---|---|---|---|---|
| `--ink` | 14.95 → 15.00 | 13.66 → 13.69 | 12.72 → 12.75 | 14.12 → 14.18 |
| `--ink-2` | 10.40 → 10.43 | 9.50 → 9.52 | 8.85 → 8.87 | 9.82 → 9.86 |
| `--muted` | 5.22 → 6.09 | 4.77 → 5.55 | **4.45** → 5.17 | 4.94 → 5.76 |
| `--faint` (min 3) | 3.18 → 3.87 | **2.90** → 3.53 | **2.70** → 3.29 | 3.00 → 3.66 |
| `--ink-soft` | 7.17 → 7.20 | 6.56 → 6.57 | 6.11 → 6.12 | 6.78 → 6.80 |
| `--ink-display` | — → 13.41 | — → 12.24 | — → 11.40 | — → 12.68 |
| `--accent` (as text) | 8.35 → 7.68 | 7.63 → 7.00 | 7.11 → 6.52 | 7.89 → 7.26 |


### 5.2 State labels (min 4.5)

The ticket's pair is "on `--panel`". The other two columns are where the labels actually render: on node cards and on the 12% tint inside a pill. Graph cards tint their background 10% with the state color, which is easier than the pill's 12%.

| Token | On `--panel` today → proposed | On `--node-bg` | In its pill (12% tint over `--panel`) |
|---|---|---|---|
| `--st-accepted` | 7.52 → 8.13 | 8.32 | 6.55 |
| `--st-review` | 6.24 → 6.25 | 6.40 | 5.18 |
| `--st-running` | 7.63 → 7.86 | 8.04 | 6.34 |
| `--st-ready` | 6.94 → 6.95 | 7.11 | 5.71 |
| `--st-waiting` | 4.77 → 5.55 | 5.68 | 4.66 (today **4.08**) |
| `--st-failed` | 5.16 → 5.81 | 5.94 | 4.89 (today **4.41**) |
| `--st-blocked` | 5.90 → 5.78 | 5.92 | 4.86 |
| `--attention` | 7.15 → 7.23 | 7.39 | 5.87 |

### 5.3 Text on fills (min 4.5)

| Pair | Today | Proposed |
|---|---|---|
| `--accent-ink` on `--accent` | 8.22 | 7.54 |
| `--danger-ink` on `--danger` | **4.27** | 5.12 |
| `--primary-ink` on `--primary` | — | 5.62 |
| `--primary-ink` on `--primary-hover` | — | 4.91 |
| `--danger-ink` on `--btn-danger-hover` | **3.49** | 6.79 |
| `--ink` on `--primary-soft` over `--sidebar` (active row) | — | 12.33 |
| `--ink` on `--primary-soft` over `--panel` (selection) | — | 11.91 |

### 5.4 Crimson ring, non-text (min 3)

| | `--bg` | `--panel` | `--panel-2` | `--panel-3` | `--sidebar` | `--node-bg` |
|---|---|---|---|---|---|---|
| `--ring` | 4.71 | 4.30 | 4.00 | 3.65 | 4.45 | 4.40 |

### 5.5 Other tones on `--panel` (min 4.5)

| Pair | Proposed |
|---|---|
| `--tone-edited` on `--panel` | 9.31 |
| `--tone-ok` on `--panel` | 10.00 |
| `--accent` on `--accent-soft` over `--panel` (search hit) | 5.49 |
| `--lens` on `--sidebar` | 8.14 |
| `--accent-hover` on `--panel` (link under the pointer) | 9.31 |
| `--ink` on `--panel-3` (allowance reset) | 11.63 |
| `--tone-ok` on `--panel-3` (allowance bar, min 3) | 8.49 |
| `--accent` on `--panel-3` (allowance bar, min 3) | 5.95 |

### 5.6 Recommended checks

| Pair | Min | Proposed | Note |
|---|---|---|---|
| `--edge` on `--bg` | 3 | 4.75 | Solid accepted edge |
| `--edge-waiting` on `--bg` | 3 | 3.10 | Dashed; the dash carries the meaning too |
| `--ink` on `--code-bg` | 4.5 | 15.58 | |
| `--muted` on `--panel-3` | 4.5 | 4.72 | |
| `--faint` on `--code-bg` | 4.5 | **4.02** (fails) | Input placeholder: `--faint` used as text (see section 6) |
| `--faint` in its pill | 4.5 | **3.13** (fails) | `.pill-later_sprint` label: `--faint` used as text (see section 6) |

### 5.7 Light theme

The light values of section 3 measured by the same method, as the guard computes them. The first five tables are the pairs of 5.1–5.5; the others cover text the light theme repaints. `--black-art` stands for solid black, the darkest the Antics art can be behind a pane; the gradient rows sit where both glows overlap at full strength.

**5.1 Text on surfaces**

| Pair | Min | Light |
|---|---|---|
| `--ink` on `--bg` | 4.5 | 15.17 |
| `--ink` on `--panel` | 4.5 | 16.39 |
| `--ink` on `--panel-2` | 4.5 | 14.78 |
| `--ink` on `--sidebar` | 4.5 | 13.88 |
| `--ink-2` on `--bg` | 4.5 | 10.70 |
| `--ink-2` on `--panel` | 4.5 | 11.56 |
| `--ink-2` on `--panel-2` | 4.5 | 10.43 |
| `--ink-2` on `--sidebar` | 4.5 | 9.79 |
| `--muted` on `--bg` | 4.5 | 5.38 |
| `--muted` on `--panel` | 4.5 | 5.81 |
| `--muted` on `--panel-2` | 4.5 | 5.24 |
| `--muted` on `--sidebar` | 4.5 | 4.92 |
| `--ink-soft` on `--bg` | 4.5 | 6.92 |
| `--ink-soft` on `--panel` | 4.5 | 7.47 |
| `--ink-soft` on `--panel-2` | 4.5 | 6.74 |
| `--ink-soft` on `--sidebar` | 4.5 | 6.33 |
| `--ink-display` on `--bg` | 4.5 | 9.56 |
| `--ink-display` on `--panel` | 4.5 | 10.32 |
| `--ink-display` on `--panel-2` | 4.5 | 9.31 |
| `--ink-display` on `--sidebar` | 4.5 | 8.74 |
| `--accent` on `--bg` | 4.5 | 5.19 |
| `--accent` on `--panel` | 4.5 | 5.61 |
| `--accent` on `--panel-2` | 4.5 | 5.06 |
| `--accent` on `--sidebar` | 4.5 | 4.75 |
| `--faint` on `--bg` | 3 | 3.69 |
| `--faint` on `--panel` | 3 | 3.99 |
| `--faint` on `--panel-2` | 3 | 3.60 |
| `--faint` on `--sidebar` | 3 | 3.38 |

**5.2 State labels**

| Pair | Min | Light |
|---|---|---|
| `--st-accepted` on `--panel` | 4.5 | 5.90 |
| `--st-accepted` on `--node-bg` | 4.5 | 6.00 |
| `--st-accepted` in its 12% tint over `--panel` | 4.5 | 4.96 |
| `--st-review` on `--panel` | 4.5 | 7.25 |
| `--st-review` on `--node-bg` | 4.5 | 7.38 |
| `--st-review` in its 12% tint over `--panel` | 4.5 | 5.99 |
| `--st-running` on `--panel` | 4.5 | 6.05 |
| `--st-running` on `--node-bg` | 4.5 | 6.15 |
| `--st-running` in its 12% tint over `--panel` | 4.5 | 5.10 |
| `--st-ready` on `--panel` | 4.5 | 5.79 |
| `--st-ready` on `--node-bg` | 4.5 | 5.89 |
| `--st-ready` in its 12% tint over `--panel` | 4.5 | 4.87 |
| `--st-waiting` on `--panel` | 4.5 | 5.81 |
| `--st-waiting` on `--node-bg` | 4.5 | 5.92 |
| `--st-waiting` in its 12% tint over `--panel` | 4.5 | 4.94 |
| `--st-failed` on `--panel` | 4.5 | 6.18 |
| `--st-failed` on `--node-bg` | 4.5 | 6.29 |
| `--st-failed` in its 12% tint over `--panel` | 4.5 | 5.10 |
| `--st-blocked` on `--panel` | 4.5 | 5.94 |
| `--st-blocked` on `--node-bg` | 4.5 | 6.05 |
| `--st-blocked` in its 12% tint over `--panel` | 4.5 | 4.99 |
| `--attention` on `--panel` | 4.5 | 7.98 |
| `--attention` on `--node-bg` | 4.5 | 8.12 |
| `--attention` in its 12% tint over `--panel` | 4.5 | 6.51 |

**5.3 Text on fills**

| Pair | Min | Light |
|---|---|---|
| `--accent-ink` on `--accent` | 4.5 | 5.67 |
| `--danger-ink` on `--danger` | 4.5 | 9.68 |
| `--primary-ink` on `--primary` | 4.5 | 7.62 |
| `--primary-ink` on `--primary-hover` | 4.5 | 9.85 |
| `--danger-ink` on `--btn-danger-hover` | 4.5 | 7.66 |
| `--ink` on `--primary-soft` over `--sidebar` | 4.5 | 10.90 |
| `--ink` on `--primary-soft` over `--panel` | 4.5 | 12.74 |

**5.4 Crimson ring, non-text**

| Pair | Min | Light |
|---|---|---|
| `--ring` on `--bg` | 3 | 5.16 |
| `--ring` on `--panel` | 3 | 5.57 |
| `--ring` on `--panel-2` | 3 | 5.02 |
| `--ring` on `--panel-3` | 3 | 4.55 |
| `--ring` on `--sidebar` | 3 | 4.72 |
| `--ring` on `--node-bg` | 3 | 5.67 |

**5.5 Other tones**

| Pair | Min | Light |
|---|---|---|
| `--tone-edited` on `--panel` | 4.5 | 5.61 |
| `--tone-ok` on `--panel` | 4.5 | 6.07 |
| `--accent` on `--accent-soft` over `--panel` | 4.5 | 4.63 |
| `--lens` on `--sidebar` | 4.5 | 5.12 |
| `--accent-hover` on `--panel` | 4.5 | 7.76 |
| `--ink` on `--panel-3` | 4.5 | 13.38 |
| `--tone-ok` on `--panel-3` | 3 | 4.96 |
| `--accent` on `--panel-3` | 3 | 4.58 |

**Diff view**

| Pair | Min | Light |
|---|---|---|
| `--ink` on `--diff-add-bg` | 4.5 | 15.04 |
| `--ink` on `--diff-del-bg` | 4.5 | 14.27 |
| `--ink` on `--diff-hunk-bg` | 4.5 | 13.98 |
| `--ink` on `--code-bg` | 4.5 | 16.13 |
| `--diff-gutter-ink` on `--diff-add-bg` | 4.5 | 5.34 |
| `--diff-gutter-ink` on `--diff-del-bg` | 4.5 | 5.06 |
| `--diff-gutter-ink` on `--diff-hunk-bg` | 4.5 | 4.96 |
| `--diff-gutter-ink` on `--code-bg` | 4.5 | 5.72 |
| `--diff-add-ink` on `--diff-add-bg` | 4.5 | 6.70 |
| `--diff-del-ink` on `--diff-del-bg` | 4.5 | 7.43 |

**Danger text**

| Pair | Min | Light |
|---|---|---|
| `--danger-text` on `--bg` | 4.5 | 6.21 |
| `--danger-text` on `--panel` | 4.5 | 6.70 |
| `--danger-text` on `--panel-2` | 4.5 | 6.05 |
| `--danger-text` on `--sidebar` | 4.5 | 5.68 |

**Antics panes, menus, text plates and bubble**

| Pair | Min | Light |
|---|---|---|
| `--ink` on `--glass-bg-pane-antics` over `--black-art` | 4.5 | 13.30 |
| `--muted` on `--glass-bg-pane-antics` over `--black-art` | 4.5 | 4.72 |
| `--accent` on `--glass-bg-pane-antics` over `--black-art` | 4.5 | 4.55 |
| `--ink` on `--glass-bg-strong` over `--black-art` | 4.5 | 13.30 |
| `--muted` on `--glass-bg-strong` over `--black-art` | 4.5 | 4.72 |
| `--accent` on `--glass-bg-strong` over `--black-art` | 4.5 | 4.55 |
| `--ink` on `--antics-plate` over `--black-art` | 4.5 | 13.30 |
| `--ink-2` on `--antics-plate` over `--black-art` | 4.5 | 9.38 |
| `--muted` on `--antics-plate` over `--black-art` | 4.5 | 4.72 |
| `--accent` on `--antics-plate` over `--black-art` | 4.5 | 4.55 |
| `--danger-text` on `--antics-plate` over `--black-art` | 4.5 | 5.44 |
| `--st-failed` on `--antics-plate` over `--black-art` | 4.5 | 5.01 |
| `--ink` on `--antics-bubble` | 4.5 | 14.20 |
| `--muted` on `--antics-bubble` | 4.5 | 5.04 |

**Glass over the gradient backdrop**

| Pair | Min | Light |
|---|---|---|
| `--ink` on `--glass-bg` over `--glow-brass` over `--glow-crimson` over `--bg` | 4.5 | 14.35 |
| `--muted` on `--glass-bg` over `--glow-brass` over `--glow-crimson` over `--bg` | 4.5 | 5.09 |
| `--ink` on `--glass-bg-pane` over `--glow-brass` over `--glow-crimson` over `--bg` | 4.5 | 12.88 |
| `--muted` on `--glass-bg-pane` over `--glow-brass` over `--glow-crimson` over `--bg` | 4.5 | 4.57 |

**Chat terminals**

| Pair | Min | Light |
|---|---|---|
| `--term-black` on `--code-bg` | 4.5 | 14.10 |
| `--term-red` on `--code-bg` | 4.5 | 6.11 |
| `--term-green` on `--code-bg` | 4.5 | 5.95 |
| `--term-yellow` on `--code-bg` | 4.5 | 5.52 |
| `--term-blue` on `--code-bg` | 4.5 | 5.70 |
| `--term-magenta` on `--code-bg` | 4.5 | 7.85 |
| `--term-cyan` on `--code-bg` | 4.5 | 5.80 |
| `--term-white` on `--code-bg` | 4.5 | 7.35 |
| `--term-bright-black` on `--code-bg` | 4.5 | 5.72 |
| `--term-bright-red` on `--code-bg` | 4.5 | 5.48 |
| `--term-bright-green` on `--code-bg` | 4.5 | 4.81 |
| `--term-bright-yellow` on `--code-bg` | 4.5 | 4.94 |
| `--term-bright-blue` on `--code-bg` | 4.5 | 4.74 |
| `--term-bright-magenta` on `--code-bg` | 4.5 | 5.53 |
| `--term-bright-cyan` on `--code-bg` | 4.5 | 4.91 |
| `--term-bright-white` on `--code-bg` | 4.5 | 11.38 |

## 6. Notes for DM-6, DM-7 and DM-8

- **DM-6:** change values and add the new tokens: `--primary`, `--primary-hover`, `--primary-ink`, `--primary-soft`, `--ring`, `--ink-display` and `--lens`, plus the DM-3 tokens. With the names above, nothing turns crimson yet: every existing rule keeps its role, and brass text stays readable.
- **Move to `--primary` / `--primary-hover` / `--primary-ink`:** `.btn-primary` and its hover, `.update-banner-restart`, `.step.is-active .step-dot`.
- **Move to `--ring`:** `:focus-visible`, `.input:focus-visible`, `.pg .react-flow__node:focus-visible`, `.pg-card.is-active`, the selected edge and `--xy-edge-stroke-selected` / `--xy-connectionline-stroke` in `graph/graph.css`, and the selected tab underline in `ticket/ticket.css`.
- **Move to `--primary-soft`:** `::selection`; DM-7 adds the active sidebar row (fill plus a `--ring` bar).
- **Stay on `--accent` (brass):** every text use (links, `.tone-warn`, `.badge-draft`, `.inline-warning`, `.footer-warning`, `.result-snippet mark`, `.pg-sprint-heading`, `.ew-link`, `.ew-tone-new`, Markdown links and inline code, and the others).
- **`--faint` used as text:** `.input::placeholder` and `.pill-later_sprint` should use `--muted`. The later-sprint pill keeps its dashed border to stay distinct from waiting.
- **Errors:** `.form-error`, `.tone-error` and `.snippet-error` use `--attention` today. They should use `--st-failed`, as `.is-error`, `.tp-error` and `.ew-notice-error` already do, which leaves orchid for "needs a person".
- **Optional:** `RUN_STATE_TONES.awaiting_checkpoint` in `graph/ticketStates.ts` maps to the failed tone in the run bar, while the sidebar uses attention for the same state. An `attention` tone would make the two match.
- `--bg-canvas` is defined but unused.

## 7. Decisions to confirm

1. **Token names.** Crimson gets a new `--primary` family, and `--accent` stays brass, so nothing regresses between DM-6 and DM-7. *Alternative:* make `--accent` crimson and add `--brass`. That means re-pointing about 20 text uses, which render crimson at about 3:1 until DM-7 and DM-8 land.
2. **Running is lens green**, and accepted moves from mint to jade to make room. *Alternative:* running stays brass and the lens is only the brand glow.
3. **Failed and danger become a signal rose** (`#ef6b8f`, `#e5547c`), pinker than today's coral, 20–24° from crimson. *Alternative:* the redder `#f0647a` (13° from crimson).
4. **The danger button is a light rose fill with dark text**, the opposite polarity of the crimson primary button. *Alternative:* an outlined danger button (rose border and text on a faint rose tint), the style `.ew .btn-danger` already uses in the epic workspace; that change belongs to DM-7.
5. **Awaiting checkpoint (`--attention`) becomes orchid** `#e889d0`, so "needs a person" stands apart from failed. *Alternative:* keep salmon, which sits on the crimson hue.
6. **Two crimsons:** the deep hood tone `#b51a1f` for fills (hover brightens to `#c51e21`), and the lit rim `#ea4134` for the focus ring and other lines, so they meet 3:1.
7. **Surfaces take the gunmetal hue** (a subtle warm shift, contrast unchanged). *Alternative:* keep today's surfaces exactly.
8. **The app is no longer dark-only.** `:root[data-theme='light']` in `styles.css` is a second full token set (section 3, "Light theme"), held to the same 5.1–5.5 pairs by `theme.contrast.test.ts`. Mechanicus stays the default. Only the Antics art and the Shrine and Cult chamber scene tokens keep one value in both themes.
