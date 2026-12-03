import './agentRoles.css'
import { type ArtProps, ArtDefs, useArtIds } from './artParts'

const CHEST_TEETH = Array.from({ length: 8 }, (_, index) => index * 45)
/** The servo-arm, rising from the backpack behind the right pauldron and reaching over the helm. */
const SERVO_ARM = 'M118 102 C140 92 150 66 138 46 C130 32 118 26 104 28'

function ServoArm(): JSX.Element {
  return (
    <g>
      <g fill="none" strokeLinecap="round">
        <path className="ra-stroke-steel" strokeWidth="9" d={SERVO_ARM} />
        <path className="ra-stroke-brass" strokeWidth="4" strokeDasharray="5 5" d={SERVO_ARM} />
        <path className="ra-stroke-steel" strokeWidth="4" d="M104 28 L92 18 M104 28 L90 30 M104 28 L96 40" />
      </g>
      <circle className="ra-steel ra-stroke-brass" cx="140" cy="54" r="6" strokeWidth="2.5" />
      <circle className="ra-crimson-lit" cx="140" cy="54" r="2.4" />
    </g>
  )
}

function Armour({ hood, robe }: { hood: string; robe: string }): JSX.Element {
  return (
    <g>
      <path fill={`url(#${robe})`} d="M34 116 L126 116 L134 156 L26 156 Z" />
      <g className="ra-brass">
        {CHEST_TEETH.map((angle) => <rect key={angle} x="78" y="122" width="4" height="5" transform={`rotate(${angle} 80 132)`} />)}
        <circle cx="80" cy="132" r="8" />
      </g>
      <circle className="ra-void" cx="80" cy="132" r="3" />
      <path fill={`url(#${hood})`} d="M12 126 C12 96 30 84 52 86 C62 88 66 98 64 108 L60 130 C44 134 26 134 12 126 Z" />
      <path fill={`url(#${hood})`} d="M148 126 C148 96 130 84 108 86 C98 88 94 98 96 108 L100 130 C116 134 134 134 148 126 Z" />
      <g fill="none" strokeLinecap="round">
        <path className="ra-stroke-brass" strokeWidth="4" d="M15 118 C18 98 32 89 52 89 M145 118 C142 98 128 89 108 89" />
        <path className="ra-stroke-techmarine" strokeWidth="2" d="M22 104 C28 96 36 92 46 92 M138 104 C132 96 124 92 114 92" />
      </g>
      <rect className="ra-steel" x="66" y="92" width="28" height="16" rx="3" />
    </g>
  )
}

function Helm({ hood, glow }: { hood: string; glow: string }): JSX.Element {
  return (
    <g>
      <path fill={`url(#${hood})`} className="ra-stroke-void" strokeWidth="2"
        d="M80 30 C60 30 50 46 50 64 L52 84 C56 96 66 102 80 102 C94 102 104 96 108 84 L110 64 C110 46 100 30 80 30 Z" />
      <g fill="none" strokeLinecap="round">
        <path className="ra-stroke-brass" strokeWidth="5" d="M80 31 L80 50" />
        <path className="ra-stroke-brass" strokeWidth="3" d="M54 58 C64 53 96 53 106 58" />
        <path className="ra-stroke-techmarine" strokeWidth="2" d="M57 46 C62 38 69 34 76 33" />
      </g>
      <path className="ra-void" d="M56 60 L76 63 L74 74 L58 71 Z M104 60 L84 63 L86 74 L102 71 Z" />
      <path className="ra-crimson-lit" filter={`url(#${glow})`} d="M59 63 L73 65 L72 71 L60 69 Z M101 63 L87 65 L88 71 L100 69 Z" />
      <path className="ra-crimson-lit" d="M59 63 L73 65 L72 71 L60 69 Z M101 63 L87 65 L88 71 L100 69 Z" />
      <path className="ra-steel ra-stroke-void" strokeWidth="1.5" d="M68 80 L92 80 L87 98 L73 98 Z" />
      <path className="ra-stroke-void" strokeWidth="1.6" d="M71 85 H89 M72 89.5 H88 M74 94 H86" />
    </g>
  )
}

/**
 * The Techmarine: a power-armoured warrior-engineer of the Adeptus Astartes, helm on, brass-trimmed pauldrons and a
 * servo-arm reaching over his shoulder. Original vector art; every colour is a theme token set in agentRoles.css.
 * Decorative: it always stands beside the word Techmarine, so assistive technology skips it.
 */
export function TechmarineArt({ size = 160 }: ArtProps): JSX.Element {
  const ids = useArtIds()
  return (
    <svg className="role-art" viewBox="0 0 160 160" width={size} height={size} aria-hidden="true" focusable="false">
      <ArtDefs ids={ids} blur={2.5} />
      <circle className="ra-crimson-soft" cx="80" cy="72" r="58" />
      <ServoArm />
      <Armour hood={ids.hood} robe={ids.robe} />
      <Helm hood={ids.hood} glow={ids.glow} />
    </svg>
  )
}
