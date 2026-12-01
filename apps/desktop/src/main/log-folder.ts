import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

/**
 * The session-log folder (review H3). Main sets it only from its own folder dialog, and checks it
 * again before "Open logs folder" hands it to the OS: a local directory, never a file, a program or
 * a network share (opening a UNC path on Windows also sends the user's credentials to that server).
 */
export const isUncPath = (p: string): boolean => /^[\\/]{2}/.test(p)

export async function checkLogFolder(p: string): Promise<string> {
  if (!p || p.includes('\0') || !isAbsolute(p) || isUncPath(p)) throw new Error('The log folder must be a folder on this computer')
  const st = await stat(p).catch(() => null)
  if (!st) throw new Error('That log folder does not exist')
  if (!st.isDirectory()) throw new Error('That is not a folder')
  return p
}

/** Open the log folder in the OS file manager, only when it is a local directory. Returns whether it opened. */
export async function openLogFolder(p: string, open: (path: string) => Promise<string>): Promise<boolean> {
  try {
    await checkLogFolder(p)
  } catch {
    return false
  }
  await open(p)
  return true
}
