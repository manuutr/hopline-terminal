import { describe, expect, it, vi } from 'vitest'

/**
 * The WSL opener builds POSIX paths whatever the host's path module is: on a Windows CI runner
 * node:path is path.win32 (';' and '\'), which broke the WSL link tests there. This runs the
 * opener with node:path swapped for win32, so the check holds on every platform.
 */
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof import('node:path')>('node:path')
  return { ...actual.win32, posix: actual.posix, win32: actual.win32, default: actual.win32 }
})
vi.mock('electron', () => ({ shell: { openExternal: async () => {} } }))

const { urlOpeners } = await import('../src/main/open-url')

describe('WSL link opener on a host with Windows paths', () => {
  it('finds wslview and explorer.exe on a POSIX PATH', () => {
    const url = 'https://github.com/login/device'
    const env = { platform: 'linux' as const, env: { PATH: '/usr/bin:/mnt/c/WINDOWS', WSL_DISTRO_NAME: 'Ubuntu' }, procVersion: '', executable: (p: string) => ['/usr/bin/wslview', '/mnt/c/WINDOWS/explorer.exe'].includes(p) }
    expect(urlOpeners(url, env)).toEqual([['/usr/bin/wslview', [url]], ['/mnt/c/WINDOWS/explorer.exe', [url]]])
  })
})
