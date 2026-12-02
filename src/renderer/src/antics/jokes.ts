/**
 * The Antics joke bank: short original lines in the app's Mechanicus parody, never Games Workshop's own text. A dooder
 * says one when its agent has no line fit for a bubble, and now and then in between (`bubbles.ts`). Every line is at most
 * `BUBBLE_MAX` (60) code points, so none is ever cut.
 *
 * - `JOKES`: tacky 40k jokes and Necron pokes, for every dooder but the Techmarine.
 * - `TECHMARINE_LINES`: the Techmarine's own serious voice, terse and deadpan, about duty and the machine spirit. Only
 *   the Techmarine says them, and it never says a joke from `JOKES`.
 */

export const JOKES: readonly string[] = [
  'Praise the Omnissiah, and pass the sacred oil.',
  'Have you tried turning the machine spirit off and on?',
  'This cogitator runs on prayer and spite.',
  'Blessed be the flesh. Mostly the bits I replaced.',
  'Necrons: all that time asleep and still no snooze button.',
  'A Necron walks into a bar. It has been walking since M30.',
  'Necron tomb world? More like Necron nap world.',
  'Necron reanimation protocols: five more minutes, forever.',
  'Ten thousand years of sleep and the Necrons woke up grumpy.',
  'Why did the Necron cross the void? It forgot it was dead.',
  'Chanted the build rite thrice. Still a merge conflict.',
  'The incense is load-bearing. Do not open a window.',
  'Machine spirit, I am not angry. Just disappointed.',
  'My servo-skull ate my homework.',
  'Binharic for "oops" is 01101111 01101111 01110000 01110011.',
  'Error 404: blessing not found.',
  'Rite of Unit Testing: pass, or be recycled.',
  'Do not touch the lever. The lever touches you.',
  'More dakka? Wrong faction. Right energy.',
  'Heresy detected: tabs and spaces in one file.',
  'I would offer you a hand, but it is a mechadendrite.',
  'Rubbing the casing for luck. Also for warmth.',
  'The machine spirit is sulking again.',
  'Who put a grox in the plasma conduit?',
  'One more cog and I achieve enlightenment.',
  'Hymn of compilation, verse four hundred.',
  'In the grim darkness of the far future, there is only lint.',
  'Behold: a gremlin with a wrench and no plan.',
  'The Magos said herd them. Nobody said how.',
  'Sprint goal: survive the sprint.',
  'I have replaced my sense of humour with a gear.',
  'This toaster is a relic. Do not make toast.',
  'Ave Deus Mechanicus! Where did I leave my spanner?',
  'Rad-zone tourism: ten out of ten, glowing review.',
  'Purge the bugs! Not those bugs. Code bugs.',
  'Skitarii do not run. We relocate with purpose.',
  'Logic is a virtue. Ladders are a hazard.',
  'Holy unguent applied. Smell lingers for a century.',
  'The Necrons call it ancient tech. I call it legacy code.',
  'A Necron tried to upgrade. It took sixty million years.',
  'Gremlin census: too many, all of them mine.'
]

export const TECHMARINE_LINES: readonly string[] = [
  'Fault isolated. Commencing the rite of repair.',
  'Machine spirit stable. Return to your posts.',
  'Servo-arm engaged. Stand clear.',
  'This cogitator will serve again.',
  'Diagnosis first. Wrath later.',
  'Necron tech is ancient. Ours still answers.',
  'The rite is complete. The spirit is appeased.',
  'Report the fault. Do not touch the fault.',
  'Duty does not wait for a reboot.',
  'Every bolt in its place. Every spirit at peace.',
  'I do not fix machines. I restore their honour.',
  'Hold the line. I will hold the wrench.',
  'Integrity check passed. Proceed with discipline.',
  'Broken tools fail the faithful. Not on my watch.'
]
