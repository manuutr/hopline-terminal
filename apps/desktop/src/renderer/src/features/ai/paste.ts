/** The clipboard's text names the image rather than being content: empty, or one word (a URL, a path). */
export function imageWins(text: string): boolean {
  const t = text.trim()
  return !t || !/\s/.test(t)
}
