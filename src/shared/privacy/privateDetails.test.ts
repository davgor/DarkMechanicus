import { describe, expect, it } from 'vitest'
import { findPrivateDetails, withoutPrivateDetails, type PrivacyContext } from './privateDetails'

const SAM: PrivacyContext = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
const WINDOWS: PrivacyContext = { homeDir: 'C:\\Users\\dgorden', userName: 'dgorden' }
const NOBODY: PrivacyContext = { homeDir: '', userName: '', fullName: '' }

/** What was found, as `kind:text`. */
const found = (text: string, context = SAM): string[] =>
  findPrivateDetails(text, context).map(({ start, end, kind }) => `${kind}:${text.slice(start, end)}`)

const ID = `at_${'0123456789abcdefghjkmnpqrs'}`
const REST = 'abcdefABCDEF0123456789'
const JWT = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.${REST}-_x`

describe('the ticket scenarios', () => {
  it('finds a Windows path, user, email and token in one line and names each in its place', () => {
    const text = 'Saved to C:/Users/dgorden/src/app.log by dgorden <d@ex.com> using ghp_0123456789abcdefABCDEF0123456789abcd'
    expect(found(text, WINDOWS)).toEqual([
      'path:C:/Users/dgorden/src/app.log', 'user:dgorden', 'email:d@ex.com', 'token:ghp_0123456789abcdefABCDEF0123456789abcd'
    ])
    expect(withoutPrivateDetails(text, WINDOWS)).toBe('Saved to [hidden path] by [hidden user name] <[hidden email]> using [hidden key]')
  })

  it('finds nothing in a URL with a port or in another user\'s folder', () => {
    expect(found('https://example.com:8443/photos/new and /Users/dgordenson/x', WINDOWS)).toEqual([])
  })
})

describe('tokens', () => {
  it.each([
    `dmg_${'0123456789abcdef'.repeat(4)}`, `${ID}.${REST}${REST}`, `ka_${ID.slice(3)}.${REST}`,
    `ghp_${REST}`, `gho_${REST}`, `ghs_${REST}`, `ghs_${REST}.${REST}.${REST}`, `github_pat_${REST}_${REST}`,
    `sk-${REST}`, `sk-ant-api03-${REST}`, `sk-proj-${REST}`,
    `xoxa-${REST}`, `xoxb-123-${REST}`, `xoxp-${REST}`, `xoxr-${REST}`,
    'AKIAIOSFODNN7EXAMPLE', 'ASIAIOSFODNN7EXAMPLE', `AIza${'a1_-B'.repeat(7)}`, JWT
  ])('finds %s in prose, JSON, an assignment and after a color code or written line break', (token) => {
    expect(found(`use ${token}, please`)).toEqual([`token:${token}`])
    expect(found(JSON.stringify({ value: token }))).toEqual([`token:${token}`])
    expect(found(`KEY=${token}\n`)).toEqual([`token:${token}`])
    expect(found(`\u001b[32m${token}\u001b[0m`)).toEqual([`token:${token}`])
    expect(found(String.raw`done\n${token}`)).toEqual([`token:${token}`])
  })

  it('leaves words that only look like the start of a key', () => {
    expect(found('sk-folding-cube task-0123456789abcdef0123 AKIAlong ghp_short eyJhbGci.x.y AIzaShort')).toEqual([])
  })
})

describe('emails', () => {
  it('finds one whole email whose name reads like a key prefix', () => {
    expect(found('Write to xai-team@example.com.')).toEqual(['email:xai-team@example.com'])
  })

  it('finds an email in JSON, brackets, color and after a written line break', () => {
    expect(found('{"author":"Jo <jo.b+git@mail.example.co.uk>"}')).toEqual(['email:jo.b+git@mail.example.co.uk'])
    expect(found('\u001b[33mjosé@example.com\u001b[0m')).toEqual(['email:josé@example.com'])
    expect(found(String.raw`a\njo@example.com`)).toEqual(['email:jo@example.com'])
  })

  it('leaves packages, handles and decorators', () => {
    expect(found('npm i @scope/pkg vitest@4.1.12 @handle foo@bar')).toEqual([])
  })
})

describe('home paths', () => {
  it.each([
    ['See /Users/sam/src/app.ts.', '/Users/sam/src/app.ts'],
    ['(/home/sam)', '/home/sam'],
    ['cwd:/Users/sam/a, then', '/Users/sam/a'],
    ['open file:///Users/sam/a%20b', '///Users/sam/a%20b'],
    ['{"cwd":"\\/Users\\/sam\\/src"}', '\\/Users\\/sam\\/src'],
    ['{\\"cwd\\":\\"/Users/sam/src\\"}', '/Users/sam/src'],
    ['a\\n/Users/sam/src\\nb', '/Users/sam/src'],
    ['cd /Users/sam/Application\\ Support/x', '/Users/sam/Application\\ Support/x'],
    ['at C:\\Users\\sam\\src\\a.ts:3', 'C:\\Users\\sam\\src\\a.ts'],
    ['at c:/Users/Sam/src', 'c:/Users/Sam/src'],
    ['"C:\\\\Users\\\\sam\\\\src"', 'C:\\\\Users\\\\sam\\\\src'],
    ['ls ~/src/app', '~/src/app'],
    ['ls ~\\src\\app', '~\\src\\app']
  ])('finds the path in %s', (text, path) => {
    expect(found(text)).toEqual([`path:${path}`])
  })

  it('finds a path in colored output, across a color change inside it', () => {
    expect(found('\u001b[90m/Users/sam\u001b[39m done')).toEqual(['path:/Users/sam'])
    expect(found('\\u001b[90m/Users/sam/a')).toEqual(['path:/Users/sam/a'])
    expect(found('/Users/sam/src/\u001b[1mapp.ts\u001b[0m ok')).toEqual(['path:/Users/sam/src/\u001b[1mapp.ts'])
  })

  it('finds every folder of a list', () => {
    expect(found('PATH=/Users/sam/bin:/usr/bin:/home/sam/bin')).toEqual(['path:/Users/sam/bin', 'path:/home/sam/bin'])
  })

  it('finds a home folder kept elsewhere, and one named unlike the account', () => {
    expect(found('in /root/x, not /rooted or /srv/root', { homeDir: '/root', userName: 'admin' })).toEqual(['path:/root/x'])
    expect(found('D:/Profiles/sam/x D:\\Profiles\\sam', { homeDir: 'D:\\Profiles\\sam', userName: 'svc' }))
      .toEqual(['path:D:/Profiles/sam/x', 'path:D:\\Profiles\\sam'])
    expect(found('/Users/svimes/x', { homeDir: '/Users/svimes/', userName: 'sam' })).toEqual(['path:/Users/svimes/x'])
  })

  it('finds a Windows name with a space, and its short name', () => {
    const context = { homeDir: 'C:\\Users\\Sam Vimes', userName: 'Sam Vimes' }
    expect(found('C:\\Users\\Sam Vimes\\a C:\\Users\\SAMVIM~1\\AppData', context))
      .toEqual(['path:C:\\Users\\Sam Vimes\\a', 'path:C:\\Users\\SAMVIM~1\\AppData'])
  })

  it('leaves other people\'s folders, other paths and a lone tilde', () => {
    expect(found('/Users/samuel /Users/sam-old /Users/Shared/x /usr/bin ~ ~5 a~/b x.com/~/y', { ...SAM, userName: 'samx', homeDir: '/Users/samx' })).toEqual([])
    expect(found('/Users/samuel/x')).toEqual([])
  })
})

describe('names', () => {
  it('finds the account and full name as whole words in any case', () => {
    expect(found('Sam and SAM VIMES, not sample, flotsam or sam_x')).toEqual(['user:Sam', 'user:SAM VIMES'])
  })

  it('reads a name\'s signs as they are', () => {
    expect(found('j.b (x) jxb', { homeDir: '', userName: 'j.b' })).toEqual(['user:j.b'])
  })

  it('finds no name or named folder for an empty context', () => {
    expect(found('Sam in /Users/sam', NOBODY)).toEqual([])
    expect(found('C:/x', { homeDir: 'C:\\', userName: '' })).toEqual([])
  })
})

describe('IP addresses', () => {
  it.each([
    ['ping 192.168.1.20.', '192.168.1.20'], ['http://10.0.0.1:80/', '10.0.0.1'], ['[::1]:3000', '::1'],
    ['on fe80::1: done', 'fe80::1'], ['addr:fe80::1', 'fe80::1'], ['interface:fe80::1', 'fe80::1'],
    ['2001:0db8:85a3:0000:0000:8a2e:0370:7334', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'],
    ['a\\nfe80::1', 'fe80::1'], ['::ffff:10.0.0.1', '::ffff:10.0.0.1']
  ])('finds the address in %s', (text, address) => {
    expect(found(text)).toEqual([`ip:${address}`])
  })

  it('leaves versions, times, hardware addresses and code', () => {
    expect(found('1.2.3 1.2.3.4.5 v1.2.3.4 999.1.1.1 12:30:45 aa:bb:cc:dd:ee:ff std::add a::before x :: y 1:2:3:4:5:6:7:8:9 1::2::3 12345::1')).toEqual([])
  })
})

describe('overlaps', () => {
  it('merges them into one find of the stronger kind', () => {
    expect(found(`/Users/sam/${JWT}/x`)).toEqual([`token:/Users/sam/${JWT}/x`])
    expect(found('/Users/sam/sam@example.com/x')).toEqual(['email:/Users/sam/sam@example.com/x'])
    expect(found('sam@example.com')).toEqual(['email:sam@example.com'])
    expect(found('/Users/sam/10.0.0.1')).toEqual(['path:/Users/sam/10.0.0.1'])
  })

  it('answers the same ranges each time it is asked', () => {
    const text = `/Users/sam dmg_${'a'.repeat(64)} ${ID}.${REST}`
    expect(findPrivateDetails(text, SAM)).toEqual(findPrivateDetails(text, SAM))
    expect(findPrivateDetails(text, SAM)).toHaveLength(3)
  })
})

describe('withoutPrivateDetails', () => {
  it('names an address and leaves text without details as it is', () => {
    expect(withoutPrivateDetails('ssh 10.0.0.1 now', SAM)).toBe('ssh [hidden address] now')
    expect(withoutPrivateDetails('Nothing here.', SAM)).toBe('Nothing here.')
    expect(withoutPrivateDetails('', SAM)).toBe('')
  })
})

it('finds a full name kept as "Last, First" in either order', () => {
  const context = { ...SAM, userName: 'svimes', fullName: 'Vimes, Sam' }
  expect(withoutPrivateDetails('by Sam Vimes, or Vimes, Sam', context)).toBe('by [hidden user name], or [hidden user name]')
})

describe('details written encoded', () => {
  const TOKEN = `ghp_${REST}`

  it.each([
    ['https://x.dev/open?file=%2FUsers%2Fsam%2Fnotes.md', 'path:%2FUsers%2Fsam%2Fnotes.md'],
    ['?file=%2fUsers%2fsam%2fmy%20notes.md', 'path:%2fUsers%2fsam%2fmy%20notes.md'],
    ['?next=%252FUsers%252Fsam', 'path:%252FUsers%252Fsam'],
    [String.raw`{"at":"\u002fUsers\u002fsam\u002fa"}`, String.raw`path:\u002fUsers\u002fsam\u002fa`],
    [`?q=token%3D${TOKEN}&page=2`, `token:${TOKEN}`],
    [`?q=key%20${TOKEN}`, `token:${TOKEN}`],
    [String.raw`\u003c${TOKEN}\u003e`, `token:${TOKEN}`],
    [String.raw`\\u003c${TOKEN}`, `token:${TOKEN}`],
    [String.raw`\x3d${TOKEN}`, `token:${TOKEN}`],
    ['?to=jo%40example.com', 'email:jo%40example.com'],
    ['?by=Sam%20Vimes&x=1', 'user:Sam%20Vimes']
  ])('finds the detail in %s', (text, detail) => {
    expect(found(text)).toEqual([detail])
  })

  it('finds a Windows home folder and a name whose letters are encoded as bytes', () => {
    expect(found('?file=C%3A%5CUsers%5Cdgorden%5Capp.log', WINDOWS)).toEqual(['path:C%3A%5CUsers%5Cdgorden%5Capp.log'])
    expect(found('%2FUsers%2Fjos%C3%A9%2Fa', { homeDir: '/Users/josé', userName: 'josé' })).toEqual(['path:%2FUsers%2Fjos%C3%A9%2Fa'])
  })
})

describe('characters of several bytes, and percent signs, written encoded', () => {
  it.each([
    ['three bytes', '山田', '%E5%B1%B1%E7%94%B0'],
    ['four bytes', '𠮷野', '%F0%A0%AE%B7%E9%87%8E']
  ])('finds a home folder whose letters take %s', (_bytes, userName, written) => {
    const path = `%2FUsers%2F${written}%2Fa`
    expect(found(`?file=${path}`, { homeDir: `/Users/${userName}`, userName })).toEqual([`path:${path}`])
  })

  it.each([
    ['two bytes, encoded twice', 'josé', '%252FUsers%252Fjos%25C3%25A9%252Fa'],
    ['two bytes, encoded twice in a plain path', 'josé', '/Users/jos%25C3%25A9/a'],
    ['two bytes, encoded three times', 'josé', '%25252FUsers%25252Fjos%2525C3%2525A9%25252Fa'],
    ['three bytes, encoded twice', '山田', '%252FUsers%252F%25E5%25B1%25B1%25e7%2594%25b0%252Fa'],
    ['three bytes, encoded twice in a plain path', '山田', '/Users/%25E5%25B1%25B1%25E7%2594%25B0/a'],
    ['four bytes, encoded twice', '𠮷野', '%252FUsers%252F%25F0%25A0%25AE%25B7%25E9%2587%258E%252Fa'],
    ['four bytes, encoded twice in a plain path', '𠮷野', '/Users/%25F0%25A0%25AE%25B7%25E9%2587%258E/a']
  ])('hides the whole path of a home folder whose letters take %s', (_bytes, userName, path) => {
    const context = { homeDir: `/Users/${userName}`, userName }
    expect(found(path, context)).toEqual([`path:${path}`])
    expect(withoutPrivateDetails(`?file=${path} ok`, context)).toBe('?file=[hidden path] ok')
  })

  it('still covers what a percent sign that was itself encoded leaves in a path or an address', () => {
    // Read as letters, the bytes are a space that ends both; read as the signs they spell, they are part of them.
    expect(found('%2FUsers%2Fsam%2Fa%25C2%25A0b')).toEqual(['path:%2FUsers%2Fsam%2Fa%25C2%25A0b'])
    expect(found('sam%25C2%25A0x%40example.com')).toEqual(['email:sam%25C2%25A0x%40example.com'])
  })

  it('reads an encoded percent sign before plain text as that sign', () => {
    expect(found('%2FUsers%2Fsam%2F100%25 done, 5%25 of sam')).toEqual(['path:%2FUsers%2Fsam%2F100%25', 'user:sam'])
    expect(found('%2FUsers%2Fsam%2F50%25Cash%2Fb')).toEqual(['path:%2FUsers%2Fsam%2F50%25Cash%2Fb'])
  })

  it('reads no slash from bytes that write it longer than it is', () => {
    expect(found('%C0%AFUsers%C0%AFsam %E0%80%AFUsers%E0%80%AFsam %F0%80%80%AFUsers%F0%80%80%AFsam')).toEqual([])
  })

  it('leaves percentages, broken bytes and other encoded text alone', () => {
    expect(found(String.raw`50% of 100%25, %C3%28 %ED%A0%80 and a%2Fb\u003cdiv\u003e`)).toEqual([])
  })

  it('names the detail in its place and keeps the text around it', () => {
    expect(withoutPrivateDetails('a%2Fb?at=%2FUsers%2Fsam%2Fx;ok', SAM)).toBe('a%2Fb?at=[hidden path];ok')
  })
})

describe('a detail that a space runs through, with characters encoded again', () => {
  const JOSE = { homeDir: '/srv/my people/josé', userName: 'josé', fullName: 'José Ángel Díaz' }

  it.each([
    ['a name', 'Jos%25C3%25A9 %25C3%2581ngel D%25C3%25ADaz', 'user'],
    ['a name whose later words start with plain letters', 'José Ángel D%25C3%25ADaz', 'user'],
    ['a folder with a space in its name', '/srv/my people/jos%25C3%25A9/a', 'path'],
    ['a space after a backslash', String.raw`/srv/my people/jos%25C3%25A9/a\ x/b`, 'path'],
    ['a space after an encoded backslash', '/srv/my people/jos%25C3%25A9/a%5C x/b', 'path'],
    ['a space before a letter encoded once', 'Jos%25C3%25A9 %C3%81ngel D%C3%ADaz', 'user'],
    ['a space before a letter written as code', String.raw`Jos%25C3%25A9 \u00c1ngel D\u00edaz`, 'user'],
    ['a space before the sign an encoded space is read as', 'Jos%25C3%25A9 \ue020Ángel Díaz', 'user'],
    ['two spaces in a row', 'Jos%25C3%25A9  Ángel Díaz', 'user'],
    ['the old Windows home folder', String.raw`C:\Documents and Settings\jos%25C3%25A9\a`, 'path']
  ])('finds %s whole', (_what, text, kind) => {
    expect(found(`on ${text}`, JOSE)).toEqual([`${kind}:${text}`])
  })

  it('finds those far apart in one text, and the plain ones between them', () => {
    const path = '/srv/my people/jos%25C3%25A9/a'
    const words = ' (words) '.repeat(50)
    expect(found(`${path}${words}10.0.0.1${words}${path}`, JOSE)).toEqual([`path:${path}`, 'ip:10.0.0.1', `path:${path}`])
  })

  it('takes no token before a space for one cut short where the text ends', () => {
    expect(found(`%25C3%25A9:${ID}.ab (more)`, JOSE)).toEqual([])
  })
})

it('reads a run of encoded characters longer than a pattern can repeat', () => {
  const text = `${'%2F'.repeat(4_500_000)}Users%2Fsam%2Fa`
  expect(findPrivateDetails(text, SAM)).toEqual([{ start: text.length - '%2F%2F%2FUsers%2Fsam%2Fa'.length, end: text.length, kind: 'path' }])
})
