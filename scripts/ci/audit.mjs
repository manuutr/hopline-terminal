#!/usr/bin/env node
// `npm audit` with a reviewed allow-list (scripts/ci/audit-allow.json): fails on any advisory at
// moderate or above that is not listed, and on a listed one past its review date, so an exception
// cannot outlive the reason for it. Each entry says why the advisory does not reach this app.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const allow = JSON.parse(readFileSync(new URL('./audit-allow.json', import.meta.url), 'utf8'))
const LEVELS = ['info', 'low', 'moderate', 'high', 'critical']
let out
try {
  out = execFileSync('npm', ['audit', '--package-lock-only', '--json'], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 << 20 })
} catch (e) {
  out = e.stdout // npm audit exits 1 when it finds anything
}
const report = JSON.parse(out)
const today = new Date().toISOString().slice(0, 10)
const failures = []
for (const [name, v] of Object.entries(report.vulnerabilities ?? {})) {
  for (const via of v.via) {
    if (typeof via === 'string') continue // reached through another package, reported there
    if (LEVELS.indexOf(via.severity) < LEVELS.indexOf('moderate')) continue
    const id = via.url?.split('/').pop()
    const entry = allow.find((a) => a.id === id && a.package === name)
    if (!entry) failures.push(`${name}: ${via.severity} ${id} ${via.title}`)
    else if (entry.reviewBy < today) failures.push(`${name}: ${id} is allow-listed only until ${entry.reviewBy}; review it again`)
    else console.log(`allowed ${name} ${id} until ${entry.reviewBy}: ${entry.why}`)
  }
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log('npm audit: nothing at moderate or above outside the allow-list')
