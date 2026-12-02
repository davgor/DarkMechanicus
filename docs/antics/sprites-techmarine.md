# Techmarine atlases (DM-1115)

The Techmarine, the tooling repair lead, plays in the Antics scene from the nine atlases in
`src/renderer/src/assets/antics/techmarine/`: `idle`, `walk`, `run`, `jump`, `climb`, `stumble`, `repair`, `herd`
and `salute`, the Techmarine row of the [art bible's action table](art-bible.md#action-table). They follow the mascot's
contract ([docs/mascot-sprites.md](../mascot-sprites.md)): 1536×1024 8-bit RGBA sheets, a 3×2 grid of 512×512 cells,
row-major frames, true alpha, and an [`atlas.json`](../../src/renderer/src/assets/antics/techmarine/atlas.json) in the
mascot's schema with explicit frame rectangles, per-frame `footAnchor`s, an action-level fallback (the lower median of
the frame anchors), `renderScale` 1 and playback fps. Per-frame anchors are the frame's lowest alpha > 128 row, with x at
the cell centre (256), as for the mascot.

The identity is the art bible's Techmarine (the person: "Serious dooder, lean into the marine side"): bulky Mars-red
power armour with brass trim in the mascot's chibi proportions, huge rounded pauldrons, an enclosed helm with two green
lenses under a stern brow and a grilled muzzle, a gunmetal backpack generator with two vents, a brass-and-gunmetal
servo-arm with a three-fingered claw rising from the backpack, and a brass wrench-hammer. No skull, badge or emblem.
Every action is serious: `stumble` is a controlled brace onto one knee and a rise, never a fall; `herd` is stern
commands (point, halt palm, move-out, hold fist) with the servo-arm raised; `repair` works an off-cell machine with
the wrench-hammer and servo-arm claw, with sparks inside the cell; `salute` is a fist-over-chest salute at attention with
the servo-arm raised and a solemn nod. Walk, run, jump, repair and herd face right (`facing: "right; …"`), so the
renderer mirrors them for left; idle, stumble and salute are `center` (front three-quarter, like the master), and climb
is `center; back to the viewer`.

## Provenance

Every sheet was generated on 2026-11-29 (UTC) by [`scripts/antics/imagegen.mjs`](../../scripts/antics/imagegen.mjs)
(Codex `codex-cli 0.171.0-alpha.13.2`, the MSIX app's bundled CLI, signed in with ChatGPT, built-in ImageGen, one
run at a time), with `build/antics/techmarine-master.png` (sha256 `b564e4e6b04b902c7b2287a6ee739ddfb36f1cc947f9480082c40920cef86e2a`) first and `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9a95ecb49a789a6b342577fe40982f1717510ed5d2473a2240b4a`) second. Each committed sheet is the ImageGen output copied unchanged
(the sha256 below is both the output's and the committed file's; every sheet keeps its C2PA `caBX` manifest). No
framing or cleanup edit was needed: every kept generation already met the margin, alpha and anchor rules. No Python
processing, hand-painted edits or vector stand-ins were used.

| Sheet | Playback | ImageGen output (session / file) | Framing edit of | sha256 | Run |
| --- | --- | --- | --- | --- | --- |
| `idle.png` | loop, 6 fps, `center` | `01a22540-78be-7750-bcc0-40f465b71280/exec-2a790bae-dd51-422f-a429-cddb8bb08b99.png` | none | `462b5059521ee9bd7db50a34d0daaf16f3d96f547148a06c6cc2dec41beb0c29` | 55.1 s |
| `walk.png` | loop, 10 fps, `right` | `01a22541-5357-7b73-942e-a5decf41d2a9/exec-23d866aa-2b75-42fb-b5d9-ce19fa883565.png` | none | `7586035fac1098cb51ff15077290ce3727471a59461e5186acacb49a9e88e082` | 60.2 s |
| `run.png` | loop, 14 fps, `right` | `01a22542-41ea-7f43-aae7-969f65f3b787/exec-dbdfa27a-2c5b-4970-b68c-ffae2dc74c23.png` | none | `cf66ab365458e468dede18428c99f85afe3846342952e52746003d3a1492ee1c` | 55.7 s |
| `jump.png` | once, 12 fps, `right` | `01a22543-1eb7-7da2-8db9-5c07a1755745/exec-96a0e03a-d2f1-490b-862b-866782208f43.png` | none | `9157ff846a9f3b368fa3a041a0be50f220e11d61a0a7bfda62c0f4f29b08a87e` | 54.8 s |
| `climb.png` | loop, 8 fps, `center` | `01a22543-f8a2-7ed2-affc-52cd3f4f9b02/exec-22b18fa8-413c-49ec-9119-78e87b95a020.png` | none | `b08baca5c29cc6f5661aa6e7914cbb184a5e77768f0cff251c80aadf63c509eb` | 47.3 s |
| `stumble.png` | once, 8 fps, `center` | `01a22544-b675-73b3-9380-06676c827f3f/exec-6bd5f788-39b9-43c0-96e7-30cbbe965eb4.png` | none | `cf1a54871c0574e7e40d2bcd1b20a6662b708b49860f099445e18c138e488664` | 67.7 s |
| `repair.png` | loop, 8 fps, `right` | `01a22545-c22e-7953-a49a-21e9f52ded70/exec-6332a959-e190-4af2-a9f7-e289b015d54b.png` | none | `64eb14e9da54b2a6f6756bfc188c5c6700eb61c91a21a8ff7f9d6ebc56ecc679` | 49.4 s |
| `herd.png` | loop, 8 fps, `right` | `01a22546-86ae-7a33-a82a-46d9b4567382/exec-77a247d2-fa4e-4d61-b10f-2bfd1e1ca200.png` | none | `1b744a4e1a2839a35343ddba0d453816d10919c035f4b43a07aaa42506fa5f27` | 58.0 s |
| `salute.png` | once, 10 fps, `center` | `01a22549-3258-76d2-be34-4be8ef093c41/exec-0c42f9ab-4f3b-48bd-87e7-7865042b42bb.png` | none | `53536b29d641ed5ddf27513e7aae05d9e8846f027a422e22c9d6d73244d4b6fc` | 56.5 s |

Rejected and not in the repository: `salute` generation 1, `01a22547-6cb4-7c93-a684-f4fa2b521f60/exec-08ba3fd4-f350-4499-8b08-7dddfd7a8038.png` (sha256
`f9f9600277d9f0b3950127e4805ca71b05b02c6f3bb6e3e883b9aead14407322`): its frames 4 and 5 were the same pose (only the lens glow changed), so the prompt's frame 5
was rewritten to a solemn nod with the servo-arm lowered forward and the sheet regenerated.

**ImageGen use: 10 generations, 0 edits** (one generation per atlas, two for `salute`), within the 3 generations and 2
edits allowed per atlas. Bytes added: 20,854,516 (nine PNGs and `atlas.json`).

### Prompts

Every prompt is the art bible's action-atlas template: the shared text below, then the action paragraph, then the
layout paragraph. The shared text is the template head, the bible's Techmarine identity paragraph word for word, and an
anatomy line added because earlier Sprint 6 generations misplaced limbs:

> Use the built-in image_gen tool exactly once. Create a polished 2D six-frame sprite animation atlas of the Techmarine. The first attached image is the Techmarine's identity master: reproduce this exact character, its silhouette, colours, lenses and props. The second attached image is the mascot master, the reference for the painted chibi style. Techmarine identity: SERIOUS and stern, never comedic; a chibi armoured space soldier in bulky original power armour, lean into a heavy marine look: huge rounded pauldrons (shoulder plates), thick chest plate, armoured gauntlets and heavy armoured boots, all in deep MARS-RED armour plates with polished BRASS trim and gunmetal joints; a fully enclosed helmet with a short grilled muzzle and two round glowing GREEN lenses under a stern brow ridge; a bulky gunmetal backpack generator with two short exhaust vents; a large articulated brass-and-gunmetal SERVO-ARM harness rising from the backpack over the RIGHT shoulder, ending in a three-fingered mechanical claw (the key silhouette feature); a heavy brass wrench-hammer held at the side in the left gauntlet. Upright, squared-shoulder military stance, calm and stern. No skull, no chapter badge, no emblems, plain plates. Anatomy in EVERY frame: exactly two armoured arms attached at the shoulders under the pauldrons, exactly two armoured legs attached at the hips, and exactly one servo-arm that always grows out of the backpack (never from a hand, hip or chest); the wrench-hammer is always gripped by a gauntlet unless the action says it is stowed. The same helmet, plates, colours, backpack and servo-arm in every frame. Mood: disciplined, controlled and serious in every frame: no pratfalls, no flailing, no cartoon panic, no goofy poses.

Layout paragraph:

> Layout: canvas exactly 1536x1024 pixels, fully transparent background (every background pixel alpha exactly 0, no haze, no checkerboard, no floor, no shadow), 3 columns by 2 rows of 512x512 cells, exactly one complete full-body Techmarine per cell, row-major, the same size and scale in every cell (figure about 380 px tall), both feet on the same baseline about 450 px from the cell top in grounded frames, every part including props wholly inside its cell with at least 40 px of transparent margin on all sides, nothing crossing a cell border. No text, no letters, no logos. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

Action paragraphs (the kept generation of each sheet):

- `idle`: “Action (loop, facing the VIEWER, front three-quarter view, both boots planted on the baseline in every frame, small controlled fidgets of a soldier standing guard): 1 standing at attention, wrench-hammer at the side; 2 helmet turns slightly to scan left, lenses brighten; 3 servo-arm claw opens and flexes above the shoulder; 4 shifts the wrench-hammer grip, rolling the left wrist; 5 servo-arm claw closes and settles, shoulders rise with a slow breath; 6 back to attention. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `walk`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, a heavy deliberate marching walk cycle, wrench-hammer carried in the left gauntlet, servo-arm steady over the shoulder): 1 contact, right boot forward heel down, left boot back; 2 down, weight sinks onto the right boot; 3 passing, left leg swings forward past the right; 4 contact, left boot forward heel down, right boot back; 5 down, weight sinks onto the left boot; 6 passing, right leg swings forward past the left. Arms swing opposite to the legs. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `run`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, a powerful armoured charge run leaning forward, wrench-hammer gripped in the left gauntlet, servo-arm tucked tight over the shoulder): 1 push-off from the left boot, right knee driving up; 2 airborne stride, both boots off the floor, legs split; 3 right boot lands under the body; 4 push-off from the right boot, left knee driving up; 5 airborne stride, legs split the other way; 6 left boot lands under the body. Arms pump opposite to the legs. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `jump`: “Action (once, facing RIGHT in side three-quarter view in all six frames, a controlled powered jump): 1 deep crouch, both boots planted, wrench-hammer held close; 2 explosive takeoff, legs extending, toes still on the floor; 3 rising, knees tucked, servo-arm folded tight; 4 peak of the jump, body level and compact, boots well above the baseline; 5 descending, legs reaching down for the landing; 6 heavy landing in a braced crouch, both boots planted on the baseline. Feet touch the baseline only in frames 1, 2 and 6. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `climb`: “Action (loop, seen from BEHIND, back to the viewer, climbing an implied vertical ladder that is NOT drawn, wrench-hammer hanging stowed on the belt so both gauntlets are free; the backpack generator with its two vents and the servo-arm folded flat against the backpack are clearly visible): 1 right gauntlet reaches high, left boot raised onto a higher rung; 2 pulls up on the right gauntlet; 3 left gauntlet reaches high, right boot raised; 4 pulls up on the left gauntlet; 5 servo-arm claw reaches up to grip a rung above the head, both boots together; 6 hauls up with the claw, knees bent. Every limb visibly alternates between frames. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `stumble`: “Action (once, facing the VIEWER, front three-quarter view, a controlled recovery, NOT a fall or pratfall): 1 jolted off balance, one boot sliding, arms and servo-arm bracing outward; 2 drops onto one knee with a heavy armoured thud, wrench-hammer planted on the floor as a brace; 3 kneeling firmly on one knee, head lowered, servo-arm claw pressed to the floor for support; 4 pushes up from the knee, servo-arm and wrench-hammer lifting; 5 rising, one boot planted, straightening; 6 standing upright at attention again, composed and stern. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `repair`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, both boots planted on the baseline, working on a machine panel that is OFF-CELL to the right and NOT drawn): the left gauntlet works the wrench-hammer at chest height in front of the body and the servo-arm reaches forward over the shoulder with its claw at the same work point; small bright orange-yellow sparks fly from the work point and stay well inside the cell. 1 wrench-hammer raised, servo-arm claw poised; 2 wrench-hammer strikes forward, small burst of sparks; 3 servo-arm claw twists forward, sparks; 4 right gauntlet steadies the work point, wrench-hammer turns; 5 servo-arm claw pulls back, last sparks; 6 leans back to check the work, sparks fading. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `herd`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, both boots planted on the baseline, stern drill-sergeant commands to a squad off to the right, servo-arm raised high over the shoulder like a signal mast, wrench-hammer held at the side in the left gauntlet): 1 standing stern, servo-arm raised; 2 right arm points firmly forward to the right; 3 right gauntlet raised with an open flat palm in a firm HALT signal; 4 right arm sweeps forward in a move-out signal, servo-arm claw pointing forward too; 5 right fist raised to shoulder height in a hold signal; 6 arms lowering back to the stern stance. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `salute`: “Action (once, facing the VIEWER, front view, both boots planted together on the baseline, a formal military salute at attention): 1 standing at ease, wrench-hammer at the side; 2 snaps to attention, heels together, chest out; 3 right fist rising toward the chest; 4 right fist held firmly over the centre of the chest plate in a salute, helmet level, servo-arm raised straight up at attention behind the shoulder; 5 still holding the fist over the chest, the helmet dips forward in a short solemn nod and the servo-arm claw lowers to point forward over the shoulder; 6 lowers the fist back to the side at attention, head level again. Frames 4 and 5 must differ visibly in head angle and servo-arm position. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

The rejected `salute` generation 1 used the same paragraph with frames 5 and 6 as “5 holds the salute, lenses glowing
brighter; 6 lowers the fist back to attention.”

## Inspection and checks

Each sheet was opened and inspected at full size and frame by frame on a grey ground, and in
`preview/antics/actions.html?role=techmarine` on light, dark and backdrop tiles with the static six-frame grid and
foot-anchor lines, at 1024×768 and 1440×900. Every frame shows the master's identity (helm, lenses, pauldrons,
backpack, servo-arm from the backpack, wrench-hammer), two arms and two legs in place, a serious tone and no clipping;
the six frames of each sheet are distinct poses. Measured per frame (source-local, row-major):

- `idle`: frames `attention`, `scan`, `claw-flex`, `grip-shift`, `claw-settle`, `attention-return`; foot anchors `464, 464, 464, 463, 464, 464`, fallback `464`; alpha > 16 bounds keep at least 20 px of margin.
- `walk`: frames `right-contact`, `right-down`, `left-passing`, `left-contact`, `left-down`, `right-passing`; foot anchors `488, 488, 488, 486, 486, 486`, fallback `486`; alpha > 16 bounds keep at least 12 px of margin.
- `run`: frames `left-push`, `airborne-split`, `right-land`, `right-push`, `airborne-split-2`, `left-land`; foot anchors `486, 460, 488, 479, 456, 487`, fallback `479`; alpha > 16 bounds keep at least 17 px of margin.
- `jump`: frames `crouch`, `takeoff`, `rising-tuck`, `peak`, `descend`, `braced-landing`; foot anchors `473, 473, 409, 374, 447, 476`, fallback `447`; alpha > 16 bounds keep at least 27 px of margin.
- `climb`: frames `right-reach`, `right-pull`, `left-reach`, `left-pull`, `claw-reach`, `claw-haul`; foot anchors `471, 471, 471, 476, 473, 421`, fallback `471`; alpha > 16 bounds keep at least 6 px of margin.
- `stumble`: frames `jolt-brace`, `knee-drop`, `kneel-brace`, `push-up`, `rising`, `attention`; foot anchors `459, 459, 457, 460, 463, 462`, fallback `459`; alpha > 16 bounds keep at least 7 px of margin.
- `repair`: frames `wrench-raise`, `wrench-strike`, `claw-twist`, `steady-turn`, `claw-pull`, `check-work`; foot anchors `483, 483, 483, 482, 482, 482`, fallback `482`; alpha > 16 bounds keep at least 24 px of margin.
- `herd`: frames `stern-stand`, `point-forward`, `halt-palm`, `move-out`, `hold-fist`, `stand-down`; foot anchors `469, 469, 469, 469, 469, 469`, fallback `469`; alpha > 16 bounds keep at least 13 px of margin.
- `salute`: frames `at-ease`, `attention`, `fist-rise`, `fist-salute`, `salute-nod`, `release`; foot anchors `471, 471, 471, 471, 471, 471`, fallback `471`; alpha > 16 bounds keep at least 11 px of margin.

`node scripts/antics/check-atlas.mjs --role techmarine src/renderer/src/assets/antics/techmarine` passes (canvas,
C2PA, corner alpha, margins, foot anchors and the nine required actions), and
`src/renderer/src/antics/atlases.test.ts` checks the folder against the action table.

## Display-size copies (DM-1174)

The repository holds display-size copies of these sheets, written by `scripts/antics/downscale.mjs` (recipe `antics-box-premultiplied@1`, factor below) from the ImageGen originals. The originals, C2PA manifests intact, are archived in [`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip) ([art-originals.md](art-originals.md)); the provenance sha256 values above are the originals'. The committed files carry no C2PA manifest; `node scripts/antics/check-atlas.mjs <folder> --originals <zip>` proves each one is the recipe applied to its archived original.

| File | Factor | Original (ImageGen output, archived) sha256 | Committed (display size) sha256 | Size | Bytes (original → committed) |
| --- | --- | --- | --- | --- | --- |
| `climb.png` | 2× | `b08baca5c29cc6f5661aa6e7914cbb184a5e77768f0cff251c80aadf63c509eb` | `6e05fb0ad6aacd485db19a2f08795260e6d8016e882c08023d78fb59982fc6e1` | 1536×1024 → 768×512 | 2,087,594 → 457,613 |
| `herd.png` | 2× | `1b744a4e1a2839a35343ddba0d453816d10919c035f4b43a07aaa42506fa5f27` | `fadb51129d8dfaa80b1d438246415ae7ed586f1412632c8923d7243cc5f1add5` | 1536×1024 → 768×512 | 2,323,197 → 447,588 |
| `idle.png` | 2× | `462b5059521ee9bd7db50a34d0daaf16f3d96f547148a06c6cc2dec41beb0c29` | `e0fe2f36f27ca3989e202a9d184e74a92d6ac235663b336cd363aa6e8c09216a` | 1536×1024 → 768×512 | 2,310,908 → 518,272 |
| `jump.png` | 2× | `9157ff846a9f3b368fa3a041a0be50f220e11d61a0a7bfda62c0f4f29b08a87e` | `152d261cf63b59e4579f59625724bda7279f17b287a3bb57244ab30b9da1224b` | 1536×1024 → 768×512 | 2,275,230 → 464,107 |
| `repair.png` | 2× | `64eb14e9da54b2a6f6756bfc188c5c6700eb61c91a21a8ff7f9d6ebc56ecc679` | `fb73fb52dd1fe1a1538f650819f759a20580c1174376bb32e5303add2282aafd` | 1536×1024 → 768×512 | 2,372,820 → 517,654 |
| `run.png` | 2× | `cf66ab365458e468dede18428c99f85afe3846342952e52746003d3a1492ee1c` | `760a1a343fc7f8bc4721bad497abf8e64dcee697199d005faca1e2116da7b06d` | 1536×1024 → 768×512 | 2,449,895 → 541,497 |
| `salute.png` | 2× | `53536b29d641ed5ddf27513e7aae05d9e8846f027a422e22c9d6d73244d4b6fc` | `2f2c175361009324e15108d9f272d1fb26da2f53e0eb32f50bb52337ed1c2bc1` | 1536×1024 → 768×512 | 2,208,506 → 408,005 |
| `stumble.png` | 2× | `cf1a54871c0574e7e40d2bcd1b20a6662b708b49860f099445e18c138e488664` | `2347909442cd7c4030ad3c687d4daf566830acb128a516e6d394ed7e451f3483` | 1536×1024 → 768×512 | 2,416,962 → 518,847 |
| `walk.png` | 2× | `7586035fac1098cb51ff15077290ce3727471a59461e5186acacb49a9e88e082` | `ba41f8e55ebc0491c412c28642f33e2a6395a13372056ffb2ed25e704e06af62` | 1536×1024 → 768×512 | 2,394,663 → 523,205 |
