# Inquisitor atlases (DM-1077)

The Inquisitor, a reviewer sub-agent, plays in the Antics scene from the nine atlases in
`src/renderer/src/assets/antics/inquisitor/`: `idle`, `walk`, `run`, `jump`, `climb`, `stumble`, `type`,
`inspect` and `wave`, the Inquisitor row of the [art bible's action table](art-bible.md#action-table). `inspect` is
its station action. They follow the mascot's contract ([docs/mascot-sprites.md](../mascot-sprites.md)): 1536×1024
8-bit RGBA sheets, a 3×2 grid of 512×512 cells, row-major frames, true alpha, and an
[`atlas.json`](../../src/renderer/src/assets/antics/inquisitor/atlas.json) in the mascot's schema with explicit frame
rectangles, per-frame `footAnchor`s, an action-level fallback (the lower median of the frame anchors), `renderScale` 1
and playback fps. Per-frame anchors are the frame's lowest alpha > 128 row, with x at the cell centre (256), as for the
mascot.

The identity is the art bible's Inquisitor: a very wide flat-brimmed black hat with a crimson band (the 64 px tell), a
charcoal-black greatcoat with a high collar, a crimson sash, silver buttons and trim, two narrow glowing red lenses over
a brass rebreather, a plain silver pendant with no symbol, and a large brass magnifying glass. `type` plays at an
off-cell cogitator keyboard with both hands, the glass hanging from the belt; `inspect` peers through the glass at an
off-cell console or crate (low, high, chin-stroke, close peer); `wave` raises an open palm high above the head beside
the hat crown, never near the face; `stumble` is a comic trip, a dazed sit with the hat askew, and a suspicious
recovery. Walk, run, jump, type and inspect face right (`facing: "right; …"`), so the renderer (DM-1083) mirrors them
for left; idle, stumble and wave are `center` (front three-quarter, like the master), and climb is
`center; back to the viewer`.

## Provenance

Every sheet was generated on 2026-11-29 (UTC) by [`scripts/antics/imagegen.mjs`](../../scripts/antics/imagegen.mjs)
(Codex `codex-cli 0.171.0-alpha.13.2`, the MSIX app's bundled CLI, signed in with ChatGPT, built-in ImageGen, one
run at a time), with `build/antics/inquisitor-master.png` (sha256 `10cef637827a5d717e41e8b1342b8f8fab6d5be74e9b35fde1d0823fc05eaa7a`) first and `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9a95ecb49a789a6b342577fe40982f1717510ed5d2473a2240b4a`) second. Each committed sheet is the ImageGen output copied unchanged
(the sha256 below is both the output's and the committed file's; every sheet keeps its C2PA `caBX` manifest). No
framing or cleanup edit was needed: every kept generation already met the margin, alpha and anchor rules. No Python
processing, hand-painted edits or vector stand-ins were used.

| Sheet | Playback | ImageGen output (session / file) | Framing edit of | sha256 | Run |
| --- | --- | --- | --- | --- | --- |
| `idle.png` | loop, 6 fps, `center` | `01a2261b-741e-77f0-ada8-8d544c001975/exec-65591741-12e3-4251-97c8-3e08625c538e.png` | none | `95e6d9fb466f88586950f81c5b34bdfc81025b76bf3e441416d6820697e3d57b` | 55.8 s |
| `walk.png` | loop, 10 fps, `right` | `01a225f6-f72d-7f40-8efd-b9febdb942e4/exec-67382dc8-f153-4676-82b5-859a291f7f9d.png` | none | `bc91b68a8083a0a3a999eee84b8eaa85fa0d28d34e1463916b8a9be8049a1f11` | 57.2 s |
| `run.png` | loop, 14 fps, `right` | `01a225fe-24f0-7fb1-a657-6e5483c90b3a/exec-8c04f7e6-b010-4b56-9625-2e4dde6b7f30.png` | none | `faf5208db7df56a2ac54ed35da92f24738e88bc2872149768d77ab4ce679b5c7` | 56.2 s |
| `jump.png` | once, 12 fps, `right` | `01a225f8-af8f-72b3-bd8d-9bd0706da76d/exec-7ecd3b2d-1790-4d0f-b01f-9c43a09ccd99.png` | none | `ba16df022c2296dbd424c974acd5c574851a54fa18f33db7b27167e06f6bf621` | 56.2 s |
| `climb.png` | loop, 8 fps, `center` | `01a225f9-8dc9-7880-859a-73fc18ce314c/exec-b4588379-7638-4ca0-b2a2-e3883bd74aa8.png` | none | `e444f7fae95d89f3308ec23a8eaf97f16bcabb382bfa80089b34c62e9f7397dc` | 56.9 s |
| `stumble.png` | once, 8 fps, `center` | `01a225fa-6ee4-74b3-9967-3c4f551bebb8/exec-fb3273d8-1dfe-4ec4-b37e-cd1f7cc37034.png` | none | `84b13f25dd3076ed4f49c524c1eed405d9059e7409060cd8cd1a0aaba478f139` | 58.3 s |
| `type.png` | loop, 8 fps, `right` | `01a225fb-55a9-7153-b74f-e4960f5d568f/exec-3dd00f00-23d5-44c4-9012-3ec33603e1f4.png` | none | `54257247d5b4c92d65302af021ea5a79964b540e0a8908f553c19c4c200652cb` | 47.4 s |
| `inspect.png` | loop, 6 fps, `right` | `01a225fc-11f9-7e23-85b9-72d6b03fe7f3/exec-e567b5f8-8a4d-450a-8f51-e0f93b7a3205.png` | none | `2a3d2fbba043db566339a7f28641cd74de210a823caa9f4133f7ee9b0d8fc558` | 51.8 s |
| `wave.png` | loop, 8 fps, `center` | `01a225fc-df7a-77b0-aa75-f5945c1332f5/exec-16a27784-408e-49f4-891e-bfdda27d043d.png` | none | `326b9e1831150bdf4ef70aa3b55cfe64ac1cf4d2ff87efb63e980bdd3a3b5b47` | 59.0 s |

Rejected and not in the repository: `run` generation 1, `01a225f7-da1c-7792-82d2-3586df8abdd7/exec-2858a579-fcfc-4b5d-961d-179f769f8d45.png` (sha256
`f095542ca461f981ad0db8a706de0e02c9dbf9b9824d9b5cc849f32e5dccad30`): the left hand held the hat on in every frame, so only the legs moved, and frames 4, 5 and
6 repeated frames 1, 2 and 3 almost exactly (9–10 % silhouette difference between each pair). The paragraph was
rewritten so the hat stays on by itself, both arms pump and the second half is the opposite-side version of the first,
and the sheet regenerated.

Rejected and not in the repository: `idle` generation 1, `01a225f6-1579-72b3-b6c4-226b51f374a2/exec-a7523f9b-2695-48be-80a9-6459f13ebd77.png` (sha256
`96f939a5672f2cf5d014cc7bd85ded29094af2ecbed08a1950aaa51b5608bb42`): the magnifying glass sat in the image-right hand in frames 1–3, passed to the
image-left hand at the frame 4 palm tap and stayed there through frame 6, so the loop's frame 6 → frame 1 seam jumped the
glass across the body (its brass moved about 170 px in one frame, once a second while idling). The review rejected it;
the paragraph was rewritten to keep the glass in the same right hand in all six frames (the right hand taps the left
palm in frame 4, the left hand tugs the brim in frame 5) and the sheet regenerated.

**ImageGen use: 11 generations, 0 edits** (one generation per atlas, two for `run` and two for `idle`), within the 3
generations and 2 edits allowed per atlas. Bytes added: 19,540,773 (nine PNGs and `atlas.json`).

### Prompts

Every prompt is the art bible's action-atlas template: the shared text below, then the action paragraph, then the
layout paragraph. The shared text is the template head, the bible's Inquisitor identity paragraph word for word, and an
anatomy line (two arms, two legs, no augmetic limbs, one magnifying glass, the hat brim inside the margin) added because
earlier Sprint 6 generations misplaced limbs:

> Use the built-in image_gen tool exactly once. Create a polished 2D six-frame sprite animation atlas of the Inquisitor. The first attached image is the Inquisitor's identity master: reproduce this exact character, its silhouette, colours, lenses and props. The second attached image is the mascot master, the reference for the painted chibi style. Inquisitor identity, chosen to read apart from the red mascot at 64 px: a very wide-brimmed flat black hat (the key silhouette feature, wider than the body); under the brim a shadowed dark face with a mask of brass rebreather and two narrow glowing RED lenses; a long charcoal-black greatcoat with a high stiff collar, a deep crimson sash across the chest, silver buttons and a silver-trimmed hem; a plain silver round pendant on a chain (no symbol); holding a large brass magnifying glass in the right gloved hand, raised slightly as if examining something; dark leather gloves and tall black boots with silver buckles. Suspicious, raised-brow scrutiny but still cute and chibi. Palette: black, charcoal, crimson accents, silver, a little brass. Anatomy in EVERY frame: exactly two arms in greatcoat sleeves attached at the shoulders, each ending in one dark leather gloved hand, and exactly two legs attached at the hips under the coat, each ending in one tall black boot; no extra limbs, no mechadendrites, no augmetic arms. Exactly one brass magnifying glass, always either gripped by a gloved hand or hanging from the belt when the action says it is stowed. The same wide-brimmed hat with its crimson band, red lenses, brass rebreather, greatcoat, sash and pendant in every frame. The hat brim is the widest part of the figure: keep the whole brim inside the cell with the same 40 px margin, and keep the figure small enough that it fits.

Layout paragraph:

> Layout: canvas exactly 1536x1024 pixels, fully transparent background (every background pixel alpha exactly 0, no haze, no checkerboard, no floor, no shadow), 3 columns by 2 rows of 512x512 cells, exactly one complete full-body Inquisitor per cell, row-major, the same size and scale in every cell (figure about 380 px tall), both feet on the same baseline about 450 px from the cell top in grounded frames, every part including props wholly inside its cell with at least 40 px of transparent margin on all sides, nothing crossing a cell border. No text, no letters, no logos. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

Action paragraphs (the kept generation of each sheet):

- `idle`: “Action (loop, facing the VIEWER, front three-quarter view, both boots planted on the baseline in every frame, small suspicious fidgets while standing watch; the magnifying glass stays in the SAME right gloved hand in all six frames and never passes to the other hand, so frame 6 flows straight back into frame 1): 1 standing, magnifying glass held low in the right hand; 2 head tilts and the red lenses narrow to squint to one side, glass still low in the right hand; 3 the right hand lifts the magnifying glass to chest height and glances through it; 4 the right hand taps the glass against the open left palm held in front of the chest; 5 the left hand tugs the hat brim down while the right hand lowers the glass, shoulders rise with a slow breath; 6 back to the standing pose, glass low in the right hand exactly as in frame 1. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `walk`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, a measured, purposeful patrolling walk cycle, magnifying glass carried in the right hand at the side, greatcoat hem swaying): 1 contact, right boot forward heel down, left boot back; 2 down, weight sinks onto the right boot; 3 passing, left leg swings forward past the right; 4 contact, left boot forward heel down, right boot back; 5 down, weight sinks onto the left boot; 6 passing, right leg swings forward past the left. Arms swing opposite to the legs. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `run`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, an urgent pursuing sprint leaning forward, greatcoat tails flaring behind but inside the cell; the hat stays on by itself, so BOTH arms pump: the right hand grips the magnifying glass and the left hand is a fist, and the arms swing opposite to the legs, so the two arms visibly swap front and back between frames 1-3 and frames 4-6): 1 push-off from the left boot behind, right knee driving up in front, left fist forward, glass arm back; 2 airborne stride, both boots off the floor, right leg reaching forward and left leg trailing; 3 right boot lands under the body, left leg swinging through; 4 push-off from the right boot behind, left knee driving up in front, glass arm forward, left fist back; 5 airborne stride, both boots off the floor, left leg reaching forward and right leg trailing; 6 left boot lands under the body, right leg swinging through. Frames 4, 5 and 6 are the opposite-side versions of frames 1, 2 and 3: the leg and the arm that were in front are now behind, so no frame repeats another. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `jump`: “Action (once, facing RIGHT in side three-quarter view in all six frames, a springy chibi jump, magnifying glass gripped in the right hand, the left hand holding the hat on in the air): 1 deep crouch, both boots planted; 2 takeoff, legs extending, toes still on the floor; 3 rising, knees tucked, coat flaring; 4 peak of the jump, body compact, boots well above the baseline; 5 descending, legs reaching down for the landing; 6 landing in a crouch, both boots planted on the baseline. Feet touch the baseline only in frames 1, 2 and 6. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `climb`: “Action (loop, seen from BEHIND, back to the viewer, climbing an implied vertical ladder that is NOT drawn, the magnifying glass hanging stowed from the belt so both gloved hands are free; the wide hat brim, the back of the greatcoat and the crimson sash ends are clearly visible): 1 right hand reaches high, left boot raised onto a higher rung; 2 pulls up on the right hand; 3 left hand reaches high, right boot raised; 4 pulls up on the left hand; 5 both hands grip the same rung above the head, boots together; 6 hauls up, knees bent. Every limb visibly alternates between frames. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `stumble`: “Action (once, facing the VIEWER, front three-quarter view, a comic chibi trip and recovery): 1 trips, one boot catching, arms flung out, magnifying glass still gripped; 2 falls forward onto both knees and the left hand, hat tipping over the eyes; 3 sitting on the floor dazed, hat askew, swirl of dizziness from the lenses; 4 pushes the hat back up with the left hand, getting onto one knee; 5 rising, one boot planted, brushing off the coat; 6 standing upright again, glaring suspiciously around, magnifying glass raised. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `type`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, both boots planted on the baseline, typing at a chest-high cogitator keyboard that is OFF-CELL to the right and NOT drawn, magnifying glass hanging stowed from the belt so both gloved hands type, hands held forward at chest height): 1 both hands poised over the keys; 2 right hand presses down, left hand raised; 3 left hand presses down, right hand raised; 4 both hands rattle the keys fast, head leaning forward to read; 5 right hand pauses with one finger raised, head tilted in suspicion at the screen; 6 left hand jabs a key decisively. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `inspect`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, both boots planted on the baseline, peering closely at a console or crate that is OFF-CELL to the right and NOT drawn, scrutinising it through the large brass magnifying glass held in the right hand): 1 leans forward, magnifying glass raised to the eye, lens glowing behind the glass; 2 moves the glass lower, bending at the waist to look at something low; 3 moves the glass higher, rising on tiptoe; 4 pulls back, left hand stroking the rebreather chin in suspicion; 5 leans in close again, glass right up to the eye, the red lens enlarged and visible through the glass; 6 straightens with a satisfied nod, glass lowered to chest height. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `wave`: “Action (loop, facing the VIEWER, front three-quarter view, both boots planted on the baseline in every frame, waving to get the lead's attention, magnifying glass held low at the side in the right hand): the LEFT hand is an open flat palm raised clearly above the head, held high beside the hat crown and above the level of the hat brim, never near the face; the whole raised hand stays inside the cell with the 40 px margin. 1 left arm raised high, open palm tilted left; 2 palm swings to upright; 3 palm swings right; 4 palm swings back upright; 5 palm swings left again, magnifying glass lifted slightly; 6 palm upright, body leaning a little forward eagerly. The waving arm stays raised above the head in all six frames. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

The rejected `run` generation 1 used: “Action (loop, facing RIGHT in side three-quarter view in all six frames, an urgent pursuing run leaning forward, the left hand holding the hat on, magnifying glass gripped in the right hand, greatcoat tails flaring behind but inside the cell): 1 push-off from the left boot, right knee driving up; 2 airborne stride, both boots off the floor, legs split; 3 right boot lands under the body; 4 push-off from the right boot, left knee driving up; 5 airborne stride, legs split the other way; 6 left boot lands under the body. Arms pump opposite to the legs. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

The rejected `idle` generation 1 used: “Action (loop, facing the VIEWER, front three-quarter view, both boots planted on the baseline in every frame, small suspicious fidgets while standing watch): 1 standing, magnifying glass held low in the right hand; 2 head tilts and the red lenses narrow to squint to one side; 3 lifts the magnifying glass to chest height and glances through it; 4 lowers the glass and taps it against the left palm; 5 left hand tugs the hat brim down, shoulders rise with a slow breath; 6 back to the standing pose. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

## Inspection and checks

Each sheet was opened and inspected at full size and frame by frame, and in
`preview/antics/actions.html?role=inquisitor` on light, dark and backdrop tiles with the static six-frame grid and
foot-anchor lines, at 1024×768 and 1440×900. Every frame shows the master's identity (hat and band, red lenses, brass
rebreather, greatcoat, sash, pendant, magnifying glass), two arms and two legs in place and no clipping; the six frames
of each sheet are distinct poses. In `idle` the glass stays in the same hand in all six frames, and frame 6 returns to
frame 1's pose, so the loop seam is smooth. Measured per frame (source-local, row-major):

- `idle`: frames `stand`, `squint`, `glass-glance`, `palm-tap`, `brim-tug`, `settle`; foot anchors `472, 471, 472, 475, 475, 475`, fallback `472`; alpha > 16 bounds keep at least 33 px of margin.
- `walk`: frames `right-contact`, `right-down`, `left-passing`, `left-contact`, `left-down`, `right-passing`; foot anchors `475, 478, 478, 478, 479, 479`, fallback `478`; alpha > 16 bounds keep at least 21 px of margin.
- `run`: frames `left-push`, `airborne-split`, `right-land`, `right-push`, `airborne-split-2`, `left-land`; foot anchors `484, 435, 484, 485, 443, 486`, fallback `484`; alpha > 16 bounds keep at least 13 px of margin.
- `jump`: frames `crouch`, `takeoff`, `rising-tuck`, `peak`, `descend`, `landing`; foot anchors `486, 485, 425, 365, 451, 485`, fallback `451`; alpha > 16 bounds keep at least 18 px of margin.
- `climb`: frames `right-reach`, `right-pull`, `left-reach`, `left-pull`, `two-hand-grip`, `haul-up`; foot anchors `486, 487, 486, 484, 484, 442`, fallback `484`; alpha > 16 bounds keep at least 23 px of margin.
- `stumble`: frames `trip`, `fall-forward`, `dazed-sit`, `hat-push`, `rising`, `glare`; foot anchors `480, 480, 482, 481, 481, 481`, fallback `481`; alpha > 16 bounds keep at least 12 px of margin.
- `type`: frames `poised`, `right-press`, `left-press`, `rattle`, `finger-raised`, `decisive-jab`; foot anchors `479, 479, 479, 478, 478, 478`, fallback `478`; alpha > 16 bounds keep at least 22 px of margin.
- `inspect`: frames `glass-to-eye`, `look-low`, `look-high`, `chin-stroke`, `close-peer`, `satisfied-nod`; foot anchors `476, 476, 476, 478, 478, 479`, fallback `476`; alpha > 16 bounds keep at least 15 px of margin.
- `wave`: frames `wave-left`, `wave-up`, `wave-right`, `wave-up-2`, `wave-left-2`, `wave-eager`; foot anchors `481, 481, 481, 481, 482, 483`, fallback `481`; alpha > 16 bounds keep at least 22 px of margin.

`node scripts/antics/check-atlas.mjs --role inquisitor src/renderer/src/assets/antics/inquisitor` passes (canvas,
C2PA, corner alpha, margins, foot anchors and the nine required actions), and
`src/renderer/src/antics/atlases.test.ts` checks the folder against the action table.

## Display-size copies (DM-1174)

The repository holds display-size copies of these sheets, written by `scripts/antics/downscale.mjs` (recipe `antics-box-premultiplied@1`, factor below) from the ImageGen originals. The originals, C2PA manifests intact, are archived in [`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip) ([art-originals.md](art-originals.md)); the provenance sha256 values above are the originals'. The committed files carry no C2PA manifest; `node scripts/antics/check-atlas.mjs <folder> --originals <zip>` proves each one is the recipe applied to its archived original.

| File | Factor | Original (ImageGen output, archived) sha256 | Committed (display size) sha256 | Size | Bytes (original → committed) |
| --- | --- | --- | --- | --- | --- |
| `climb.png` | 2× | `e444f7fae95d89f3308ec23a8eaf97f16bcabb382bfa80089b34c62e9f7397dc` | `7fde390a46988b0c2b24045b8cba0fe00c5dd0bc198b33122698015332370ca6` | 1536×1024 → 768×512 | 1,940,949 → 324,813 |
| `idle.png` | 2× | `95e6d9fb466f88586950f81c5b34bdfc81025b76bf3e441416d6820697e3d57b` | `6f4c046de6b8d70618dc35f69bdeef5ea1cc111aa0c1c3ded3f0dc10b647d37f` | 1536×1024 → 768×512 | 2,108,401 → 394,566 |
| `inspect.png` | 2× | `2a3d2fbba043db566339a7f28641cd74de210a823caa9f4133f7ee9b0d8fc558` | `95b798b52ffba714aa39deee49184d74c7a009621df7fccc6f5196b3c5b8089f` | 1536×1024 → 768×512 | 2,217,166 → 503,258 |
| `jump.png` | 2× | `ba16df022c2296dbd424c974acd5c574851a54fa18f33db7b27167e06f6bf621` | `7d271aa8c0e98d0c6987fde9a4d7772077da99f9159b96a71921785c50cafbcc` | 1536×1024 → 768×512 | 2,104,483 → 414,471 |
| `run.png` | 2× | `faf5208db7df56a2ac54ed35da92f24738e88bc2872149768d77ab4ce679b5c7` | `bd380bfc884f16e25c7058b3bfdd72a2502370631481e08b5d6b9e0cd8fb2440` | 1536×1024 → 768×512 | 2,235,119 → 462,566 |
| `stumble.png` | 2× | `84b13f25dd3076ed4f49c524c1eed405d9059e7409060cd8cd1a0aaba478f139` | `c4c5be2519c7142987647ae11d1d6a57972f3f904bdf30d64f9cffc92952a7d0` | 1536×1024 → 768×512 | 2,317,611 → 486,244 |
| `type.png` | 2× | `54257247d5b4c92d65302af021ea5a79964b540e0a8908f553c19c4c200652cb` | `41c2f8efe71411dd0e7a9409e82fab6c94a4372538eb6244537a59c48d7d93ea` | 1536×1024 → 768×512 | 2,081,736 → 404,567 |
| `walk.png` | 2× | `bc91b68a8083a0a3a999eee84b8eaa85fa0d28d34e1463916b8a9be8049a1f11` | `7f8c04a1c3c3d18af82d1ad86ae90b6f94db98a6b1ae1258b9f1c14f213b13fd` | 1536×1024 → 768×512 | 2,140,033 → 454,448 |
| `wave.png` | 2× | `326b9e1831150bdf4ef70aa3b55cfe64ac1cf4d2ff87efb63e980bdd3a3b5b47` | `ed58c62f6f9ebe726ad4a0fd499758edabf0fca6e1be6364d9c3e47b424549a5` | 1536×1024 → 768×512 | 2,380,567 → 665,613 |
