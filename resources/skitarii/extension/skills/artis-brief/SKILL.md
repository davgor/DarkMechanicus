---
name: artis-brief
description: Turn a 3D asset request into an agreed model brief and prompts for concept images and a four-view turnaround.
---

# Build the brief

Read [brief.schema.json](brief.schema.json). Resolve every required field from the request, its references, the saved-plan context the Magos supplied, or its answers:

- `subject`: identity, function and defining parts of the asset.
- `intendedUse`: where it appears, how it is used and the distance at which its silhouette must read.
- `style` and `references`: shape, proportion, edge treatment and level of detail; list reference names or links, or record an explicit decision to use none as an empty array. Describe observable properties rather than naming a living artist as a style.
- `scale`: overall width, height and depth, measured in metres (convert supplied units).
- `triangleBudget`: maximum triangles in the delivered asset, as a positive integer.
- `materialNotes` and `colourNotes`: materials, finish, palette and where each applies.
- `requiredViews`: agreed render viewpoints such as front, three-quarter and side.
- `deliverableFormat` and `licenceConstraints`: agreed file format and allowed sources, attribution and reuse terms.

Ask instead of guessing for any missing or conflicting field; don't write a partial brief. Return this block as your task result and stop:

```markdown
## Questions for the Magos
1. <One concrete unresolved decision, with options if useful>
```

After all answers arrive, write only the brief data as JSON at `ArtStaging/<asset>/brief.json`. Check its fields, types and units against the schema before reporting the path. Return the concept and turnaround prompts to the Magos; do not claim they were rendered.

## Concept prompt template

> [Subject and intended use] at [scale], constrained by [triangle budget]. [Style, silhouette, proportions and agreed references]. Use [material finishes and palette]. Show the entire asset at a readable three-quarter angle on a neutral background with soft, neutral lighting and no unrelated props. Vary [one agreed design axis] across concepts; keep the other brief constraints fixed. Respect [licence constraints].

## Four-view turnaround prompt template

> Use the selected concept as the single design reference. Provide front, right, back and left orthographic views at the same scale, aligned on one ground line, each with the full asset visible. Preserve silhouette, part count, dimensions, materials and colour placement across views. Use a consistent neutral background and lighting; no perspective, lens distortion, extra elements or redesign. Deliver other agreed render views separately.
