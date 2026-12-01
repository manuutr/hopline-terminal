/**
 * The tftp-host as a real process (docs/design/TFTP.md § 3, review B7): the runtime is bundled and
 * forked by a stand-in "main"; when that main is SIGKILLed, the host notices its link closing and
 * exits, and its port is free again. Loopback only.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdtempSync, promises as fs, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let work: string
let hostJs: string
let mainJs: string
const children: ChildProcess[] = []

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'hopline-tftp-proc-'))
  const entry = join(work, 'entry.ts')
  const runtime = resolve(__dirname, '../src/tftp-host/runtime.ts')
  writeFileSync(entry, `import { nodeLink, realClock, runHost } from ${JSON.stringify(runtime)}\nrunHost(nodeLink(), { clock: realClock, exit: (c) => process.exit(c), heartbeatMs: 60_000 })\n`)
  const { build } = await import('rolldown')
  await build({
    input: entry,
    platform: 'node',
    resolve: { alias: { '@shared': resolve(__dirname, '../src/shared') } },
    output: { file: join(work, 'host.cjs'), format: 'cjs' },
    logLevel: 'silent'
  })
  hostJs = join(work, 'host.cjs')
  mainJs = join(work, 'main.cjs')
  // The stand-in main: forks the host, starts a run, prints the host's pid and port.
  writeFileSync(
    mainJs,
    `const { fork } = require('node:child_process')
const fs = require('node:fs')
const dir = process.argv[2]
const st = fs.lstatSync(dir, { bigint: true })
const host = fork(${JSON.stringify(hostJs)}, [], { env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
host.on('message', (m) => { if (m.t === 'started') console.log(JSON.stringify({ pid: host.pid, port: m.port })) })
host.send({ t: 'start', bind: '127.0.0.1', port: 0, wildcard: false, allow: ['127.0.0.1'], folder: { path: dir, dev: String(st.dev), ino: String(st.ino) }, receive: false, durationMs: 600000, graceMs: 60000 })
setInterval(() => host.send({ t: 'ping' }), 2000)
`
  )
}, 60_000)

afterAll(async () => {
  for (const c of children) c.kill('SIGKILL')
  await fs.rm(work, { recursive: true, force: true })
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const canBind = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createSocket('udp4')
    s.once('error', () => done(false))
    s.bind({ address: '127.0.0.1', port }, () => {
      s.close()
      done(true)
    })
  })

describe('tftp-host process lifetime', () => {
  it.skipIf(process.platform === 'win32')('exits when main is SIGKILLed, freeing its port', async () => {
    const folder = mkdtempSync(join(work, 'folder-'))
    const main = spawn(process.execPath, [mainJs, folder], { stdio: ['ignore', 'pipe', 'inherit'] })
    children.push(main)
    const { pid, port } = await new Promise<{ pid: number; port: number }>((ok, fail) => {
      const t = setTimeout(() => fail(new Error('host never started')), 15_000)
      main.stdout!.on('data', (d: Buffer) => {
        clearTimeout(t)
        ok(JSON.parse(d.toString().trim().split('\n')[0]!))
      })
    })
    expect(alive(pid)).toBe(true)
    expect(await canBind(port)).toBe(false)
    main.kill('SIGKILL')
    const end = Date.now() + 5000
    while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50))
    expect(alive(pid)).toBe(false)
    expect(await canBind(port)).toBe(true)
  }, 30_000)
})
