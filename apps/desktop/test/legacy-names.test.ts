import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Names from before the rename to Netaira (1.7.0) that are stored on users' machines, read by 1.6
 * machines or signed (docs/ARCHITECTURE.md, "Names from before the rename"). The unit tests make
 * their data with today's code, so a sweep that renames one of these passes them all and still
 * breaks every upgrade. This pins each one where it is defined.
 */
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const PINNED: [file: string, literal: string][] = [
  ['electron-builder.config.cjs', "appId: 'dev.hopline.app'"],
  ['src/main/legacy-identity.ts', "LEGACY_STORAGE_NAME = '@hopline/desktop'"],
  ['src/main/legacy-identity.ts', "DB_FILE = 'hopline.db'"],
  ['src/main/index.ts', "'hopline.db'"],
  ['src/main/app-protocol.ts', "APP_HOST = 'hopline'"],
  ['src/main/backup/format.ts', "FORMAT = 'hopline-export'"],
  ['src/main/backup/transfer.ts', "format: 'hopline-data'"],
  ['src/main/backup/sync.ts', "SYNC_FILE = 'hopline-sync.hopline'"],
  ['src/main/secrets/stored-ref.ts', "OP_ENVELOPE = '\\u0000hopline-1password:'"],
  ['src/main/db/audit.ts', "HMAC_INFO = 'hopline:audit-command-hmac:v1'"],
  ['src/main/db/audit.ts', "AUDIT_CHAIN_VERSION = 'hopline-audit-chain/v1'"],
  ['src/main/backups/store.ts', "'hopline:backup-digest:v1'"],
  ['src/main/vault/kdf.ts', "VERIFIER_LABEL = 'hopline-vault-verifier'"],
  ['src/main/vault/kdf.ts', "Buffer.from('hopline-dek-wrap-v1')"],
  ['src/main/policy/policy.ts', "LEGACY_POLICY_ENV = 'HOPLINE_POLICY'"],
  ['../../packages/transports/src/legacy/index.ts', "SELFTEST_DATA = 'hopline ssh-dss self-test'"]
]

describe('names from before the rename stay as they were', () => {
  it.each(PINNED)('%s keeps %s', (file, literal) => {
    expect(src(file)).toContain(literal)
  })

  it('localStorage keys keep the hopline. prefix', () => {
    expect(src('src/renderer/src/main.tsx')).toContain("localStorage.getItem('hopline.reduceMotion')")
    expect(src('src/renderer/src/features/sessions/SessionTree.tsx')).toContain("'hopline.sessionOrder'")
  })
})
