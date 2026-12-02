import { describe, expect, it } from 'vitest'
import { type CultJobVerdictView, jobInputSchema, jobResumeInputSchema, jobState, jobVerdictInputSchema } from './jobs'

type Verdict = Pick<CultJobVerdictView, 'kind' | 'verdict' | 'resumeSha256' | 'createdAt'>

const SHA1 = '1'.repeat(64)
const SHA2 = '2'.repeat(64)
const open = { withdrawnReason: null }
const keep = (createdAt = 't1'): Verdict => ({ kind: 'recruiter', verdict: 'keep', resumeSha256: null, createdAt })
const reject = (createdAt = 't1'): Verdict => ({ kind: 'recruiter', verdict: 'reject', resumeSha256: null, createdAt })
const check = (verdict: 'verified' | 'refuted', sha: string, createdAt: string): Verdict => ({ kind: 'fact_check', verdict, resumeSha256: sha, createdAt })
const rev1 = { revision: 1, sha256: SHA1 }
const rev2 = { revision: 2, sha256: SHA2 }

describe('jobState: before a resume', () => {
  it('is withdrawn whenever a withdrawn reason is set, whatever else was said', () => {
    expect(jobState({ withdrawnReason: 'Posting closed.' }, [keep(), check('verified', SHA1, 't3')], [rev1])).toBe('withdrawn')
  })

  it('is a candidate with no recruiter verdict, even with a stray fact check', () => {
    expect(jobState(open, [], [])).toBe('candidate')
    expect(jobState(open, [check('verified', SHA1, 't1')], [])).toBe('candidate')
  })

  it('is rejected by a recruiter reject, final even when a keep follows it', () => {
    expect(jobState(open, [reject()], [])).toBe('rejected')
    expect(jobState(open, [reject('t1'), keep('t2')], [rev1])).toBe('rejected')
    expect(jobState(open, [keep('t1'), reject('t2'), check('verified', SHA1, 't3')], [rev1])).toBe('rejected')
  })

  it('is resume_pending once kept with no resume', () => {
    expect(jobState(open, [keep()], [])).toBe('resume_pending')
  })
})

describe('jobState: fact checks of the latest resume', () => {
  it('is fact_check_pending while the latest resume has no fact check', () => {
    expect(jobState(open, [keep()], [rev1])).toBe('fact_check_pending')
  })

  it('is ready when the latest resume is verified, and refuted when it is refuted', () => {
    expect(jobState(open, [keep(), check('verified', SHA1, 't2')], [rev1])).toBe('ready')
    expect(jobState(open, [keep(), check('refuted', SHA1, 't2')], [rev1])).toBe('refuted')
  })

  it('goes stale: rev 1 verified, then rev 2 recorded, is fact_check_pending until rev 2 is checked', () => {
    const verdicts = [keep(), check('verified', SHA1, 't2')]
    expect(jobState(open, verdicts, [rev1, rev2])).toBe('fact_check_pending')
    expect(jobState(open, verdicts, [rev2, rev1])).toBe('fact_check_pending')
    expect(jobState(open, [...verdicts, check('verified', SHA2, 't3')], [rev1, rev2])).toBe('ready')
  })

  it('lets the newest check of the latest resume decide', () => {
    expect(jobState(open, [keep(), check('refuted', SHA1, 't2'), check('verified', SHA1, 't3')], [rev1])).toBe('ready')
    expect(jobState(open, [keep(), check('verified', SHA1, 't3'), check('refuted', SHA1, 't2')], [rev1])).toBe('ready')
    expect(jobState(open, [keep(), check('verified', SHA1, 't2'), check('refuted', SHA1, 't2')], [rev1])).toBe('refuted')
  })
})

const JOB = {
  company: 'Acme',
  title: 'Engineer',
  url: 'https://acme.example/jobs/1',
  location: 'Berlin',
  remote: 'hybrid',
  salaryText: '€80k–€95k',
  salaryMin: 80_000,
  salaryMax: 95_000,
  currency: 'EUR',
  source: 'Company careers page',
  matchRationale: 'Matches the charter roles.',
  evidence: 'Posting text.'
}

describe('job input schemas', () => {
  it('accepts a job and defaults an unstated salary range and currency to null', () => {
    expect(jobInputSchema.parse(JOB)).toEqual(JOB)
    const { salaryMin: _min, salaryMax: _max, currency: _currency, ...bare } = JOB
    expect(jobInputSchema.parse(bare)).toMatchObject({ salaryMin: null, salaryMax: null, currency: null })
  })

  it('refuses a non-http link, an unknown remote kind, a reversed salary range and a blank rationale', () => {
    expect(jobInputSchema.safeParse({ ...JOB, url: 'file:///etc/passwd' }).success).toBe(false)
    expect(jobInputSchema.safeParse({ ...JOB, remote: 'moon' }).success).toBe(false)
    expect(jobInputSchema.safeParse({ ...JOB, salaryMin: 100_000 }).error?.issues[0]?.path).toEqual(['salaryMax'])
    expect(jobInputSchema.safeParse({ ...JOB, matchRationale: '  ' }).success).toBe(false)
  })

  it('pairs each verdict kind with its own verdicts, and a fact check with the resume hash', () => {
    expect(jobVerdictInputSchema.safeParse({ kind: 'recruiter', verdict: 'keep', reason: 'Fits.' }).success).toBe(true)
    expect(jobVerdictInputSchema.safeParse({ kind: 'recruiter', verdict: 'verified', reason: 'Fits.' }).success).toBe(false)
    expect(jobVerdictInputSchema.safeParse({ kind: 'fact_check', verdict: 'refuted', resumeSha256: SHA1, reason: 'Invented.' }).success).toBe(true)
    expect(jobVerdictInputSchema.safeParse({ kind: 'fact_check', verdict: 'verified', reason: 'Ok.' }).success).toBe(false)
    expect(jobVerdictInputSchema.safeParse({ kind: 'fact_check', verdict: 'keep', resumeSha256: SHA1, reason: 'Ok.' }).success).toBe(false)
  })

  it('takes a resume revision with its hash and change summary', () => {
    expect(jobResumeInputSchema.safeParse({ path: '/w/r.md', sha256: SHA1, changeSummary: 'Led with Go.' }).success).toBe(true)
    expect(jobResumeInputSchema.safeParse({ path: '/w/r.md', sha256: 'abc', changeSummary: 'Led with Go.' }).success).toBe(false)
  })
})
