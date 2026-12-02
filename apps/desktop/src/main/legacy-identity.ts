import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The product was called Hopline Terminal before 1.7.0. Two things on a user's machine are keyed by
 * the app's name, not by its id:
 * - the profile folder (`<appData>/<name>`: database, vault, scrollback, settings);
 * - the OS keychain entry that seals the vault's data key: "<name> Safe Storage" in the macOS
 *   keychain, the libsecret `application` attribute on Linux. (Windows DPAPI is keyed by the user.)
 * Renaming either would open an install from before the rename empty, or with a vault it can no
 * longer unseal. So an install that already has a profile under the old name keeps that name as
 * its storage identity; everything people see says Netaira (the bundle, the windows, the menus).
 *
 * Electron reads the app name for the keychain after the main script's first synchronous pass (its
 * own init sets the name from package.json the same way), so this module must be the first import
 * of main/index.ts and must not await.
 */
export const PRODUCT_NAME = 'Netaira'
export const LEGACY_PRODUCT_NAME = 'Hopline Terminal'
/** The database file, whose name predates the rename and stays (see docs/ARCHITECTURE.md). */
const DB_FILE = 'hopline.db'

/**
 * The legacy profile folder to keep using, or null for a new install. Decided by the database file,
 * not the folder: Electron may create an empty profile folder under the new name before this runs.
 */
export function legacyProfile(appData: string, exists: (path: string) => boolean): string | null {
  const legacy = join(appData, LEGACY_PRODUCT_NAME)
  if (exists(join(appData, PRODUCT_NAME, DB_FILE))) return null
  return exists(join(legacy, DB_FILE)) ? legacy : null
}

if (app.isPackaged) {
  const legacy = legacyProfile(app.getPath('appData'), existsSync)
  if (legacy) {
    app.setName(LEGACY_PRODUCT_NAME)
    app.setPath('userData', legacy)
    // The name above is storage only: the About panel shows the product's name.
    app.setAboutPanelOptions({ applicationName: PRODUCT_NAME })
  }
}
