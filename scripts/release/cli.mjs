#!/usr/bin/env node
// Usage:
//   node scripts/release/cli.mjs stage <dir> <percent>   set stagingPercentage in the feeds (100 removes it)
//   node scripts/release/cli.mjs sums <dir>              write SHA256SUMS.txt
//   node scripts/release/cli.mjs refresh <dir>           fix sha512/size in the feeds after files changed
//   node scripts/release/cli.mjs merge <dir>             merge the Windows arm64 feeds (*.yml.arm64) into latest.yml/beta.yml
//   node scripts/release/cli.mjs legacy <dir>            copy installers under their pre-1.7 names (Hopline-Terminal-…) for old Update buttons
import { existsSync, statSync } from 'node:fs'
import { checksums, legacyCopies, mergeArchFeeds, refreshFeeds, stage } from './lib.mjs'

const USAGE = 'usage: cli.mjs stage <dir> <percent> | sums <dir> | refresh <dir> | merge <dir> | legacy <dir>'
const [cmd, dir, arg] = process.argv.slice(2)

function fail(msg) {
  console.error(msg)
  process.exit(1)
}

if (!cmd || !dir) fail(USAGE)
if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`not a directory: ${dir}`)

try {
  switch (cmd) {
    case 'stage': {
      if (arg === undefined) fail(USAGE)
      const written = stage(dir, arg)
      if (!written.length) fail(`no feed files (latest*.yml, beta*.yml) in ${dir}`)
      const pct = Number(arg)
      for (const f of written) console.log(`${f}: ${pct === 100 ? 'everyone (stagingPercentage removed)' : `stagingPercentage ${pct}`}`)
      break
    }
    case 'legacy': {
      const written = legacyCopies(dir)
      console.log(`legacy names: ${written.length} file(s)`)
      for (const w of written) console.log(w)
      break
    }
    case 'sums': {
      const rows = await checksums(dir)
      console.log(`SHA256SUMS.txt: ${rows.length} file(s)`)
      for (const r of rows) console.log(r)
      break
    }
    case 'refresh': {
      const changed = await refreshFeeds(dir)
      if (!changed.length) console.log('feeds already match the files')
      for (const c of changed) console.log(`updated ${c}`)
      break
    }
    case 'merge': {
      const merged = mergeArchFeeds(dir)
      if (!merged.length) console.log('no arm64 feeds to merge')
      for (const f of merged) console.log(`${f}: arm64 installer added`)
      break
    }
    default:
      fail(USAGE)
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
}
