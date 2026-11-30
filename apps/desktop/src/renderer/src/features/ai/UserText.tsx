/** The user's line in the thread: plain text, with `backticked` spans set in mono (explain intents name the command). */
export function UserText({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(`[^`\n]+`)/g)
  return (
    <div className="selectable whitespace-pre-wrap">
      {parts.map((p, i) =>
        p.length > 2 && p.startsWith('`') && p.endsWith('`') ? (
          <code key={i} className="font-mono text-[0.92em] text-fg">
            {p.slice(1, -1)}
          </code>
        ) : (
          p
        )
      )}
    </div>
  )
}
