// Raw JSON-RPC driver against ONE proof runtime (a real member image behind `hermes serve`): one chat, the scripted turn, then (optionally) answer.
//   node drive.mjs <ws url> [approve|deny|none]
// Prints what the runtime really sent: the events of the turn, the pending approval (what approval.pending lists) and the answer's result.
import WebSocket from 'ws'

const [url, answer = 'none'] = process.argv.slice(2)
const ws = new WebSocket(url)
let id = 0
const waiting = new Map()
const events = []
const send = (method, params) =>
  new Promise((resolve, reject) => {
    id += 1
    waiting.set(id, { reject, resolve })
    ws.send(JSON.stringify({ id, jsonrpc: '2.0', method, params }))
  })
const brief = v => JSON.stringify(v).slice(0, 220)

ws.on('message', raw => {
  const msg = JSON.parse(String(raw))

  if (msg.id && waiting.has(msg.id)) {
    const w = waiting.get(msg.id)

    waiting.delete(msg.id)
    msg.error ? w.reject(new Error(brief(msg.error))) : w.resolve(msg.result)
  } else if (msg.method) {
    events.push(msg)

    if (msg.method === 'event') console.log('  event', msg.params.type, msg.params.session_id ?? '', brief(msg.params.payload ?? {}).slice(0, 120))
    else console.log('  server-request', msg.method, brief(msg.params ?? {}).slice(0, 120))
  }
})
await new Promise((resolve, reject) => (ws.on('open', resolve), ws.on('error', reject)))

// The Desktop says so on every connection; without it the runtime fails a server request fast instead of asking the person.
await send('client.capabilities', { server_requests: true })

const created = await send('session.create', {})
const sid = created.session_id

console.log('session', sid, 'stored', created.stored_session_id)
await send('prompt.submit', { session_id: sid, text: 'Please fix that posted journal entry as we discussed.' })

// wait for the approval to be pending
let rows = []

for (let i = 0; i < 40 && !rows.length; i++) {
  await new Promise(r => setTimeout(r, 500))
  rows = (await send('approval.pending', { session_id: sid })).approvals ?? []
}

console.log('approval.pending ->', rows.length, 'row(s)')

for (const r of rows) console.log('  request_id', r.request_id, 'command chars', String(r.command).length, '\n' + String(r.command).split('\n').slice(0, 6).join('\n'))

if (rows.length && answer !== 'none') {
  const res = await send('approval.respond', { all: false, choice: answer === 'approve' ? 'once' : 'deny', request_id: rows[0].request_id, session_id: sid })

  console.log('approval.respond ->', brief(res))
  await new Promise(r => setTimeout(r, 4000))
}

console.log('event types:', [...new Set(events.filter(e => e.method === 'event').map(e => e.params.type))].join(', '))
console.log('server requests:', events.filter(e => e.method !== 'event').map(e => e.method).join(', ') || '(none)')
process.exit(0)
