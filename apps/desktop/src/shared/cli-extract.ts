/**
 * Command lines from a model's answer. Pure (no Node, no DOM): main uses it to turn an answer into
 * suggestions it classifies with the guard (agent/suggest.ts), and the renderer's summon card uses
 * the same function to build its Insert buttons, so both see the same commands.
 */

const MAX_LINE = 512

/** A device prompt in front of a command ("core-sw1#show ip int br", "admin@fw> show ..."). */
const PROMPT = /^(?:[\w.:/@()-]{1,64}[#>$%]\s*)+/

/** Fence languages that mean "type this at the device" (the summon rules ask for ```cli). */
export const CLI_FENCE = /^(cli|ios|iosxe|iosxr|nxos|eos|junos|cisco|fortios|panos)$/i

export interface ExtractOptions {
  /**
   * Only fences whose language matches (```cli). Without it every fence counts, plus "RUN: …"
   * lines (suggest mode, where the model has no other way to ask for a command).
   */
  lang?: RegExp
}

/** Command lines from an answer: every line of every fenced block (or only CLI fences), plus "RUN: …" lines. */
export function extractCommandBlocks(text: string, o: ExtractOptions = {}): string[][] {
  const blocks: string[][] = []
  const fence = /```([^\n`]*)\n([\s\S]*?)```/g
  let m: RegExpExecArray | null
  while ((m = fence.exec(text))) {
    if (o.lang && !o.lang.test(m[1]!.trim())) continue
    const lines = m[2]!
      .split('\n')
      .map((l) => l.replace(/\s+$/, '').replace(/^\s+/, ''))
      .map((l) => {
        const stripped = l.replace(PROMPT, '')
        return stripped.trim() ? stripped.trim() : l
      })
      .filter((l) => l && !/^(!|#|\/\/)/.test(l) && l.length <= MAX_LINE)
    if (lines.length) blocks.push(lines)
  }
  if (o.lang) return blocks
  const outside = text.replace(fence, '')
  for (const line of outside.split('\n')) {
    const r = /^\s*RUN:\s*`?([^`]+?)`?\s*$/i.exec(line)
    if (r && r[1]!.length <= MAX_LINE) blocks.push([r[1]!.trim()])
  }
  return blocks
}
