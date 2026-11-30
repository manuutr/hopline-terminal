import { useEffect, useState } from 'react'
import { logicalLine, type Block } from '../../lib/blocks'
import type { BlockController } from './controller'

/** A CLI error line, as the device prints it (`% Invalid input detected at '^' marker.`). */
export const DEVICE_ERROR = /^\s*%\s*(Invalid|Incomplete|Ambiguous|Error|Unknown)/i

/**
 * The first error line of a finished block, as rows below its prompt marker (the offset survives
 * scrollback trimming, which moves both), or false when the output has none.
 */
const scanned = new WeakMap<Block, number | false>()

/** The buffer row of the block's first error line (its last wrapped row), if a scan found one. */
export function errorRow(block: Block): number | undefined {
  const at = scanned.get(block)
  return typeof at === 'number' && !block.start.isDisposed ? block.start.line + at : undefined
}

/** Whether the block was scanned already (and so `errorRow` is final). */
export function errorScanned(block: Block): boolean {
  return scanned.has(block)
}

/**
 * Inspect completed output in short idle slices (3 ms each), so a large transcript is never read
 * in one go. Calls `done` once with the result; returns a cancel function.
 */
export function scanBlockError(ctl: BlockController, block: Block, done: (found: boolean) => void): () => void {
  const known = scanned.get(block)
  if (known !== undefined) {
    done(known !== false)
    return () => {}
  }
  const buffer = ctl.term.buffer.active
  let offset = 1
  let pending = 0
  const scan = () => {
    if (block.start.isDisposed || block.end.isDisposed) return
    const until = performance.now() + 3
    let line = block.start.line + offset
    while (line < block.end.line) {
      const row = logicalLine(buffer, line)
      if (DEVICE_ERROR.test(row.text)) {
        scanned.set(block, row.last - block.start.line)
        done(true)
        return
      }
      line = row.last + 1
      if (performance.now() >= until) {
        offset = line - block.start.line
        pending = requestIdleCallback(scan, { timeout: 100 })
        return
      }
    }
    scanned.set(block, false)
    done(false)
  }
  pending = requestIdleCallback(scan, { timeout: 100 })
  return () => cancelIdleCallback(pending)
}

/** Whether the block's output has a CLI error (scanned at idle; false until known). */
export function useBlockError(ctl: BlockController, block?: Block): boolean {
  const [found, setFound] = useState<Block>()
  useEffect(() => {
    if (!block) return
    return scanBlockError(ctl, block, (yes) => yes && setFound(block))
  }, [ctl, block])
  return !!block && (found === block || errorRow(block) !== undefined)
}
