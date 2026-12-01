/**
 * IPC for the TFTP server (`tftp:*`, docs/design/TFTP.md). Every payload is a strict schema
 * (schemas.ts) with no path field; main finds the bind, owns the folder and asks its own native
 * confirmation before anything listens (review B1, B2).
 */
import type { WebContents } from 'electron'
import { handler as h, registerAll, type Handler } from '.'
import * as S from './schemas'
import type { TftpService } from '../tftp/service'

const none = { parse: (): undefined => undefined }

/** Every TFTP handler, by channel (exported for the IPC tests). */
export function tftpHandlers(svc: TftpService<WebContents>): Record<string, Handler> {
  return {
    'tftp:interfaces': h(none, () => svc.interfaces()),
    'tftp:peer': h(S.TftpTabId, (tabId, e) => svc.peer(tabId, e.sender)),
    'tftp:folder': h(none, () => svc.folder()),
    'tftp:chooseFolder': h(none, (_x, e) => svc.chooseFolder(e.sender)),
    'tftp:start': h(S.TftpStart, (req, e) => svc.start(req, e.sender)),
    'tftp:extend': h(none, () => svc.extend()),
    'tftp:stop': h(none, () => svc.stop('stopped by the user')),
    'tftp:status': h(none, () => svc.status())
  }
}

export function registerTftpIpc(svc: TftpService<WebContents>): void {
  registerAll(tftpHandlers(svc))
}
