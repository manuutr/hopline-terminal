import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false } }))
const { legacyProfile, LEGACY_PRODUCT_NAME, PRODUCT_NAME } = await import('../src/main/legacy-identity')

/** The rename (1.7.0) must not open an existing install empty or with a vault it cannot unseal. */
describe('storage identity after the rename', () => {
  const appData = join('/', 'appdata')
  const legacyDb = join(appData, LEGACY_PRODUCT_NAME, 'hopline.db')
  const newDb = join(appData, PRODUCT_NAME, 'hopline.db')
  const disk = (...files: string[]) => (p: string) => files.includes(p)

  it('an install from before the rename keeps its profile (and so its keychain name)', () => {
    expect(legacyProfile(appData, disk(legacyDb))).toBe(join(appData, 'Hopline Terminal'))
  })

  it('a new install uses the new name', () => {
    expect(legacyProfile(appData, disk())).toBeNull()
  })

  it('an empty folder under the new name does not hide the old profile', () => {
    expect(legacyProfile(appData, disk(legacyDb, join(appData, PRODUCT_NAME)))).toBe(join(appData, 'Hopline Terminal'))
  })

  it('a profile under the new name wins', () => {
    expect(legacyProfile(appData, disk(legacyDb, newDb))).toBeNull()
  })
})
