import { z } from 'zod'
import type { AuditExportResult } from '@shared/types'
import type { AuditLog } from '../db/audit'
import type { EgressLog } from '../egress/store'
import type { PolicyService } from '../policy/policy'
import { writePrivateFile } from '../private-file'
import { handler as h, registerAll, type Handler } from '.'

/**
 * Trust UX and team policy (docs/POLICY.md). The egress log's payloads are decrypted here, in main,
 * only when a row is opened, searched or exported; nothing in them is secret by construction (the
 * request body after redaction: no headers, no API key). Exported for the IPC contract test.
 */

const none = { parse: (): undefined => undefined }
const RowId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
export const EgressQuerySchema = z.object({ search: z.string().max(200).optional(), limit: z.number().int().min(1).max(2000).optional() }).strict()
const Ids = z.array(RowId).max(5000)
export const AuditExportFormatSchema = z.enum(['jsonl', 'md'])

const noAudit = (): never => {
  throw new Error('The audit log is not available.')
}

export interface TrustDeps {
  egress: EgressLog
  policy: PolicyService
  /** Exports are audited, like the backups and sessions exports; also "Verify integrity" and the audit log export. */
  audit?: Pick<AuditLog, 'append'> & Partial<Pick<AuditLog, 'verify' | 'export'>>
  /** A save dialog in main (e2e stubs it). Null: cancelled. */
  saveFile: (defaultName: string) => Promise<string | null>
}

export function trustHandlers(d: TrustDeps): Record<string, Handler> {
  return {
    'egress:list': h(EgressQuerySchema, (q) => d.egress.query(q)),
    'egress:search': h(EgressQuerySchema, (q) => d.egress.search(q)),
    'egress:get': h(RowId, (id) => d.egress.get(id)),
    'egress:stats': h(none, () => d.egress.stats()),
    'egress:export': h(Ids, async (ids) => {
      const file = await d.saveFile(`hopline-egress-${new Date().toISOString().slice(0, 10)}.jsonl`)
      if (!file) return { file: null, rows: 0 }
      const text = await d.egress.exportLines(ids)
      // 0o600 also when it replaces an existing file (a tmp file renamed over it): review M1.
      await writePrivateFile(file, text)
      const rows = text ? text.trimEnd().split('\n').length : 0
      d.audit?.append({
        sessionId: null,
        sessionName: '(model requests)',
        host: '',
        source: 'user',
        command: 'export what left this machine',
        kind: 'export',
        decision: 'executed',
        reason: `exported ${rows} egress row${rows === 1 ? '' : 's'} (redacted request bodies) to ${file}`,
        approver: null,
        durationMs: null,
        bytes: Buffer.byteLength(text),
        redactions: null
      })
      return { file, rows }
    }),
    'policy:info': h(none, () => d.policy.info),
    // Main walks the chain in batches (db/audit.ts), so a large log does not block the window.
    'audit:verify': h(none, () => (d.audit?.verify ? d.audit.verify() : noAudit())),
    'audit:export': h(AuditExportFormatSchema, async (format): Promise<AuditExportResult> => {
      const audit = d.audit?.export ? d.audit : noAudit()
      const file = await d.saveFile(`hopline-audit-${new Date().toISOString().slice(0, 10)}.${format}`)
      if (!file) return { file: null, rows: 0, head: null, verified: false }
      const out = await audit.export!(format)
      await writePrivateFile(file, out.chunks)
      // Audited like every export. This row chains onto the exported head, so the head in the file
      // stays a point on the live chain.
      audit.append({
        sessionId: null,
        sessionName: '(audit log)',
        host: '',
        source: 'user',
        command: 'export audit log',
        kind: 'export',
        decision: 'executed',
        reason: `exported ${out.rows} audit row${out.rows === 1 ? '' : 's'} (${format === 'md' ? 'Markdown' : 'JSON Lines'}, chain ${out.verify.ok ? 'intact' : `broken at row ${out.verify.brokenId}`}, head ${out.head.slice(0, 16)}) to ${file}`,
        approver: null,
        durationMs: null,
        bytes: null,
        redactions: null
      })
      return { file, rows: out.rows, head: out.head, verified: out.verify.ok }
    })
  }
}

export function registerTrustIpc(d: TrustDeps): void {
  registerAll(trustHandlers(d))
}
