import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

/**
 * The Windows update signature check, failing closed (review M7).
 *
 * electron-updater's own check resolves "accepted" (null) both when the installer is signed by the
 * expected publisher and when PowerShell cannot run at all, so on a machine where PowerShell is
 * blocked a signed build would install any installer whose sha512 matches the feed. This one runs
 * the same Authenticode query and returns an error for anything it could not establish: PowerShell
 * missing or failing, output on stderr, unreadable output, an invalid signature, another file, or
 * another publisher. Same contract as electron-updater's `verifyUpdateCodeSignature`: null means
 * verified, a string is the reason the update is refused.
 */
export type ExecFile = (
  file: string,
  args: string[],
  opts: { timeout: number; windowsHide: boolean; env: NodeJS.ProcessEnv },
  cb: (error: Error | null, stdout: string, stderr: string) => void
) => void

/** "CN=Vortrius SpA, O=Vortrius SpA, C=CL" → key/value pairs (quoted values may hold commas). */
export function parseDn(dn: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of dn.match(/(?:[^,"]|"[^"]*")+/g) ?? []) {
    const i = part.indexOf('=')
    if (i < 1) continue
    out.set(part.slice(0, i).trim().toUpperCase(), part.slice(i + 1).trim().replace(/^"(.*)"$/, '$1'))
  }
  return out
}

/** A publisher name (a full DN, or a bare CN) matches the signer's subject. */
export function publisherMatches(name: string, subject: string): boolean {
  const want = parseDn(name)
  const got = parseDn(subject)
  if (want.size) return [...want].every(([k, v]) => got.get(k) === v)
  return got.get('CN') === name
}

export function authenticodeVerifier(exec: ExecFile = execFile as unknown as ExecFile): (publisherNames: string[], file: string) => Promise<string | null> {
  return (publisherNames, file) =>
    new Promise((resolve) => {
      const refuse = (why: string) => resolve(`The update was not installed: ${why}.`)
      if (!publisherNames.length) return refuse('no publisher to check its signature against')
      // Single-quoted PowerShell literal: a quote is doubled. The path is the downloaded file's own.
      const literal = file.replace(/'/g, "''")
      const command = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-AuthenticodeSignature -LiteralPath '${literal}' | ConvertTo-Json -Compress`
      // A broken PSModulePath stops the cmdlet loading (electron-builder#7127): run without it.
      const { PSModulePath: _p, ...env } = process.env
      void _p
      exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', command], { timeout: 20_000, windowsHide: true, env }, (error, stdout, stderr) => {
        if (error) return refuse(`its signature could not be checked (${error.message.slice(0, 200)})`)
        if (String(stderr ?? '').trim()) return refuse('its signature could not be checked (PowerShell reported an error)')
        let data: { Status?: unknown; Path?: unknown; SignerCertificate?: { Subject?: unknown } | null }
        try {
          data = JSON.parse(String(stdout))
        } catch {
          return refuse('its signature could not be checked (unreadable result)')
        }
        if (!data || data.Status !== 0) return refuse('its signature is not valid')
        if (typeof data.Path !== 'string' || win32.normalize(data.Path).toLowerCase() !== win32.normalize(file).toLowerCase()) return refuse('the signature check named another file')
        const subject = data.SignerCertificate?.Subject
        if (typeof subject !== 'string') return refuse('the signature names no publisher')
        if (!publisherNames.some((n) => publisherMatches(n, subject))) return refuse(`it is signed by "${subject.slice(0, 200)}", not by the expected publisher`)
        resolve(null)
      })
    })
}
