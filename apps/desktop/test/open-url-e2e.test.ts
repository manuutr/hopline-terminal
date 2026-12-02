import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))
const { openUrl } = await import('../src/main/open-url')

const wsl = {
  platform: 'linux' as const,
  env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' },
  procVersion: 'Linux version 6.6 microsoft-standard-WSL2',
  executable: (p: string) => p === '/usr/bin/wslview' || p === '/mnt/c/Windows/explorer.exe'
}

describe('openUrl in an e2e build', () => {
  afterEach(() => { delete process.env['NETAIRA_E2E'] })

  it('never starts wslview or explorer.exe: the link goes to the stubbed shell.openExternal', async () => {
    process.env['NETAIRA_E2E'] = '1'
    const ran: string[] = []
    const opened: string[] = []
    await openUrl('https://example.com/y', wsl, async (f) => (ran.push(f), true), async (u) => void opened.push(u))
    expect(ran).toEqual([])
    expect(opened).toEqual(['https://example.com/y'])
  })

  it('a normal run on WSL still uses the Windows browser', async () => {
    const ran: string[] = []
    await openUrl('https://example.com/y', wsl, async (f) => (ran.push(f), true), async () => {})
    expect(ran).toEqual(['/usr/bin/wslview'])
  })
})
