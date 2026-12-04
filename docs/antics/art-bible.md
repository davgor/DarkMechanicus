# Antics art bible

The rules every Antics asset follows: the chibi dooders who act out a chat's agents and the scene they play in behind the
glass of folder GUI chats and the epic Agent tab. Sprint 6 art tickets (DM-1074 to DM-1079, DM-1115) follow it, and
`scripts/antics/check-atlas.mjs` enforces its numbers. Art is made at development time only, through the person's
signed-in Codex built-in ImageGen driven by `scripts/antics/imagegen.mjs` (proven in
[the ImageGen probe](../reports/antics-imagegen-probe.md)); the app never generates images. Jokes and designs are
original parody in the app's Mechanicus theme: no Games Workshop logos, artwork, chapter symbols or quoted text.

## One identity per role

Each role has exactly one look, app-wide. Where ImageGen art of a role already ships, it is reused and not regenerated.
The Cults epic reached `main` first (S6 entry n4) with the mascot's `type` and `salute`, the Magos atlas set and the
chamber assets, so Antics reuses them.

| Role | Who | Identity master | Source |
| --- | --- | --- | --- |
| Acolyte | workers | `build/mechanicus-cute-master.png` | the existing mascot, unchanged (sha256 `7d30eed5e3e9…`) |
| Magos | orchestrator lead | `src/renderer/src/assets/magos/idle.png` | the canonical Cults Magos (DM-661), reused (sha256 `d039eadc75f2…`) |
| Lexmechanic | planner lead | `build/antics/lexmechanic-master.png` | generated here |
| Inquisitor | reviewers | `build/antics/inquisitor-master.png` | generated here |
| Servitor | helpers and scouts | `build/antics/servitor-master.png` | generated here |
| Techmarine | `recover_tooling` repair lead; visitor in its caller's scene | `build/antics/techmarine-master.png` | generated here |
| Artis | modelling lead (`3d-art` tickets and its own chats) | `build/antics/artis-master.png` | generated here (DM-1198) |

No Acolyte or Magos master is generated. The Magos's identity spec is the canonical one in
[docs/mascot-sprites.md](../mascot-sprites.md#canonical-magos-and-identity-spec): every new Magos atlas attaches
`magos/idle.png` first and the mascot master second and repeats that spec word for word.

## Style rules (from the mascot)

Read from `build/mechanicus-cute-master.png` and `src/renderer/src/assets/mascot/*.png`.

- **Proportions:** chibi. The head (or hood, hat or helm) is about half the figure's height; the body is short and
  stubby, with small gloved hands and small boots. A figure stands about 360–420 px tall in a 512 px atlas cell.
- **Outline:** one bold, even, dark-brown (not black) outline around the silhouette and every major shape, thinner
  inner lines for folds and trim.
- **Palette:** Mechanicus crimson (`#b51a1f` range) cloth, ivory step-pattern trim (`#efe2c4` range), polished brass
  (`#d69b4a` range), gunmetal and charcoal metal, dark leather. Each persona adds its own key colour (below); none
  replaces the brass and outline that tie the cast together.
- **Shading:** soft painterly cel shading, warm highlight from the top left, a darker core shadow on the lower right,
  no hard black shadows and no cast ground shadow (the background is fully transparent).
- **Lens glow:** round lenses in brass rims with a soft inner glow, a bright core and one or two white specular dots.
  Green (`--lens` `#84c20a` family) is the Mechanicus default; a persona's lens colour is part of its identity.
- **Mood:** cute and readable at 64 px. The Techmarine is the exception: stern and serious, never comedic.

## Identity sections

Each persona must read apart from the others and from the mascot at 64 px; the key silhouette feature below is what
does it. The masters were inspected beside the mascot master at full size and at 64 px (`?state=masters` in the
preview).

### Acolyte (workers): the existing mascot, unchanged

Master `build/mechanicus-cute-master.png`; atlases `src/renderer/src/assets/mascot/` (idle, walk, run, jump, climb,
stumble, drill, type, salute). Big red hood with an ivory step border, one green and one gold lens, grilled respirator
with segmented tubes, brass skull-cog clasp, red robe with ivory hem. Its art is never redrawn or edited. DM-1076 adds
only `wave`, generated from the mascot master.

### Magos (orchestrator lead): the Cults Magos

Silhouette: a tall pointed crimson hood with ivory step trim and a gold piping line, and a tall brass cog-headed staff
held upright: the staff is the 64 px tell. Dark faceplate with two large and two small green lenses and a vox-grille,
mechadendrites curling behind, crimson robe with ivory tabard. Larger and more senior than the mascot. The Cults atlases
face left (into the chamber); new Antics Magos atlases face right like every other new atlas.

### Lexmechanic (planner lead)

Silhouette: a flat-topped teal-green scholar's cowl with a brass scroll rack on the back whose three parchment rolls
stand above the head. Colours: deep teal-green robe with ivory step trim and brass piping; three stacked amber reading
lenses over one eye and a green lens on the other. Props: an open blank ledger held in both hands and a brass
quill-tipped mechadendrite over the shoulder. Studious and slightly fussy. It is the only teal figure in the cast.

### Inquisitor (reviewers)

Silhouette: a very wide flat-brimmed black hat, wider than the body, with a crimson band. Colours: charcoal-black
greatcoat with a high collar, crimson sash, silver buttons and trim; two narrow glowing red lenses over a brass
rebreather. Props: a large brass magnifying glass raised in one hand, and a plain silver pendant with no symbol.
Suspicious scrutiny, still chibi. It is the only black figure in the cast and the only one with red lenses.

### Servitor (helpers and scouts)

Silhouette: no hood and no robe; a round bald riveted metal head with one big cyan lens, a squat barrel body and a
boxy cargo pack with an antenna tipped by a cyan light. Colours: gunmetal, olive drab and yellow-and-black hazard
stripes, cyan glow, a little brass. Props: one small hand and one brass clamp arm, chunky olive boots. Eager and a bit
dim. It is the only figure with cyan lenses and an uncovered round head.

### Techmarine (repair lead)

Direction from the person: "Serious dooder, lean into the marine side." Silhouette: bulky power armour in chibi
proportions, with huge rounded pauldrons and a brass-and-gunmetal servo-arm with a three-fingered claw rising from
the backpack over one shoulder; the arm is the 64 px tell. Colours: deep Mars-red plate with polished brass trim and
gunmetal joints, an enclosed helm with two round green lenses under a stern brow and a grilled muzzle. Props: a heavy
brass wrench in one gauntlet, a gunmetal backpack generator with two vents. Upright, squared stance; never comedic, no
skull, no chapter badge, no emblem. Its armour red is a plate red (`#b0201c` range with brass), darker and flatter than
the mascot's cloth red; the UI token `--role-techmarine` (DM-1110) is taken from this master.

### Artis (modelling lead)

A sculptor tech-priest of the Forge. Silhouette: a tall rounded deep-violet hood with ivory step trim and a brass rim,
and two jointed brass sculpting mechadendrites on short ribbed hoses, spread wide from the sides like a pair of raised
elbowed arms, one ending in a brass calliper and one in a wire sculpting loop. The 64 px tell is the bright
violet-white faceted wireframe sphere cupped in both hands at chest height, a glowing model with the two arms aimed at
it; at 64 px it reads as a lavender glow at chest centre, and the arms are a secondary, thinner tell. Colours: deep
violet (amethyst, about hue 300) robe and hood with ivory step-pattern trim and brass piping, gunmetal faceplate with a
vox-grille, one large round violet lens in a brass rim and a small brass projector lens on a bracket at the
faceplate's brow, under the hood rim, glowing violet; a leather belt with a brass buckle, a hanging set of sculpting
tools and a leather pouch; gunmetal boots with brass soles like the mascot's. Calm, focused, quietly delighted at its
work. It is the only violet figure in the cast and the only one with violet lenses. The UI token `--role-artis`
(`#dc78ec`) is the lit violet of the wireframe glow, the lightest form of the cloth hue that keeps chip text at 4.5:1.

## Action table

Action names are DM-1080's (`src/renderer/src/antics/engine/types.ts`): the six motions `idle`, `walk`, `run`, `jump`,
`climb`, `stumble`; the station actions `type`, `inspect`, `carry`, `drill`, `repair`; and the free actions `wave`,
`herd`, `salute`. Each action names one atlas in the role's folder, `src/renderer/src/assets/antics/<role>/atlas.json`
(the Acolyte's folder is `src/renderer/src/assets/mascot/`). `check-atlas.mjs --role <role>` and
`src/renderer/src/antics/atlases.test.ts` hold every folder to its row.

| Role | Required atlases |
| --- | --- |
| Magos, Lexmechanic | idle, walk, run, jump, climb, stumble, herd |
| Acolyte | idle, walk, run, jump, climb, stumble, drill, type, salute, wave |
| Inquisitor | idle, walk, run, jump, climb, stumble, type, inspect, wave |
| Servitor | idle, walk, run, jump, climb, stumble, type, carry, wave |
| Techmarine | idle, walk, run, jump, climb, stumble, repair, herd, salute |

A role performs only the actions in its row: behaviours send `drill` only to Acolytes, `inspect` only to Inquisitors,
`carry` only to Servitors and `repair` only to the Techmarine; `type` goes to Acolytes, Inquisitors and Servitors;
`herd` to the lead; `wave` to anyone in its row waiting on the lead; `salute` to an Acolyte or the Techmarine.

### Playback and facing per action

New art faces **right** (side or three-quarter view) unless the row says front; the engine mirrors it for left. An
atlas's `facing` string starts with `left`, `right` or `center` (front). The reused Cults Magos atlases say `left`, so
the renderer (DM-1083) must mirror per action from that string, not per sheet.

| Action | Playback | Frame driver | Facing | Notes |
| --- | --- | --- | --- | --- |
| idle | loop, about 6 fps | time | center | small fidgets |
| walk | loop, about 10 fps | time | right | alternating steps |
| run | loop, about 14 fps | time | right | |
| jump | once | leg progress (`frameForMotion`) | center or right | crouch to landing |
| climb | loop, about 8 fps | time | center (back to the viewer allowed) | alternating grips |
| stumble | once | stumble progress | center | fall and recover; the Techmarine braces or drops to one knee instead of falling |
| type | loop, about 8 fps | time | right | at a chest-high cogitator in front |
| inspect | loop, about 6 fps | time | right | the Inquisitor peers through its magnifying glass at a console or crate |
| carry | once, about 8 fps | time | right | the Servitor lifts a crate onto its cargo pack (pick-up); the engine plays it reversed for a drop |
| drill | loop, about 4 fps | time | right | the mascot's existing drill |
| repair | loop, about 8 fps | time | right | the Techmarine works a machine with wrench and servo-arm, sparks |
| wave | loop, about 8 fps | time | center | an open palm raised clearly above the head and waved side to side, never a hand near the face |
| herd | loop, about 8 fps | time | right | commanding the horde: pointing, beckoning, a stern gesture; the Techmarine's is a stern command with the servo-arm raised |
| salute | once, about 10 fps | time | center | |

### Reuse decisions

- **Acolyte `type` and `salute`**: the mascot's existing atlases. **`wave`** is new art (DM-1076), not `salute`:
  `salute` marks a delivered fix and `wave` asks the lead for approval, and the engine shows both. DM-1072's probe wave
  read as a hand near the face, so the wave prompt asks for the open palm above the head (table above).
- **Magos `idle` and `herd`** reuse the Cults atlases: `idle` is `../../magos/idle.png` and `herd` is
  `../../magos/speak.png` (a gesturing, commanding loop), both `facing: "left; …"`. An atlas `image` may name a sheet in
  a sibling asset folder this way; the checker and the preview resolve it against the folder. The Cults `order_one`,
  `order_all` and `summon` are once-only staff gestures for the chamber and are not used by Antics. The Cults Magos
  has **no motion poses**, so DM-1074 generates the Magos `walk`, `run`, `jump`, `climb` and `stumble`.
- **`inspect` and `carry`** have no art anywhere; DM-1077 (Inquisitor) and DM-1078 (Servitor) generate them.
- **`herd`** for the Lexmechanic and the Techmarine is new art.

## Atlas contract

The mascot's contract (docs/mascot-sprites.md): a 1536×1024 8-bit RGBA PNG of 3 columns × 2 rows of 512×512 cells,
row-major frames, one full figure per cell, explicit frame rectangles, a per-frame `footAnchor` with an action-level
fallback, optional `renderScale`, and an `atlas.json` with the schema of `src/renderer/src/assets/mascot/atlas.json`.
`check-atlas.mjs <dir> [--role <role>]` enforces these numbers; they are fixed (revision 19) and are not loosened:

- each sheet carries a C2PA manifest (`caBX` chunk). ImageGen writes it and an edited or re-encoded file loses it,
  so "no hand-painted edits" is checkable. For display-size art (below) the manifest is checked on the archived
  original, not on the committed copy;
- every cell's four corner pixels have alpha ≤ 2;
- each frame's alpha > 16 bounds stay at least 4 px inside its cell on every side (the failure names the frame and
  the side);
- each frame's foot anchor `y` is within 2 px of the frame's lowest alpha > 128 row, and its `x` lies inside the cell;
- with `--role`, every action in the role's row exists.

With these numbers all ten mascot atlases (the nine shipped before Antics, unchanged, and DM-1076's `wave`) and all
seven Cults Magos atlases pass.

### Display-size art and the originals archive (DM-1174)

The person's decision of 2026-11-29: the repository holds **display-size copies** of the Antics art, and the
**full-size ImageGen originals, with their C2PA manifests,** live in
[`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip)
on the `antics-art-originals-s6` prerelease (never Latest). [art-originals.md](art-originals.md) records the archive
(sha256 `bb09a9cd8cd56b292350c23afb920fe26875414b014607de7129c526cce18e38`), the scope, the recipe and the bytes.

- **Scope:** every PNG under `src/renderer/src/assets/antics/**` and the mascot's `wave.png`. Out of scope by decision:
  the mascot's other atlases and the Cults atlases under `assets/magos/` (already on `main`; shrinking them saves nothing
  there and would rewrite shipped art), and the identity masters in `build/antics/`, which stay as committed.
- **Recipe:** `scripts/antics/downscale.mjs`, `antics-box-premultiplied@1`: an integer box filter over premultiplied
  alpha with fixed rounding and a fixed PNG encoder, so the original's sha256 plus the recipe reproduce the committed
  sha256. Atlas cells, frames and foot anchors are divided exactly by the factor; `renderScale` is unchanged, so the
  CSS size is too.
- **Factors:** actors 2× (256 px cells: the largest dooder is 120 CSS px per cell at 1920×1080, 180 device px at
  150 % DPI, so 4×'s 128 px cells would look soft); scene layers per layer, each kept at its largest display size at
  150 % DPI (recorded in `src/renderer/src/assets/antics/downscale.json`).
- **Checks:** `check-atlas.mjs <folder> --originals <zip>` verifies C2PA, the provenance sha256 and the recipe on every
  original and runs the geometric rules above on the originals; without `--originals` it checks the committed sizes,
  schema and manifest and says the originals were not checked.
- **History:** the full-size blobs stay in the sprint branch's history; the sprint lands on `main` as one squash
  commit, so `main` never receives them.

**Recorded exemption: the mascot's `drill.png`.** Its six anchors were measured on the drill's faint contact edge
(DM-487) and sit 3–5 px below the lowest alpha > 128 row (frames 1, 2, 4 and 6 are 4, 3, 4 and 5 px off). The art is
not changed. The checker holds this exact sheet (by sha256) to the 5 px it measures; any other sheet, including a
changed drill, gets 2 px.

### ImageGen quirks the contract absorbs

Seen in DM-1072 and here: ImageGen never writes alpha 255 (subjects peak at 253–254), so solid means alpha > 128;
edits leave faint haze (alpha 1–4) in the margins, so corners allow alpha ≤ 2 and bounds count alpha > 16; and
requested margins are not honoured exactly (60 px asked, 37 px got), so prompts ask for at least 40 px to clear the
4 px rule. The built-in tool returns 1254×1254 for a square request and 1536×1024 for a 3:2 one.

## Scene style and luminance limit

The scene (DM-1079, `src/renderer/src/assets/antics/scene/`, provenance in [sprites-scene.md](sprites-scene.md), originals in [art-originals.md](art-originals.md)) is a
side-view Mechanicus workshop in the mascot's painted style, sitting behind the chat's glass: a `backdrop.png` far wall
(opaque, 1536×1024, painted floor band from y 864, laid out with CSS `cover` anchored at the bottom; up to 1.5×
upscaling is accepted, so it covers windows up to about 2300×1530) and separate true-alpha prop sprites the scene map
(DM-1082) places as real surfaces: cogitator consoles with flat tops to stand on, platforms, a ladder, a door, crates,
a cargo hopper, a servo-skull, cogs and incense. Nothing interactive is painted into the backdrop. Joke signs are
original and short ("PRAISE THE OMNISSIAH THEN FILE A TICKET", "NO NECRONS PAST THIS POINT", "TRIED TURNING IT OFF AND
ON AGAIN? RITE 7") and poke at Necrons: a "LOST & FOUND" crate holding a sad ray-gun, a "DO NOT WAKE" sign on a
sarcophagus-shaped tea urn, "NECRON TOMB TOURS - NOW 60 MILLION YEARS LATE". No characters in the scene art; dooders
are sprites. `check-atlas.mjs <dir> --scene` (or `--max-luminance`, which implies `--scene`) checks a scene folder (no
`atlas.json`): every original carries C2PA (`--originals`); a `backdrop*.png` may be opaque; every other PNG is a prop
and needs true alpha (corner alpha ≤ 2); every display-size layer holds its largest display size at 150 % DPI; and every
layer passes the blurred-display rule below. `--max-luminance` prints each layer's brightest blurred colour and the
lightest pane alpha it allows.

**Stations the map needs.** The scene supplies at least three cogitators that allow `type` (and `inspect`), at least
one cogitator that allows `repair` (`cogitator-c`, the broken console with its hatch open), and a reachable `carry`
pair: a pick-up (`crate-stack`) and a drop (`cargo-hopper`) on surfaces a Servitor can walk between. Spacing, from the
DM-1081 review (the idle step-aside lands 24–40 px beside a station, and a station within about 32 px of a surface end
is clamped): **every two stations are at least 80 px apart, and every station is at least 80 px from both ends of its
surface**, at every window size the map supports. The engine fixture (`antics/engine/fixtureScene.ts`) follows this,
and `sceneMap.test.ts` holds `scene.json` to it.

**The scene map (DM-1082).** `src/renderer/src/assets/antics/scene/scene.json`, loaded and validated (zod) by
`src/renderer/src/antics/sceneMap.ts`, places every prop and names the engine surfaces it provides: the platforms'
decks, the ladders (each draws the one `ladder.png`, stretched from the floor to just above its deck), the stations
with their use-points and allowed actions, the door and the herd spot. Nothing in it is an image pixel: each image's
aspect ratio and alpha > 16 box are fractions of its own size, and lengths are scene units (`stage height / 900`,
capped at `stage width / 1000`), so a downscale of the art keeps the file valid. `layoutScene(map, stage)` lays it out
for one stage rectangle (the window right of the 272 px sidebar in a folder chat) and drops, never squeezes, a prop
that leaves the stage, overlaps another or crowds a station, with everything that depends on it. A new or redrawn prop
updates its `art` entry; `sceneMap.test.ts` measures every PNG against it.

**The blurred-display rule (revision 24).** While Antics is on, the transcript pane is tinted `--glass-bg-pane-antics`,
`rgba(21, 18, 17, a)` (`--bg` at alpha `a`), and the panes blur what is under them by `--glass-blur-antics` (4 px, the
revision 19 cap). Text in the pane must keep WCAG 4.5:1 for `--ink` and `--muted` (`#9c9284`, the quietest text) over
what the pane actually shows. Each layer of the contrast set (every scene layer, every actor sheet any role's
`atlas.json` names, including the full-size mascot clips and the Cults Magos's `idle`/`speak` that `downscale.json`
does not list, and the bubble fill) is judged as displayed:

1. at its largest display size, so the 4 px CSS blur is `4 × image width / CSS width` image pixels. The largest size is
   real because the scene unit stops at **1.2 px** (`MAX_STAGE_HEIGHT` 1080 / `designHeight` 900, `sceneMap.ts`, DM-1087):
   a taller window keeps the 1920x1080 scene (actor cells 120 CSS px) instead of growing it, so no layer is drawn above
   its committed size or with less relative blur than the proof covers. Without the cap a 2560x1440 window drew the
   Lexmechanic's `herd` at `--muted` 4.41:1 under the 0.86 tint;
2. a prop or actor is first composited over the ground under it, the blurred backdrop's brightest colour;
3. blurred with the CSS Gaussian (the Filter Effects three-box approximation);
4. seen through the scrim (if the stage adds one) and the pane tint, `C = a · --bg + (1 − a) · P` in sRGB.

The bound is the **maximum** over every pixel of every layer (a worst case, never a percentile): for every blurred
colour `P`, `(L(--ink) + 0.05) / (L(C) + 0.05) ≥ 4.5` and the same for `--muted`, which binds. The math is one
function, `blurredDisplay` in `scripts/antics/contrast.mjs`; `check-atlas.mjs --scene` and `--contrast-set` use it and
DM-1087's `sceneContrast.test.ts` imports it. The tokens are read from `src/renderer/src/styles.css` each run; a pane
tint that is not `--bg` is refused.

**Choosing `a`.** DM-1079 first took the brightest unblurred pixel: ImageGen paints pure-white specular dots on props
and actors, and white needed `a = 0.89`. A lone dot is a few pixels; the pane's blur spreads it into its dark
surroundings, so it no longer sets the tint, while a solid bright area wider than the blur still does
(`check-atlas.test.mjs` holds both cases). Under the blurred-display rule the lightest two-decimal alpha the whole set
passes is **0.86** (`node scripts/antics/check-atlas.mjs --contrast-set`; the binding layer is the Lexmechanic's `herd`
at `--muted` 4.50:1, the scene alone would allow 0.81), so `--glass-bg-pane-antics` is `rgba(21, 18, 17, 0.86)`.
`check-atlas.test.mjs` holds the token to the lightest passing alpha; DM-1087's `sceneContrast.test.ts` proves every
text-bearing glass tint an Antics surface paints (`styles.css` `[data-backdrop='antics']`: `--glass-bg` and
`--glass-bg-pane` become this tint, `--glass-bg-strong` stays 0.9, the blur becomes `--glass-blur-antics`). The stage
adds no dimming scrim (scrim alpha 0 in the proof).

## Prompt templates

Every run goes through the wrapper, one generation per call, at most two at once:

```sh
node scripts/antics/imagegen.mjs --prompt-file <prompt.txt> --out <scratch dir> --name <role>-<item> \
  --ref <identity master> [--ref build/mechanicus-cute-master.png] --log <run.log>
```

The wrapper runs Codex contained (empty temp cwd, MCP servers and plugins off, notify emptied, API keys removed) and
appends a provenance record; copy each record's session id, output file, sha256 and prompt into the ticket's
provenance section. Budget per atlas or scene layer: at most 3 generations and 2 edits, then report a blocker with the
best candidate; sprint ceiling 180 generations. Every image is opened and inspected before it is kept.

### Identity master (used for the four generated masters)

`<HEAD>` + `<STYLE>` + the persona's identity paragraph + `<LAYOUT>`, with the mascot master as the only reference:

- `<HEAD>`: “Use the built-in image_gen tool exactly once. The attached image is the style reference: the chibi
  red-hooded tech-priest mascot. Create a NEW character, the "<Name>" (<role description>),”
- `<STYLE>`: “in exactly the same polished 2D painted chibi game-sprite style as the reference: bold dark-brown
  outlines of the same weight, soft painterly cel shading, warm top-left highlights, glowing lenses with a soft inner
  glow and white specular dots, the same chibi proportions (an oversized head or hood about half of the total height, a
  short stubby body, small hands and boots) and the same rendering quality, so it clearly belongs to the same cast.”
- `<LAYOUT>`: “Pose: standing full body, three-quarter view turned toward the RIGHT side of the image, both feet planted
  on an implied flat floor. Layout: one PNG, canvas exactly 1024x1024 pixels, exactly one complete full-body character
  centered in the canvas and about 760 pixels tall, fully transparent background (alpha exactly 0 everywhere outside
  the character: no floor, no ground shadow, no haze, no glow fringe, no checkerboard, no border), at least 96
  transparent pixels between the character and every canvas edge, nothing clipped. Original design only: no text, no
  letters, no numbers, no logos, no watermark, no Games Workshop artwork, chapter symbols or iconography. Do not run
  shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one
  line: the generated image's file path.”

### Action atlas (DM-1074 to DM-1078, DM-1115)

References: the role's identity master first (for the Magos, `magos/idle.png`), `build/mechanicus-cute-master.png`
second. Prompt:

> Use the built-in image_gen tool exactly once. Create a polished 2D six-frame sprite animation atlas of the <Name>.
> The first attached image is the <Name>'s identity master: reproduce this exact character, its silhouette, colours,
> lenses and props. The second attached image is the mascot master, the reference for the painted chibi style.
> <identity paragraph of this bible, word for word> Action (<loop|once>, facing <RIGHT in side three-quarter view |
> the VIEWER>): 1 <pose>; 2 <pose>; 3 <pose>; 4 <pose>; 5 <pose>; 6 <pose>. Layout: canvas exactly 1536x1024
> pixels, fully transparent background (every background pixel alpha exactly 0, no haze, no checkerboard, no floor,
> no shadow), 3 columns by 2 rows of 512x512 cells, exactly one complete full-body <Name> per cell, row-major, the
> same size and scale in every cell (figure about 380 px tall), both feet on the same baseline about 450 px from the
> cell top in grounded frames, every part including props wholly inside its cell with at least 40 px of transparent
> margin on all sides, nothing crossing a cell border. No text, no letters, no logos. Do not run shell commands, do
> not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated
> image's file path.

Edits use the sheet as the only input: the mascot's framing edit (“Preserve the six … poses … uniformly shrink …
leave at least 40 transparent pixels on all four sides … Do not crop, redraw, duplicate, rotate, flip …”) or the
Magos background-cleanup edit (docs/mascot-sprites.md). After keeping a sheet, measure each frame's lowest alpha > 128
row for its `footAnchor` (x 256) and run `node scripts/antics/check-atlas.mjs <folder> --role <role>`.

### Scene layer (DM-1079)

The backdrop takes the mascot master as its only reference; every prop takes the mascot master first and the kept
backdrop second, so the props match its palette and darkness. The prompt (full text per layer in
[sprites-scene.md](sprites-scene.md)): “Use the built-in image_gen tool exactly once.” + the references sentence +
“Create ONE isolated prop sprite for a 2D side-view platformer scene set in a cosy chibi Mechanicus forge-temple
workshop, in exactly the same polished 2D painted chibi game-art style as the mascot reference …” + the prop + “Flat
2D side view … the base sitting level on an implied flat floor.” + the low-key lighting paragraph (“every colour is
muted and dark; no pure white …”) + either “No text …” or, for a joke prop, “The ONLY text is exactly "<text>" in
large, clear, bold … capital block letters … in a dull dusty parchment colour (not white) on a very dark panel” + the
originality line + the layout (canvas 1254×1254, 1536×1024 or 1024×1536, fully transparent background, at least 60
transparent pixels to every edge) + the usual closing. The backdrop asks for a flat, dark, calm far wall with detail
kept to the edges, a plain floor band along the bottom and no foreground objects.

## Preview and checks

- `npx vite --config preview/antics/vite.config.ts --host 127.0.0.1 --port 5179` from the repository root, then open
  `http://127.0.0.1:5179/preview/antics/actions.html`. Each role's row of the table plays on light, dark and backdrop
  tiles next to a static six-frame grid with frame names and foot-anchor lines; a role without a folder shows the
  mascot as its stand-in and "not drawn yet" for actions the mascot lacks. `?role=<role>` filters;
  `?state=masters` shows the masters at 180 px and 64 px.
- `node scripts/capture-agent-chat.mjs --page antics --out <dir>` captures the atlases and the masters at 1024×768 and
  1440×900.
- `preview/antics/scene.html` draws the scene map's layout (backdrop under `cover`, each prop's trimmed art where
  `layoutScene` puts it); `?state=scene-glass` adds a transcript-sized `.glass-strong` pane tinted
  `--glass-bg-pane-antics`, and `?state=scene-overlay-stage` lays the scene on the real stage right of the sidebar
  with a debug overlay of prop boxes, walk surfaces, ladders, stations (with their 80 px band), the door and the herd
  spot. `node scripts/capture-agent-chat.mjs --page antics-scene --out <dir>` captures all three at 1024×768 and
  1440×900.
- `node scripts/antics/check-atlas.mjs --max-luminance src/renderer/src/assets/antics/scene [--originals <zip>]` checks
  the scene layers; `--contrast-set` runs the blurred-display rule over the whole contrast set.
- `node scripts/antics/downscale.mjs --report` prints the bytes per file, per folder and in total.
- `npx vitest run src/renderer/src/antics/atlases.test.ts` checks every `assets/antics/*` folder and the mascot folder
  against the table.

## Provenance of the identity masters (DM-1073)

All four were generated on 2026-11-28 by `scripts/antics/imagegen.mjs` (Codex `codex-cli 0.171.0-alpha.13.2`, the MSIX
app's bundled CLI, signed in with ChatGPT), each with `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9…`) as the
only reference and the identity-master template above. Each first generation was kept: inspected at full size and at
64 px beside the mascot master, each matched the mascot's style and read apart from the cast. Four generations, no
edits. Each file is the ImageGen output copied unchanged (1254×1254 RGBA, C2PA manifest present, corner alpha 0).

| Master | ImageGen output (session / file) | sha256 | Run |
| --- | --- | --- | --- |
| `lexmechanic-master.png` | `01a22502-1461-7220-a9d0-63b38416d78c/exec-e2e4c7f3-8e13-4b9a-840d-978739b69e2e.png` | `b3bff86232c7d8d1b41ea5d1e304606ca20de7e26424c48f08227172f74bd919` | 46.6 s |
| `inquisitor-master.png` | `01a22502-1469-7bc3-8ba8-360ad083ff77/exec-90bbdb33-2c55-471a-9dfa-6ce43d8be106.png` | `10cef637827a5d717e41e8b1342b8f8fab6d5be74e9b35fde1d0823fc05eaa7a` | 40.0 s |
| `servitor-master.png` | `01a22506-7da5-70a3-92ca-af9460146591/exec-c3687ceb-64e1-4506-83ca-a1f08b71c63c.png` | `a21a2cb85dfd0d95d68952d4827e63ddd78c280aad6c287ed2353156b21e0bdd` | 57.6 s |
| `techmarine-master.png` | `01a22506-7d9c-7e32-ab52-62bd97c6cea3/exec-23c41603-082a-4880-8671-56c3d58c3461.png` | `b564e4e6b04b902c7b2287a6ee739ddfb36f1cc947f9480082c40920cef86e2a` | 52.0 s |

Identity paragraphs (inserted between `<STYLE>` and `<LAYOUT>`; `<HEAD>` named “the "Lexmechanic" (the planner, a
scholarly archivist tech-priest)”, “the "Inquisitor" (the reviewer, a stern investigator)”, “the "Servitor" (the helper
and scout, a small cheerful cybernetic drudge)” and “the "Techmarine" (the repair specialist)”):

- **Lexmechanic:** “Lexmechanic identity, chosen to read apart from the red mascot at 64 px: a deep TEAL-GREEN hooded
  robe (not red) with ivory step-pattern trim and thin brass piping; a flat-topped scholar's cowl with a stack of three
  small brass reading lenses (monocle stack) over the right eye glowing amber, a single round green lens on the left, a
  dark gunmetal faceplate with a small vox-grille; a tall brass scroll rack worn on the back holding three rolled
  parchment blueprints that stick up above the hood (the key silhouette feature); one thin brass quill-tipped
  mechadendrite arm curling over the shoulder; holding a large open ledger book of blank parchment pages against the
  chest with both gloved hands; brass belt with small hanging seals; dark boots with brass toe caps. Calm, studious,
  slightly fussy.”
- **Inquisitor:** “Inquisitor identity, chosen to read apart from the red mascot at 64 px: a very wide-brimmed flat
  black hat (the key silhouette feature, wider than the body); under the brim a shadowed dark face with a mask of brass
  rebreather and two narrow glowing RED lenses; a long charcoal-black greatcoat with a high stiff collar, a deep crimson
  sash across the chest, silver buttons and a silver-trimmed hem; a plain silver round pendant on a chain (no symbol);
  holding a large brass magnifying glass in the right gloved hand, raised slightly as if examining something; dark
  leather gloves and tall black boots with silver buckles. Suspicious, raised-brow scrutiny but still cute and chibi.
  Palette: black, charcoal, crimson accents, silver, a little brass.”
- **Servitor:** “Servitor identity, chosen to read apart from the red mascot at 64 px: NO hood and NO robe; a round bald
  pale-grey head with a riveted gunmetal skullcap, one big round glowing CYAN lens over the right eye and a small cyan
  dot lens on the left, a tiny metal jaw plate; a squat barrel-shaped gunmetal-and-olive body with yellow-and-black
  hazard stripes on the chest plate; a boxy cargo frame strapped on the back with a short antenna topped by a blinking
  cyan light; one normal small arm and one brass mechanical clamp arm; short sturdy legs with chunky olive boots. Eager,
  loyal, a bit dim. Palette: gunmetal, olive drab, hazard yellow, cyan glow, a touch of brass.”
- **Techmarine:** “Techmarine identity: SERIOUS and stern, never comedic; a chibi armoured space soldier in bulky
  original power armour, lean into a heavy marine look: huge rounded pauldrons (shoulder plates), thick chest plate,
  armoured gauntlets and heavy armoured boots, all in deep MARS-RED armour plates with polished BRASS trim and gunmetal
  joints; a fully enclosed helmet with a short grilled muzzle and two round glowing GREEN lenses under a stern brow
  ridge; a bulky gunmetal backpack generator with two short exhaust vents; a large articulated brass-and-gunmetal
  SERVO-ARM harness rising from the backpack over the RIGHT shoulder, ending in a three-fingered mechanical claw (the key
  silhouette feature); a heavy brass wrench-hammer held at the side in the left gauntlet. Upright, squared-shoulder
  military stance, calm and stern. No skull, no chapter badge, no emblems, plain plates.”

Inspection notes: the servo-arm and claw, the scroll rack, the hat brim and the round cyan-lensed head each survive at
64 px; the Lexmechanic and Techmarine masters reach 48 px and 35 px from the canvas edge (the request asked for 96 px,
see the quirks above), which is fine for a master. Despite “1024x1024” in the prompt, ImageGen returned 1254×1254, the
mascot master's size.

### Artis master (DM-1198)

Generated on 2026-12-04 on the person's Mac by `scripts/antics/imagegen.mjs --codex
/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex` (macOS Codex `codex-cli 0.173.0-alpha.4.1`, the
ChatGPT app's bundled CLI, signed in with ChatGPT), with `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9…`)
as the only reference and the identity-master template above. The first generation was kept: one generation, no
edits. The file is the ImageGen output copied unchanged (1254×1254 RGBA, C2PA manifest present, corner alpha 0).

| Master | ImageGen output (session / file) | sha256 | Run |
| --- | --- | --- | --- |
| `artis-master.png` | `01a24320-6965-7553-a505-11f0c67e4a24/exec-2a5cba65-c004-48e9-a7e1-b30b859d28fb.png` | `4f5874900f05825aeaf22e7d8babef60a4abe55cce201383c3fab5c6990ea172` | 62.3 s |

`<HEAD>` named “the "Artis" (the 3D modelling lead, a sculptor tech-priest of the Forge)”. Identity paragraph:

- **Artis:** “Artis identity, chosen to read apart from the red mascot at 64 px: a deep VIOLET (amethyst purple, not
  red, not blue) rounded hooded robe with ivory step-pattern trim and thin brass piping; under the hood a dark gunmetal
  faceplate with a small vox-grille, one round glowing VIOLET lens on the right and a small round brass projector lens
  on the brow of the hood glowing soft violet; held up in front of the chest in both small gloved hands, a small
  glowing VIOLET-WHITE WIREFRAME 3D model (a bright line-drawn faceted geodesic sphere made only of thin glowing lines,
  see-through, hovering just above the palms; the key silhouette feature); two thin brass sculpting mechadendrite arms
  rising from behind the shoulders, one ending in a brass calliper and one ending in a small sculpting loop tool, both
  pointing at the wireframe model; a brass belt with a small hanging set of sculpting tools; dark boots with brass toe
  caps. Calm, focused, quietly delighted maker. Palette: deep violet cloth, ivory trim, polished brass, gunmetal,
  violet-white glow.”

Inspection notes (independent review, DM-1198 c4): the wireframe sphere survives at 64 px as a lavender glow at chest
centre on dark, light and backdrop tiles; the two brass arms are clear on dark and light but faint on warm brown; the
violet hood reads apart from the mascot's red, the Lexmechanic's teal and the Techmarine's plate red, and no other
master has any pixels in hue 270–330. The opaque figure (alpha > 8) sits 189, 76, 199 and 52 px from the left, top,
right and bottom edges; as with the earlier masters, a faint alpha 1–8 fringe reaches nearer the edge, while the four
corners are alpha 0.
