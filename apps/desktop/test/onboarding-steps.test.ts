import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = (f: string) => readFileSync(join(__dirname, '../src/renderer/src/features/onboarding', f), 'utf8')

describe('first run (G8): three short steps', () => {
  it('is privacy, connect, meet Aira, in that order', () => {
    const ids = [...src('FirstRun.tsx').matchAll(/\{ id: '(\w+)', title:/g)].map((m) => m[1])
    expect(ids).toEqual(['privacy', 'connect', 'aira'])
  })

  it('introduces Aira in one sentence-pair, with her avatar, and never takes focus beside the terminal', () => {
    const meet = src('MeetAira.tsx')
    const line = /AIRA_INTRO = '([^']+)'/.exec(meet)![1]!
    expect(line.length).toBeLessThan(100)
    expect(line).toMatch(/Nothing runs without your OK/)
    expect(meet).toMatch(/<Aira state="idle"/)
    expect(meet).not.toMatch(/TODO\(trackB\)/)
    expect(meet).not.toMatch(/autoFocus/)
  })

  it('only a connection from the steps queues Meet Aira (Skip setup never does), and it is not stored', () => {
    const store = src('store.ts')
    expect(store).toMatch(/if \(o\.loaded && !o\.state\.stepsDone\) o\.setMeetAira\(true\)/)
    // The persisted shape is unchanged (main validates it strictly): meetAira lives only in memory.
    const persisted = readFileSync(join(__dirname, '../src/main/ux.ts'), 'utf8')
    expect(persisted).not.toMatch(/meetAira/)
  })
})
