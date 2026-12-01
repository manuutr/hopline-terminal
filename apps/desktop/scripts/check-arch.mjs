#!/usr/bin/env node
// Usage: node scripts/check-arch.mjs <executable> <x64|arm64>
// Fails unless the packaged executable is built for that CPU. `--smoke` alone cannot tell: Windows
// on Arm runs an x64 build under emulation, so a wrong-arch package would still pass it.
import { closeSync, openSync, readSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** ELF e_machine and PE Machine values (Mach-O builds are checked by electron-builder's own layout). */
const MACHINES = { elf: { 0x3e: 'x64', 0xb7: 'arm64' }, pe: { 0x8664: 'x64', 0xaa64: 'arm64' } }

/** The CPU an ELF or PE executable is built for, from its header bytes; null when unknown. */
export function machineOf(head) {
  if (head.length >= 20 && head[0] === 0x7f && head.toString('latin1', 1, 4) === 'ELF') {
    // e_machine: 16-bit at offset 18, in the file's byte order (EI_DATA: 1 little, 2 big).
    const m = head[5] === 2 ? head.readUInt16BE(18) : head.readUInt16LE(18)
    return MACHINES.elf[m] ?? null
  }
  if (head.length >= 0x40 && head.toString('latin1', 0, 2) === 'MZ') {
    const pe = head.readUInt32LE(0x3c)
    if (pe + 6 > head.length || head.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null
    return MACHINES.pe[head.readUInt16LE(pe + 4)] ?? null
  }
  return null
}

function readHead(file) {
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(4096)
    const n = readSync(fd, buf, 0, buf.length, 0)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [file, want] = process.argv.slice(2)
  if (!file || !['x64', 'arm64'].includes(want)) {
    console.error('usage: check-arch.mjs <executable> <x64|arm64>')
    process.exit(2)
  }
  const got = machineOf(readHead(file))
  if (got !== want) {
    console.error(`${file}: built for ${got ?? 'an unknown CPU'}, expected ${want}`)
    process.exit(1)
  }
  console.log(`arch ok ${want} ${file}`)
}
