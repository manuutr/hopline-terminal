import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { pasteLines } from '../src/renderer/src/lib/paste-lines'

describe('L13: the multi-line paste confirmation sees every line ending', () => {
  it('splits on CRLF, LF and a bare CR alike', () => {
    expect(pasteLines('a\r\nb\nc')).toEqual(['a', 'b', 'c'])
    expect(pasteLines('conf t\rint gi0/1\rshutdown\r')).toEqual(['conf t', 'int gi0/1', 'shutdown'])
    expect(pasteLines('one\r')).toEqual(['one'])
    expect(pasteLines('one')).toEqual(['one'])
  })
  it('the terminal view counts lines with it', () => {
    const src = readFileSync(join(__dirname, '../src/renderer/src/features/terminal/TerminalView.tsx'), 'utf8')
    expect(src).toContain('const lines = pasteLines(text)')
  })
})
