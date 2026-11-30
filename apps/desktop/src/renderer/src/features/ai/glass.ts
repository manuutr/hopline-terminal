import type { Terminal } from '@xterm/xterm'
import { isLightBg } from '../terminal/theme'

/**
 * The liquid-glass class for an AI surface over a terminal (styles/ai-glass.css). Glass tints toward
 * the app theme, so over a terminal theme of the opposite brightness (a light app over a dark
 * terminal, or the reverse) it would put mid-grey glass under the text: that case goes solid.
 */
export function glassClass(term: Terminal | undefined, extra = ''): string {
  const bg = term?.options.theme?.background
  const appLight = typeof document !== 'undefined' && !document.documentElement.classList.contains('dark')
  const clash = !!bg && isLightBg(bg) !== appLight
  return ['ai-glass', extra, clash && 'ai-glass-solid'].filter(Boolean).join(' ')
}
