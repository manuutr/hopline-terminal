/**
 * Forks the tftp-host utilityProcess for one run (docs/design/TFTP.md § 2.3). The run is driven over
 * a dedicated MessagePort handed over at fork time: when main dies, the port closes and the host
 * exits (review B7). kill() is SIGTERM; forceKill() is SIGKILL.
 */
import { MessageChannelMain, utilityProcess } from 'electron'
import { join } from 'node:path'
import type { TftpHostToMain } from '@shared/tftp'
import type { TftpHostHandle } from './service'

export function spawnTftpHost(env: Record<string, string>): TftpHostHandle {
  const child = utilityProcess.fork(join(__dirname, 'tftp-host.js'), [], { serviceName: 'Hopline Terminal TFTP Server', stdio: 'ignore', env })
  const { port1, port2 } = new MessageChannelMain()
  child.postMessage(null, [port2])
  port1.start()
  let exited = false
  child.once('exit', () => {
    exited = true
    port1.close()
  })
  return {
    post: (m) => {
      if (!exited) port1.postMessage(m)
    },
    onMessage: (fn) => void port1.on('message', (e) => fn(e.data as TftpHostToMain)),
    onExit: (fn) => void child.once('exit', () => fn()),
    kill: () => {
      if (!exited) child.kill()
    },
    forceKill: () => {
      if (exited || !child.pid) return
      try {
        process.kill(child.pid, 'SIGKILL')
      } catch {
        // Gone already.
      }
    }
  }
}
