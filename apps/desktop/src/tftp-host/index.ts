/**
 * tftp-host: the Electron utilityProcess that runs one TFTP server (docs/design/TFTP.md § 2).
 * Main forks it for a run with a minimal environment and kills it at the end. Its first message
 * from main carries the MessagePort the run is controlled over; when that port closes, the process
 * exits (review B7).
 */
import type { MessagePortMain } from 'electron'
import type { TftpHostToMain } from '@shared/tftp'
import { realClock, runHost } from './runtime'

interface ParentPort {
  once(event: 'message', fn: (e: { data: unknown; ports: MessagePortMain[] }) => void): void
}
const parent = (process as unknown as { parentPort: ParentPort }).parentPort

parent.once('message', (e) => {
  const port = e.ports[0]
  if (!port) return process.exit(0)
  runHost(
    {
      post: (m: TftpHostToMain) => port.postMessage(m),
      onMessage: (fn) => void port.on('message', (ev) => fn(ev.data)),
      onClose: (fn) => void port.on('close', fn)
    },
    { clock: realClock, exit: (code) => process.exit(code) }
  )
  port.start()
})
