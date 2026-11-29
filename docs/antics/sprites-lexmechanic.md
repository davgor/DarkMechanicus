# Lexmechanic atlases (DM-1075)

The Lexmechanic, the lead of planner chats, plays in the Antics scene from the seven atlases in
`src/renderer/src/assets/antics/lexmechanic/`: `idle`, `walk`, `run`, `jump`, `climb`, `stumble` and `herd`,
the Lexmechanic row of the [art bible's action table](art-bible.md#action-table). They follow the mascot's contract
([docs/mascot-sprites.md](../mascot-sprites.md)): 1536×1024 8-bit RGBA sheets, a 3×2 grid of 512×512 cells, row-major
frames, true alpha, and an [`atlas.json`](../../src/renderer/src/assets/antics/lexmechanic/atlas.json) in the mascot's
schema with explicit frame rectangles, per-frame `footAnchor`s, an action-level fallback (the lower median of the frame
anchors), `renderScale` 1 and playback fps. Per-frame anchors are the frame's lowest alpha > 128 row, with x at the cell
centre (256), as for the mascot.

The identity is the art bible's Lexmechanic (`build/antics/lexmechanic-master.png`, DM-1073): a deep teal-green robe
and flat-topped cowl with ivory step trim and brass piping, three stacked amber lenses over one eye and a green lens
over the other on a gunmetal faceplate with a vox-grille, the brass scroll rack on the back with three parchment rolls
above the cowl, the brass quill-tipped mechadendrite over the shoulder, the ledger, the brass belt with hanging seals and
dark boots with brass toe caps. Studious and slightly fussy: `stumble` is a comic trip on the robe hem, a sit-down and
an indignant recovery; `herd` is the lead trying to control a gremlin horde (point, beckon, shoo, arms flung wide in
exasperation, an exasperated head-shake with a hand on the hip, then ticking names off in the ledger with the quill and a
wagging finger). Walk, run, jump and herd face right (`facing: "right; …"`), so the renderer (DM-1083) mirrors them for
left; idle and stumble are `center` (front three-quarter, like the master), and climb is `center; back to the viewer`.

## Provenance

Every sheet was generated on 2026-11-29 (UTC) by [`scripts/antics/imagegen.mjs`](../../scripts/antics/imagegen.mjs)
(Codex `codex-cli 0.171.0-alpha.13.2`, the MSIX app's bundled CLI, signed in with ChatGPT, built-in ImageGen, one run at a
time), with `build/antics/lexmechanic-master.png` (sha256 `b3bff86232c7d8d1b41ea5d1e304606ca20de7e26424c48f08227172f74bd919`)
first and `build/mechanicus-cute-master.png` (sha256 `7d30eed5e3e9a95ecb49a789a6b342577fe40982f1717510ed5d2473a2240b4a`)
second. Each committed sheet is the ImageGen output copied unchanged (the sha256 below is both the session output's and
the committed file's; every sheet keeps its C2PA `caBX` manifest). No framing or cleanup edit was needed: every kept
generation already met the margin, alpha and anchor rules. No Python processing, hand-painted edits or vector
stand-ins were used.

| Sheet | Playback | ImageGen output (session / file) | Framing edit of | sha256 | Bytes |
| --- | --- | --- | --- | --- | --- |
| `idle.png` | loop, 6 fps, `center` | `01a225f6-157a-70e0-923e-5d326ec9492b/exec-cb7e97d7-0191-4529-957d-b2f78d4f8295.png` | none | `b26e1bb0a9a8d4a437f988c9d9a9ca4eae19bb2822af794ea5d490b45e97d288` | 2,283,781 |
| `walk.png` | loop, 10 fps, `right` | `01a225f6-ee9a-7401-9130-2a46dd87c495/exec-134a86c8-7689-4c86-88a8-b3c1a7711f5e.png` | none | `aed975a88f7f63281ed77798d419235420a58d22bd8979d430403a027cc9036b` | 2,227,204 |
| `run.png` | loop, 14 fps, `right` | `01a225f7-a4f9-7c80-9d2c-83d123156002/exec-099e192c-4ac4-466a-9166-73e4f6990c1f.png` | none | `d0f11c905c1231c0978f0b1ff87ca2b3a877a073d0c322577944acace43495cb` | 2,307,511 |
| `jump.png` | once, 12 fps, `right` | `01a225f8-9936-7350-a8ba-ca305f760530/exec-edd9c468-d240-4225-b938-de4fa922d327.png` | none | `43d404186baab1b2bb03e247c6130ea45acf21004031d2c9ee72cb2bafb57f0b` | 2,186,662 |
| `climb.png` | loop, 8 fps, `center` | `01a225fd-635c-7d42-b6be-8a2be8e75bf4/exec-a08deab2-6894-4723-a3a1-e03dfb5e6207.png` | none | `eccd92fe34426c11c83377265e44124312547031cd472f29eea05f1f5a6e9f32` | 2,177,629 |
| `stumble.png` | once, 8 fps, `center` | `01a225fa-47b8-7f83-8441-d21f03829405/exec-422b1bda-f1ca-4c97-89a0-1d0b8d6dc989.png` | none | `16a274398eaa611c5f21e80d8c5f313b0b7846b53b77bb7d155f81b6093c0f2a` | 2,468,126 |
| `herd.png` | loop, 8 fps, `right` | `01a225fb-3fcb-79e2-906a-a8c8d4a88617/exec-b335e8c0-28de-430c-ac06-6e1c28b848c8.png` | none | `2efebd53b76608e521cc8012f634598cc170cb15a27e604b549eb21940ae94e6` | 2,324,249 |

Rejected and not in the repository: `climb` generation 1, `01a225f9-4ff9-7632-8c4f-32ebf6db931c/exec-d8d8007e-2e44-445a-8e79-870cd1b921b8.png` (sha256 `2f5bc5ba2be4e5131fef06216c0e5dda9d7d7ff61b441f9bbdc4df0af3ff1e5a`):
the raised hand stayed on the same side of the image in frames 1 to 4, so the climb did not alternate, and in frame 6
the quill mechadendrite and scroll rolls reached the top edge of the cell (0 px margin, clipped). The prompt was rewritten
to name the raised hand by side of the image per frame, keep the mechadendrite low and keep the scroll tops 40 px below
the cell top, and the sheet was regenerated.

**ImageGen use: 8 generations, 0 edits** (one generation per atlas, two for `climb`), within the 3 generations and 2
edits allowed per atlas.

### Prompts

Every prompt is the art bible's action-atlas template: the shared text below, then the action paragraph, then the
layout paragraph. The shared text is the template head, the bible's Lexmechanic identity paragraph word for word (the
one its master was generated from), and an anatomy line stating the limbs and the fixed augmetics:

> Use the built-in image_gen tool exactly once. Create a polished 2D six-frame sprite animation atlas of the Lexmechanic. The first attached image is the Lexmechanic's identity master: reproduce this exact character, its silhouette, colours, lenses and props. The second attached image is the mascot master, the reference for the painted chibi style. Lexmechanic identity, chosen to read apart from the red mascot at 64 px: a deep TEAL-GREEN hooded robe (not red) with ivory step-pattern trim and thin brass piping; a flat-topped scholar's cowl with a stack of three small brass reading lenses (monocle stack) over the right eye glowing amber, a single round green lens on the left, a dark gunmetal faceplate with a small vox-grille; a tall brass scroll rack worn on the back holding three rolled parchment blueprints that stick up above the hood (the key silhouette feature); one thin brass quill-tipped mechadendrite arm curling over the shoulder; holding a large open ledger book of blank parchment pages against the chest with both gloved hands; brass belt with small hanging seals; dark boots with brass toe caps. Calm, studious, slightly fussy. Anatomy in EVERY frame: exactly two arms attached at the shoulders inside the wide teal sleeves, each ending in one small dark gloved hand; exactly two short legs attached at the hips under the robe, each ending in one dark boot with a brass toe cap; and exactly one thin brass quill-tipped mechadendrite that always grows from behind the shoulder (never from a hand, hip or chest). The brass scroll rack with its three parchment rolls is always strapped to the back and rises above the cowl. The ledger is always held in a hand or tucked under an arm unless the action says it is stowed. The same cowl, faceplate, lenses (three stacked amber lenses over one eye, one green lens over the other), teal robe, scroll rack and mechadendrite in every frame.

Layout paragraph:

> Layout: canvas exactly 1536x1024 pixels, fully transparent background (every background pixel alpha exactly 0, no haze, no checkerboard, no floor, no shadow), 3 columns by 2 rows of 512x512 cells, exactly one complete full-body Lexmechanic per cell, row-major, the same size and scale in every cell (figure about 380 px tall including the scroll rack), both feet on the same baseline about 450 px from the cell top in grounded frames, every part including props wholly inside its cell with at least 40 px of transparent margin on all sides, nothing crossing a cell border. No text, no letters, no logos. Do not run shell commands, do not write or copy files, and do not use any tool other than image_gen. When done, reply with one line: the generated image's file path.

Action paragraphs (the kept generation of each sheet):

- `idle`: “Action (loop, facing the VIEWER, front three-quarter view, both boots planted on the baseline in every frame, small studious fidgets): 1 standing reading the open ledger held in both hands; 2 the quill mechadendrite dips down and writes on the ledger page; 3 the head tilts to one side, considering, quill raised; 4 one hand turns a page of the ledger while the other holds it; 5 looks up from the ledger, the amber lens stack glowing brighter, quill tapping the cowl; 6 back to reading, shoulders settling. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `walk`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, a brisk fussy scholar's walk cycle, the closed ledger tucked under the left arm, the right arm swinging, the scroll rack bobbing on the back): 1 contact, right boot forward heel down, left boot back; 2 down, weight sinks onto the right boot; 3 passing, left leg swings forward past the right; 4 contact, left boot forward heel down, right boot back; 5 down, weight sinks onto the left boot; 6 passing, right leg swings forward past the left. Both boots show clearly under the robe hem. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `run`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, a hurried flustered run leaning forward, the closed ledger clutched to the chest with the left arm, the right arm pumping, robe hem flapping, the scroll rack jostling): 1 push-off from the left boot, right knee driving up; 2 airborne stride, both boots off the floor, legs split; 3 right boot lands under the body; 4 push-off from the right boot, left knee driving up; 5 airborne stride, legs split the other way; 6 left boot lands under the body. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `jump`: “Action (once, facing RIGHT in side three-quarter view in all six frames, a careful little hop, the closed ledger hugged to the chest with both arms): 1 crouch, both boots planted, knees bent; 2 takeoff, legs extending, toes still on the floor; 3 rising, knees tucked, robe hem fluttering; 4 peak of the jump, body compact, boots well above the baseline; 5 descending, legs reaching down for the landing; 6 landing in a small crouch, both boots planted on the baseline. Feet touch the baseline only in frames 1, 2 and 6. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `climb`: “Action (loop, seen from BEHIND, back to the viewer, climbing an implied vertical ladder that is NOT drawn, the closed ledger strapped to the belt at the hip so both hands are free; the brass scroll rack with its three parchment rolls and the back of the teal cowl are clearly visible; the quill mechadendrite stays curled low beside the shoulder in every frame, never raised above the scroll rolls): 1 the hand on the LEFT side of the image reaches high above the head, the boot on the RIGHT side of the image raised onto a higher rung, the other hand low; 2 pulls up on that left-side hand, the body rising, the right-side boot pushing; 3 the hand on the RIGHT side of the image now reaches high above the head, the boot on the LEFT side of the image raised, the left-side hand low; 4 pulls up on that right-side hand, the left-side boot pushing; 5 both hands grip at shoulder height, both boots together on one rung; 6 both hands reach up together, knees bent ready to push. The raised hand clearly swaps sides between frames 1-2 and frames 3-4. The tops of the scroll rolls stay at least 40 px below the top of the cell in every frame. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `stumble`: “Action (once, facing the VIEWER, front three-quarter view, a comic trip on the robe hem and a fussy recovery): 1 a boot catches the robe hem, lurching forward, arms flung out, ledger clutched in one hand; 2 toppling backward, one boot kicked up, the cowl knocked askew; 3 sitting down hard on the floor, legs out in front, the ledger in the lap, dazed; 4 pushing up onto one knee, one hand on the floor; 5 standing again, brushing dust off the robe with one hand; 6 upright, straightening the cowl, the ledger back in both hands, indignant. Six clearly distinct sequential poses, no repeated or merely shifted frames.”
- `herd`: “Action (loop, facing RIGHT in side three-quarter view in all six frames, both boots planted on the baseline, the lead trying to herd an unruly horde of little helpers off to the right, the ledger held in the left hand or tucked under the left arm): 1 the right arm points firmly forward to the right; 2 the right hand beckons, curling its fingers back toward itself; 3 both hands flap forward in a shooing gesture, the ledger tucked under the arm; 4 both arms flung wide apart in exasperation, ledger in the left hand; 5 an exasperated head-shake, the cowl turned down and away, the right hand on the hip; 6 the quill mechadendrite jabs at the open ledger as if ticking off names, the right index finger wagging sternly. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

The rejected `climb` generation 1 used: “Action (loop, seen from BEHIND, back to the viewer, climbing an implied vertical ladder that is NOT drawn, the closed ledger strapped to the belt at the hip so both hands are free; the brass scroll rack with its three parchment rolls and the back of the teal cowl are clearly visible): 1 right hand reaches high, left boot raised onto a higher rung; 2 pulls up on the right hand; 3 left hand reaches high, right boot raised; 4 pulls up on the left hand; 5 the quill mechadendrite reaches up to hook a rung above the head, both boots together; 6 hauls up, knees bent. Every limb visibly alternates between frames. Six clearly distinct sequential poses, no repeated or merely shifted frames.”

## Inspection and checks

Each sheet was opened and inspected at full size, row by row on a grey ground, and in
`preview/antics/actions.html?role=lexmechanic` on light, dark and backdrop tiles with the static six-frame grid and
foot-anchor lines, at 1024×768 and 1440×900. Every frame shows the master's identity (teal cowl and robe, amber lens stack
and green lens, faceplate, scroll rack with three rolls, quill mechadendrite, ledger, boots with brass caps), two arms
and two legs in place, and no clipping; the six frames of each sheet are distinct poses. Measured per frame (source-local,
row-major):

- `idle`: frames `reading`, `quill-note`, `head-tilt`, `page-turn`, `look-up`, `settle`; foot anchors `448, 448, 448, 449, 449, 450`, fallback `448`; alpha > 16 bounds keep at least 16 px of margin.
- `walk`: frames `right-contact`, `right-down`, `left-passing`, `left-contact`, `left-down`, `right-passing`; foot anchors `483, 484, 484, 478, 478, 478`, fallback `478`; alpha > 16 bounds keep at least 15 px of margin.
- `run`: frames `left-push`, `airborne-split`, `right-land`, `right-push`, `airborne-split-2`, `left-land`; foot anchors `473, 434, 476, 470, 423, 474`, fallback `470`; alpha > 16 bounds keep at least 16 px of margin.
- `jump`: frames `crouch`, `takeoff`, `rising-tuck`, `peak`, `descend`, `landing`; foot anchors `472, 468, 428, 381, 438, 459`, fallback `438`; alpha > 16 bounds keep at least 11 px of margin.
- `climb`: frames `left-reach`, `left-pull`, `right-reach`, `right-pull`, `both-grip`, `both-reach`; foot anchors `480, 477, 477, 480, 478, 436`, fallback `477`; alpha > 16 bounds keep at least 17 px of margin.
- `stumble`: frames `trip`, `topple`, `sit-dazed`, `knee-push`, `dust-off`, `straighten`; foot anchors `481, 482, 481, 479, 476, 476`, fallback `479`; alpha > 16 bounds keep at least 6 px of margin.
- `herd`: frames `point`, `beckon`, `shoo`, `arms-wide`, `head-shake`, `tick-off`; foot anchors `474, 474, 474, 475, 474, 474`, fallback `474`; alpha > 16 bounds keep at least 22 px of margin.

`node scripts/antics/check-atlas.mjs --role lexmechanic src/renderer/src/assets/antics/lexmechanic` passes (canvas,
C2PA, corner alpha, margins, foot anchors and the seven required actions), and
`src/renderer/src/antics/atlases.test.ts` checks the folder against the action table.

## Display-size copies (DM-1174)

The repository holds display-size copies of these sheets, written by `scripts/antics/downscale.mjs` (recipe `antics-box-premultiplied@1`, factor below) from the ImageGen originals. The originals, C2PA manifests intact, are archived in [`antics-art-originals-s6.zip`](https://github.com/davgor/DarkMechanicus/releases/download/antics-art-originals-s6/antics-art-originals-s6.zip) ([art-originals.md](art-originals.md)); the provenance sha256 values above are the originals'. The committed files carry no C2PA manifest; `node scripts/antics/check-atlas.mjs <folder> --originals <zip>` proves each one is the recipe applied to its archived original.

| File | Factor | Original (ImageGen output, archived) sha256 | Committed (display size) sha256 | Size | Bytes (original → committed) |
| --- | --- | --- | --- | --- | --- |
| `climb.png` | 2× | `eccd92fe34426c11c83377265e44124312547031cd472f29eea05f1f5a6e9f32` | `2fb3473cd8c1d3ef5a86f73df0c21029a802b1dc3d814b5e43d9f43d7e711cb1` | 1536×1024 → 768×512 | 2,177,629 → 460,303 |
| `herd.png` | 2× | `2efebd53b76608e521cc8012f634598cc170cb15a27e604b549eb21940ae94e6` | `b2766f5004d3014e2c03e38836784d090958fd4e44468632eb56c95e4272164a` | 1536×1024 → 768×512 | 2,324,249 → 454,414 |
| `idle.png` | 2× | `b26e1bb0a9a8d4a437f988c9d9a9ca4eae19bb2822af794ea5d490b45e97d288` | `5bb75636c6027895d8f0ae60671348b67c2cbf9372c0c78662109ce657f9f06a` | 1536×1024 → 768×512 | 2,283,781 → 415,301 |
| `jump.png` | 2× | `43d404186baab1b2bb03e247c6130ea45acf21004031d2c9ee72cb2bafb57f0b` | `f79c965a94552bf4f58b6dcfbc7dedb8d819135e4ce7257af3d95a5898af02d2` | 1536×1024 → 768×512 | 2,186,662 → 410,084 |
| `run.png` | 2× | `d0f11c905c1231c0978f0b1ff87ca2b3a877a073d0c322577944acace43495cb` | `a6030245880e3c804a762387aa2d9ba4527cfb61c41ae5a9cce40b11b34ee102` | 1536×1024 → 768×512 | 2,307,511 → 478,547 |
| `stumble.png` | 2× | `16a274398eaa611c5f21e80d8c5f313b0b7846b53b77bb7d155f81b6093c0f2a` | `cadc84aedadabbc50213e7f6d946342ac8b2e5e5c03791b11e89d338949a55ff` | 1536×1024 → 768×512 | 2,468,126 → 546,294 |
| `walk.png` | 2× | `aed975a88f7f63281ed77798d419235420a58d22bd8979d430403a027cc9036b` | `107e980dd4790e398fe334ea3cb21f35f403e77465265adeecba78e9b27fb0b3` | 1536×1024 → 768×512 | 2,227,204 → 407,883 |
