// node scripts/ws-proxy.mjs <listen port>=<upstream ws url> ...      (HERMES_DESKTOP = the checkout's apps/desktop, for its `ws` package)
// A pass-through WebSocket proxy for the live proof only: a headless browser sends an Origin header that `hermes serve` refuses (Electron's main process removes
// it for a dial), so the proof dials the runtime through this proxy, which forwards every frame unchanged and sends none.
import { createRequire } from 'node:module'

const require = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)
const { WebSocket, WebSocketServer } = require('ws')

for (const spec of process.argv.slice(2)) {
  const [port, upstream] = [spec.slice(0, spec.indexOf('=')), spec.slice(spec.indexOf('=') + 1)]
  const server = new WebSocketServer({ host: '127.0.0.1', port: Number(port) })

  server.on('connection', client => {
    const up = new WebSocket(upstream)
    const queue = []

    up.on('open', () => queue.splice(0).forEach(([data, binary]) => up.send(data, { binary })))
    up.on('message', (data, binary) => client.readyState === 1 && client.send(data, { binary }))
    up.on('close', () => client.close())
    up.on('error', () => client.close())
    client.on('message', (data, binary) => (up.readyState === 1 ? up.send(data, { binary }) : queue.push([data, binary])))
    client.on('close', () => up.close())
    client.on('error', () => up.close())
  })
  console.log(`proxy 127.0.0.1:${port} -> ${upstream.replace(/token=[^&]+/, 'token=…')}`)
}
