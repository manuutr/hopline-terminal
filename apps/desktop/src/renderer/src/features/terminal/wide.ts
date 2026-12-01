/** Widest a preserved table may be. Real CLI tables stay well under this; anything wider is a long
 *  log line with double spaces in it (FortiOS `execute log display`), and keeping it would make
 *  the terminal canvas wider than Chromium allows, which then downscales and blurs it. */
export const MAX_TABLE_COLS = 512
/** Chromium's largest canvas side; the WebGL drawing buffer is clamped near here. */
const MAX_CANVAS_PX = 16_000

/** How many columns to keep when output is wider than the pane: a detected table (only when it is
 *  table-sized) or the width deep scrollback already has, never wider than the canvas can draw. */
export function preservedCols(tableCols: number, historyCols: number, cellWidth: number, dpr: number): number {
  const canvas = cellWidth > 0 ? Math.floor(MAX_CANVAS_PX / (cellWidth * Math.max(1, dpr))) : MAX_TABLE_COLS
  const limit = Math.min(MAX_TABLE_COLS, canvas)
  return Math.min(Math.max(tableCols <= limit ? tableCols : 0, historyCols), limit)
}
