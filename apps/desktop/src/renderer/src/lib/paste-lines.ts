/**
 * The lines a paste sends, as the device sees them: CR, LF and CRLF all end a line (a bare-CR
 * payload runs as several commands too, review L13). A trailing line break adds no empty line.
 */
export function pasteLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/).filter((l, i, a) => l || i < a.length - 1)
}
