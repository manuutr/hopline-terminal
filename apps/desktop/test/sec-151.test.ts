import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ MessageChannelMain: class {}, utilityProcess: {}, app: { getPath: () => '/tmp' }, BrowserWindow: {}, dialog: {}, ipcMain: {}, shell: {}, nativeImage: {}, protocol: {} }))

/** 1.5.1 security fixes (docs/release-1.5-notes/SECURITY-REVIEW-1.5.md). */

describe('L1: parallel master-password attempts still back off', () => {
  it('many wrong passwords at once hit the wait, and the right one is then refused too', async () => {
    const { Vault } = await import('../src/main/vault/vault')
    const m = new Map<string, string>()
    const keychain = { backend: () => 'fake', available: async () => true, seal: async (b: Buffer) => Buffer.from(b), unseal: async (b: Buffer) => Buffer.from(b) }
    const vault = new Vault({ settings: { getSetting: (k) => m.get(k), setSetting: (k, v) => void (v === null ? m.delete(k) : m.set(k, v)) }, keychain, kdf: { N: 2 ** 10, r: 8, p: 1 }, now: () => 1_000_000 })
    await vault.init()
    await vault.setMode('master', { password: 'correct-horse' })
    vault.lock()
    const r = await Promise.allSettled(Array.from({ length: 30 }, () => vault.unlock('nope-nope')))
    const waits = r.filter((x) => x.status === 'rejected' && /Try again in/.test(String((x.reason as Error).message)))
    expect(waits.length).toBeGreaterThanOrEqual(24)
    await expect(vault.unlock('correct-horse')).rejects.toThrow(/Try again in/)
  })
})
