import { type ArtProps, useArtIds } from './artParts'

function ArtisDefs({ hood, robe, glow }: { hood: string; robe: string; glow: string }): JSX.Element {
  return (
    <defs>
      <linearGradient id={hood} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" className="ra-stop-artis-lit" /><stop offset="1" className="ra-stop-artis" />
      </linearGradient>
      <linearGradient id={robe} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" className="ra-stop-artis" /><stop offset="1" className="ra-stop-void" />
      </linearGradient>
      <filter id={glow} x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="3" /></filter>
    </defs>
  )
}

/** The Artis: a sculptor tech-priest presenting a glowing wireframe model between raised mechadendrites. */
export function ArtisArt({ size = 160 }: ArtProps): JSX.Element {
  const ids = useArtIds()
  return (
    <svg className="role-art" viewBox="0 0 160 160" width={size} height={size} role="img"
      aria-label="Artis: a violet-hooded sculptor-priest holding a glowing wireframe sphere, with brass sculpting arms">
      <ArtisDefs {...ids} />
      {/* Raised paired sculpting mechadendrites; their brass joints and tips frame the model. */}
      <g fill="none" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M54 78 31 57 20 34 12 24" className="ra-stroke-brass" />
        <path d="M106 78 129 57 140 34 148 24" className="ra-stroke-brass" />
        <path d="M31 57 20 34M129 57 140 34" className="ra-stroke-steel" strokeWidth="2" />
        <circle cx="31" cy="57" r="4" className="ra-brass" stroke="none" />
        <circle cx="129" cy="57" r="4" className="ra-brass" stroke="none" />
        <path d="M12 24 8 14m4 10 8-7" className="ra-stroke-brass-hi" strokeWidth="2" />
        <path d="M148 24c-4-8-2-13 3-16 4 5 3 10-3 16Z" className="ra-brass" stroke="none" />
      </g>
      {/* Robe, ivory step hem, brass belt and tool pouch. */}
      <path d="M53 86 42 103l-5 43q43 10 86 0l-5-43-11-17Z" className="ra-void ra-stroke-ink" strokeWidth="2" />
      <path d="M53 84q27 13 54 0l12 19-7 42q-32 8-64 0l-7-42Z" fill={`url(#${ids.robe})`} className="ra-stroke-ink" strokeWidth="2" />
      <path d="M48 135h64l2 7H46Zm4 8h56l1 5H51Z" className="ra-bone" />
      <path d="M44 115q36 8 72 0l1 7q-37 9-74 0Z" className="ra-brass" />
      <rect x="75" y="116" width="10" height="9" rx="2" className="ra-steel ra-stroke-ink" strokeWidth="1.5" />
      <path d="M106 121h11l3 19h-14Z" className="ra-void ra-stroke-ink" strokeWidth="2" />
      <path d="m110 128 8 4m-8 2 8 4" className="ra-stroke-brass" strokeWidth="2" />
      {/* Tall rounded violet hood and faceplate. */}
      <path d="M47 64Q47 20 80 17q33 3 33 47l-9 26H56Z" fill={`url(#${ids.hood})`} className="ra-stroke-ink" strokeWidth="3" />
      <path d="M47 59q33 8 66 0l-2 8q-31 7-62 0Z" className="ra-bone ra-stroke-ink" strokeWidth="2" />
      <path d="M59 63q21 9 42 0l4 20q-23 13-50 0Z" className="ra-steel ra-stroke-ink" strokeWidth="2" />
      <path d="M66 78q14 6 28 0l-1 6q-13 7-26 0Z" className="ra-void ra-stroke-ink" strokeWidth="1.5" />
      <path d="M55 87 49 97m56-10 6 10" className="ra-stroke-brass" strokeWidth="3" />
      {/* Violet lens and brow projector. */}
      <circle cx="70" cy="69" r="8" className="ra-brass" />
      <circle cx="70" cy="69" r="5" className="ra-artis-glow" />
      <circle cx="70" cy="69" r="3" className="ra-artis-bright" />
      <path d="M91 63 96 55l5 8Z" className="ra-brass ra-stroke-ink" strokeWidth="1.5" />
      <circle cx="96" cy="61" r="2.5" className="ra-artis-bright" />
      {/* Bright, faceted wireframe sphere cupped in both hands. */}
      <circle cx="80" cy="103" r="15" className="ra-artis-glow" filter={`url(#${ids.glow})`} opacity=".7" />
      <circle cx="80" cy="103" r="13" fill="none" className="ra-stroke-artis-bright" strokeWidth="1.8" />
      <ellipse cx="80" cy="103" rx="6" ry="13" fill="none" className="ra-stroke-artis-bright" strokeWidth="1.3" />
      <ellipse cx="80" cy="103" rx="13" ry="5" fill="none" className="ra-stroke-artis-bright" strokeWidth="1.3" />
      <path d="m70 94 20 18m0-18-20 18" fill="none" className="ra-stroke-artis" strokeWidth="1" />
      <path d="M55 96q-7 5-5 12l13 4m42-16q7 5 5 12l-13 4" fill="none" className="ra-stroke-brass" strokeWidth="4" strokeLinecap="round" />
      <path d="M58 124q8-7 15-6m29 6q-8-7-15-6" fill="none" className="ra-stroke-steel" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}
