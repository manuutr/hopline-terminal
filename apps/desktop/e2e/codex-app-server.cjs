/**
 * A stand-in for `codex app-server` for the e2e shims (JSON-RPC over stdio, Codex CLI 0.172.0
 * shapes): answers initialize, thread/start and turn/start, then hands the turn to the spec's
 * script. `run(turn)` gets { prompt, params, args, emit(method, params), done(status?, error?) }.
 * Exits when stdin closes, like the real server.
 */
module.exports = function serve(run, opts = {}) {
  const args = process.argv.slice(2)
  const thread = 'thread-e2e', turnId = 'turn-e2e'
  const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
  const emit = (method, params = {}) => send({ method, params: { threadId: thread, turnId, ...params } })
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      const m = JSON.parse(line)
      if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'e2e/0.172.0' } })
      else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: thread }, model: (m.params && m.params.model) || opts.model || 'gpt-6.2-sol' } })
      else if (m.method === 'turn/start') {
        send({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
        emit('turn/started', { turn: { id: turnId } })
        const done = (status = 'completed', error) => emit('turn/completed', { turn: { id: turnId, status, error: error ? { message: error } : null, items: [] } })
        Promise.resolve(run({ prompt: m.params.input[0].text, params: m.params, args, emit, done })).catch((e) => done('failed', String(e)))
      }
    }
  })
  process.stdin.on('end', () => process.exit(0))
}
