import { Fragment, type ReactNode } from 'react'
import { Tooltip } from '../../design'
import { citeRow, revealCite } from '../../lib/cite'
import { toast } from '../../lib/notify'
import { CodeExcerpt } from './CodeExcerpt'
import { parseMarkdown, type Align, type Block, type Inline } from './markdown-parse'

/**
 * Assistant answers as Markdown. Builds React elements only (no innerHTML), so model output can
 * never inject markup. Parsing lives in markdown-parse.ts (unit-tested).
 */
const codeClass = 'rounded-sm bg-active px-1 py-px font-mono text-xs text-fg'

/**
 * Inline code that is a line of this session's terminal (lib/cite): a link back to it, so a finding
 * can be checked where the device said it. Anything else stays plain code.
 */
function CodeSpan({ v, tabId }: { v: string; tabId?: string }): React.JSX.Element {
  if (!tabId || citeRow(tabId, v) === null) return <code className={codeClass}>{v}</code>
  return (
    <Tooltip label="Show in terminal">
      <button
        type="button"
        data-cite=""
        onClick={() => { if (!revealCite(tabId, v)) toast('That line is no longer in the terminal', { id: 'cite-gone' }) }}
        className={codeClass + ' select-text underline decoration-fg-subtle decoration-dotted underline-offset-2 hover:decoration-accent focus-visible:decoration-accent'}
      >
        {v}
      </button>
    </Tooltip>
  )
}

function spans(c: Inline[], key: string, tabId?: string): ReactNode[] {
  return c.map((n, i) => {
    const k = `${key}-${i}`
    switch (n.t) {
      case 'text':
        return n.v
      case 'code':
        return <CodeSpan key={k} v={n.v} tabId={tabId} />
      case 'strong':
        return (
          <strong key={k} className="font-semibold text-fg">
            {spans(n.c, k, tabId)}
          </strong>
        )
      case 'em':
        return (
          <em key={k} className="italic">
            {spans(n.c, k, tabId)}
          </em>
        )
      case 'del':
        return (
          <del key={k} className="text-fg-subtle">
            {spans(n.c, k, tabId)}
          </del>
        )
    }
  })
}

const alignClass = (a: Align) => (a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left')

function block(b: Block, k: string, tabId?: string): ReactNode {
  switch (b.t) {
    case 'code':
      return <CodeExcerpt key={k} text={b.v} language={b.lang} tabId={tabId} />
    case 'h':
      return (
        <div key={k} className={`mb-1 mt-3 font-semibold text-fg first:mt-0 ${b.level <= 2 ? 'text-base' : 'text-sm'}`}>
          {spans(b.c, k, tabId)}
        </div>
      )
    case 'ul':
      return (
        <ul key={k} className="my-1.5 list-disc space-y-0.5 pl-5 marker:text-fg-subtle">
          {b.items.map((it, j) => (
            <li key={j}>{spans(it, `${k}-${j}`, tabId)}</li>
          ))}
        </ul>
      )
    case 'ol':
      return (
        <ol key={k} start={b.start} className="my-1.5 list-decimal space-y-0.5 pl-5 marker:text-fg-subtle">
          {b.items.map((it, j) => (
            <li key={j}>{spans(it, `${k}-${j}`, tabId)}</li>
          ))}
        </ol>
      )
    case 'table':
      return (
        <div key={k} className="my-2 overflow-x-auto rounded-md border border-line">
          <table className="w-full border-collapse text-xs leading-[1.45]">
            <thead className="bg-active/60">
              <tr>
                {b.head.map((c, j) => (
                  <th key={j} scope="col" className={`whitespace-nowrap border-b border-line px-2.5 py-1.5 font-semibold text-fg ${alignClass(b.align[j] ?? null)}`}>
                    {spans(c, `${k}-h${j}`, tabId)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, ri) => (
                <tr key={ri} className="border-b border-line/60 last:border-b-0">
                  {r.map((c, j) => (
                    <td key={j} className={`px-2.5 py-1.5 align-top ${j === 0 ? 'whitespace-nowrap text-fg' : ''} ${alignClass(b.align[j] ?? null)}`}>
                      {spans(c, `${k}-${ri}-${j}`, tabId)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'quote':
      return (
        <blockquote key={k} className="my-2 border-l-2 border-line-strong pl-3 text-fg-subtle">
          {b.c.map((x, j) => block(x, `${k}-${j}`, tabId))}
        </blockquote>
      )
    case 'hr':
      return <hr key={k} className="my-3 border-line" />
    case 'p':
      return (
        <p key={k} className="my-1.5 first:mt-0">
          {b.lines.map((l, j) => (
            <Fragment key={j}>
              {j > 0 && <br />}
              {spans(l, `${k}-${j}`, tabId)}
            </Fragment>
          ))}
        </p>
      )
  }
}

export function Markdown({ text, tabId }: { text: string; tabId?: string }): React.JSX.Element {
  return <div className="selectable text-sm leading-[1.6] text-fg-muted">{parseMarkdown(text).map((b, i) => block(b, String(i), tabId))}</div>
}
