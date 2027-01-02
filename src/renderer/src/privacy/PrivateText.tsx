import { isCovered, usePrivateVersion } from './privateState'

/** What stands in for each kind of words, and the numbers given so far: the same words keep theirs until the app closes. */
const STAND_INS = { email: { name: 'Email', numbers: new Map<string, number>() }, user: { name: 'User', numbers: new Map<string, number>() } }

interface PrivateTextProps {
  kind: keyof typeof STAND_INS
  /** An email address or a user name, whole. */
  children: string
}

/**
 * Words that are private whatever they read, such as a commit's author: `User 1` is drawn in their place while details
 * are hidden, so several on one line stay apart. The words stay in the page, for copying and assistive technology.
 */
export function PrivateText({ kind, children: words }: PrivateTextProps): JSX.Element {
  usePrivateVersion()
  if (!isCovered(words, kind)) return <>{words}</>
  const { name, numbers } = STAND_INS[kind]
  let number = numbers.get(words)
  if (number === undefined) {
    number = numbers.size + 1
    numbers.set(words, number)
  }
  return (
    <span className="private-stand-in" data-private-stand-in={`${name} ${number}`} data-private-kind={kind}>
      <span className="sr-only">{words}</span>
    </span>
  )
}
