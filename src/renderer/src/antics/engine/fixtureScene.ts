/**
 * A fixture scene for the engine's tests and `scripts/antics/bench.mjs`: a floor, a gantry reached by a ladder, an
 * upper deck one jump from the gantry, a ledge nothing walks to, and a shelf whose only link is beyond jump reach
 * going up (it is still a drop going down).
 */
import type { AnticsScene } from './types'

export const FIXTURE_SCENE: AnticsScene = {
  width: 1600,
  height: 700,
  surfaces: [
    { id: 'floor', kind: 'floor', x: 0, y: 600, width: 1600 },
    { id: 'gantry', kind: 'platform', x: 300, y: 450, width: 400 },
    { id: 'upper', kind: 'platform', x: 760, y: 360, width: 340 },
    { id: 'ledge', kind: 'platform', x: 1150, y: 520, width: 350 },
    { id: 'shelf', kind: 'platform', x: 100, y: 200, width: 160 }
  ],
  ladders: [{ id: 'ladder-main', x: 400, top: 450, bottom: 600 }],
  jumps: [
    { id: 'jump-gantry-upper', a: { surfaceId: 'gantry', x: 680 }, b: { surfaceId: 'upper', x: 790 } },
    { id: 'jump-gantry-shelf', a: { surfaceId: 'gantry', x: 310 }, b: { surfaceId: 'shelf', x: 250 } }
  ],
  stations: [
    { id: 'cogitator-1', surfaceId: 'upper', x: 1000, facing: 'right', allows: ['type', 'inspect'] },
    { id: 'cogitator-repair', surfaceId: 'gantry', x: 550, facing: 'left', allows: ['repair', 'type', 'inspect'] },
    { id: 'crate', surfaceId: 'shelf', x: 180, facing: 'left', allows: ['carry'] },
    { id: 'drill-rig', surfaceId: 'floor', x: 1300, facing: 'right', allows: ['drill'] }
  ],
  herdSpot: { surfaceId: 'floor', x: 700 },
  doors: [
    { id: 'door-left', surfaceId: 'floor', x: 40, facing: 'right' },
    { id: 'door-right', surfaceId: 'floor', x: 1560, facing: 'left' }
  ]
}
