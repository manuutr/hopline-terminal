import { isLoopbackBind } from '@hopline/transports/src/bind'
import type { ForwardSpec } from '@shared/files'
import { dialogText } from '../dialog-text'

type Spec = Pick<ForwardSpec, 'kind' | 'bindHost' | 'bindPort' | 'destHost' | 'destPort'>

/**
 * Port forwards main confirms natively before they start (review M2): every remote forward (the
 * device opens a port whose connections reach a destination from this computer), and every local
 * or SOCKS forward that listens on anything but loopback (reachable from the network). An empty or
 * unusual bind host counts as exposed.
 */
export const forwardNeedsConfirm = (f: Spec): boolean => f.kind === 'R' || !isLoopbackBind(f.bindHost)

const where = (h: string, p: number) => `${h.includes(':') ? `[${h}]` : h || '(every interface)'}:${p}`

/** The native question for a forward on `device` (a session name and host, shown sanitised). */
export function forwardQuestion(f: Spec, device: { name: string; host: string }): { message: string; detail: string } {
  const name = dialogText(device.name, 80)
  const host = dialogText(device.host, 80)
  const bind = where(dialogText(f.bindHost, 80), f.bindPort)
  const dest = f.destHost ? where(dialogText(f.destHost, 80), f.destPort ?? 0) : ''
  if (f.kind === 'R')
    return {
      message: `Open a remote forward on ${name}?`,
      detail: `The device (${host}) listens on ${bind}, and every connection to it is made to ${dest} from this computer. Anyone who can reach that port on the device can reach ${dest} through you.`
    }
  return {
    message: `Open port ${f.bindPort} on this computer to the network?`,
    detail:
      f.kind === 'D'
        ? `This computer listens on ${bind}, which is not loopback, as a SOCKS proxy through ${name} (${host}). Anyone who can reach it can connect anywhere ${host} can reach.`
        : `This computer listens on ${bind}, which is not loopback, and forwards each connection through ${name} (${host}) to ${dest}. Anyone who can reach it can reach ${dest}.`
  }
}
