import { expect, it } from 'vitest'
import { APPROVAL_TEXT_LIMIT, approvalRequest, fieldLines } from './approvalRequest'

it('puts the bypass, the command and the server first, and lets no value or key pass for another field', () => {
  expect(fieldLines({ note: 'x\nBypassSandbox: false', 'a\nb': 1, command: 'ls', BypassSandbox: true }))
    .toBe('BypassSandbox: true\ncommand: "ls"\nnote: "x\\nBypassSandbox: false"\n"a\\nb": 1')
})

it('cuts only past the limit, counts what is missing, and masks before it cuts', () => {
  const whole = 'z'.repeat(APPROVAL_TEXT_LIMIT)
  expect(approvalRequest('command', whole)).toEqual({ kind: 'command', outsideSandbox: false, text: whole, missing: 0 })
  expect(approvalRequest('command', `${whole}tail`, true)).toEqual({ kind: 'command', outsideSandbox: true, text: whole, missing: 4 })
  const split = approvalRequest('command', `${'z'.repeat(APPROVAL_TEXT_LIMIT - 10)}dmg_${'a'.repeat(48)}`)
  expect(split.text).not.toContain('dmg_a')
})
