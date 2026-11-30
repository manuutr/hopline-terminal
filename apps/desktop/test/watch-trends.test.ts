import { describe, expect, it } from 'vitest'
import { fmtDelta, readNumbers, sparkPoints, trends } from '../src/renderer/src/features/device/trends'

const ifc = (inErr: number, crc: number, rate: number) =>
  [
    'GigabitEthernet1/0/1 is up, line protocol is up (connected)',
    '  Hardware is Gigabit Ethernet, address is 0011.2233.4455',
    '  Last input 00:00:01, output 00:00:00, output hang never',
    `  5 minute input rate ${rate} bits/sec, 2 packets/sec`,
    `     ${inErr} input errors, ${crc} CRC, 0 frame, 0 overrun, 0 ignored`,
    '  uptime is 1 week, 2 days, 3 hours'
  ].join('\n')

const bgp = (msgs: number, pfx: number, other = 7) =>
  [
    'Neighbor        V           AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd',
    `10.0.0.2        4        65001 ${msgs}     1240        5    0    0 01:02:03       ${pfx}`,
    `10.0.0.3        4        65002     900      901        5    0    0 3d04h           ${other}`
  ].join('\n')

describe('watch trends', () => {
  it('matches a line across reads with its digits masked, but keeps addresses and interface names', () => {
    const a = readNumbers(bgp(1234, 12))
    const b = readNumbers(bgp(1300, 14))
    expect([...a.keys()]).toEqual([...b.keys()])
    // Two neighbors stay two rows: their addresses are not masked.
    expect(new Set([...a.values()].map((p) => p.label.split(' ')[0]))).toEqual(new Set(['10.0.0.2', '10.0.0.3']))
  })

  it('labels a table cell by its interface or first token and its column header', () => {
    const rows = trends([bgp(1234, 12), bgp(1300, 14)])
    expect(rows.map((r) => r.label).sort()).toEqual(['10.0.0.2 MsgRcvd', '10.0.0.2 State/PfxRcd'])
    const pfx = rows.find((r) => r.label.endsWith('PfxRcd'))!
    expect(pfx.value).toBe(14)
    expect(pfx.delta).toBe(2)
    expect(pfx.warn).toBe(false)
  })

  it('labels a counter by the words around it and the interface block it is in', () => {
    const rows = trends([ifc(0, 0, 1000), ifc(3, 0, 1000)])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ label: 'GigabitEthernet1/0/1 input errors', value: 3, delta: 3, warn: true })
  })

  it('does not track clock parts, and marks only rising error-style counters as warn', () => {
    const rows = trends([ifc(5, 2, 1000), ifc(4, 2, 2000)])
    expect(rows.map((r) => r.label).sort()).toEqual(['GigabitEthernet1/0/1 input errors', 'GigabitEthernet1/0/1 input rate bits/sec'])
    expect(rows.every((r) => !r.warn)).toBe(true)
    expect(trends([ifc(0, 0, 1).replace('1 week', '2 week'), ifc(0, 0, 1)])).toEqual([])
  })

  it('puts the most recent change first and keeps at most six rows', () => {
    const reads = [bgp(1, 1), bgp(1, 2), bgp(1, 2), bgp(2, 2)]
    const rows = trends(reads)
    expect(rows[0]!.label).toBe('10.0.0.2 MsgRcvd')
    expect(rows[1]).toMatchObject({ label: '10.0.0.2 State/PfxRcd', delta: 0, changedAt: 1 })
    const wide = Array.from({ length: 3 }, (_, r) => Array.from({ length: 10 }, (_, i) => `Gi1/0/${i} ${r * i}`).join('\n'))
    expect(trends(wide)).toHaveLength(6)
  })

  it('keeps the last 20 reads as the series, oldest first', () => {
    const reads = Array.from({ length: 25 }, (_, i) => bgp(100 + i, 10))
    const [row] = trends(reads)
    expect(row!.series).toHaveLength(20)
    expect(row!.series[0]).toBe(105)
    expect(row!.series.at(-1)).toBe(124)
  })

  it('needs two reads and a moving number', () => {
    expect(trends([bgp(1, 1)])).toEqual([])
    expect(trends([bgp(1, 1), bgp(1, 1)])).toEqual([])
    expect(trends(['no numbers here', 'none'])).toEqual([])
  })

  it('draws a sparkline in the box, flat in the middle, gaps skipped', () => {
    expect(sparkPoints([1, 1, 1])).toBe('0,6 20,6 40,6')
    expect(sparkPoints([0, NaN, 10])).toBe('0,11 40,1')
    expect(sparkPoints([])).toBe('')
  })

  it('formats deltas with a real minus sign', () => {
    expect(fmtDelta(1200)).toBe('+1,200')
    expect(fmtDelta(-3)).toBe('−3')
    expect(fmtDelta(0)).toBe('±0')
  })
})
