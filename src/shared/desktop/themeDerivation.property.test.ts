import { describe, expect, it } from 'vitest'
import { ART_TOKENS, contrastFailures, OWN_THEME_CHECKS } from './contrast'
import { deriveTheme, type OwnTheme } from './themeDerivation'

const SEEDS = 500

/** Mulberry32: the same 500 seeds on every run. */
function prng(state: number): () => number {
  let a = state
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A random color whose channels lie between `low` and `high`. */
function randomColor(random: () => number, low = 0, high = 255): string {
  const channel = (): string => Math.round(low + random() * (high - low)).toString(16).padStart(2, '0')
  return `#${channel()}${channel()}${channel()}`
}

/** Half the backgrounds suit their base, as a person would pick them; the other half are any color at all. */
function randomSeed(random: () => number): Pick<OwnTheme, 'base' | 'colors'> {
  const base = random() < 0.5 ? 'dark' : 'light'
  const suited = base === 'dark' ? randomColor(random, 0, 48) : randomColor(random, 225, 255)
  const background = random() < 0.5 ? suited : randomColor(random)
  return { base, colors: { background, text: randomColor(random), accent: randomColor(random), primary: randomColor(random) } }
}

describe('deriveTheme over random seeds', () => {
  it(`passes every pair or carries a fault for each of ${SEEDS} seeds, never a silent failure`, () => {
    const random = prng(1358)
    const silent: unknown[] = []
    let passed = 0
    let refused = 0
    for (let index = 0; index < SEEDS; index++) {
      const seed = randomSeed(random)
      const { tokens, faults } = deriveTheme(seed)
      const failures = contrastFailures({ ...tokens, ...ART_TOKENS }, OWN_THEME_CHECKS)
      if (failures.length > 0 && faults.length === 0) silent.push({ seed, failures })
      if (faults.length > 0) refused++
      else passed++
    }
    expect(silent).toEqual([])
    // Both outcomes happen, so neither half of the rule holds only because it was never tried.
    expect(passed).toBeGreaterThan(SEEDS / 4)
    expect(refused).toBeGreaterThan(SEEDS / 10)
  })
})
