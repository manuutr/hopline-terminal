import { describe, expect, it } from 'vitest'
import { policyPath } from '../src/renderer/src/features/trust/store'

describe('the policy path on screen (second pass, item 6)', () => {
  it('shows the real path, which an administrator has to find', () => {
    expect(policyPath('/etc/netaira/policy.json')).toBe('/etc/netaira/policy.json')
    expect(policyPath('C:\\ProgramData\\Netaira\\policy.json')).toBe('C:\\ProgramData\\Netaira\\policy.json')
    expect(policyPath(undefined)).toBe('')
    expect(policyPath(null)).toBe('')
  })
  it('marks the location an older install used as legacy, keeping the path itself', () => {
    expect(policyPath('/etc/hopline/policy.json')).toBe('/etc/hopline/policy.json (legacy location)')
    expect(policyPath('/Library/Application Support/Hopline/policy.json')).toBe('/Library/Application Support/Hopline/policy.json (legacy location)')
    expect(policyPath('C:\\ProgramData\\Hopline\\policy.json')).toBe('C:\\ProgramData\\Hopline\\policy.json (legacy location)')
  })
})
