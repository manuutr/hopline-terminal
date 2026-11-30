import { describe, expect, it } from 'vitest'
import { redact, REDACTED } from '../src'

const SNMP = `config system snmp community
    edit 1
        set name "FgtComm1"
        config hosts
            edit 1
                set name "should-not-matter"
                set ip 10.1.1.1 255.255.255.255
            next
        end
        set events cpu-high mem-low
    next
    edit 2
        set name FgtComm2
    next
end
config system interface
    edit "port1"
        set name "port1-alias"
    next
end`

describe('FortiOS SNMP community', () => {
  it('masks each entry\'s community name, not nested tables or later sections', () => {
    const r = redact(SNMP)
    expect(r.text).not.toContain('FgtComm1')
    expect(r.text).not.toContain('FgtComm2')
    expect(r.text).toContain(`set name ${REDACTED}`)
    expect(r.text).toContain('set name "should-not-matter"')
    expect(r.text).toContain('set name "port1-alias"')
    expect(r.text).toContain('set ip 10.1.1.1 255.255.255.255')
  })
  it('leaves text without the section alone', () => {
    const t = 'config system interface\n    edit "port1"\n        set name "x"\n    next\nend'
    expect(redact(t)).toEqual({ text: t, count: 0 })
  })
})
