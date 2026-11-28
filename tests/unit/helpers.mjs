import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const fixture = name => JSON.parse(readFileSync(join(here, '../fixtures', `${name}.json`), 'utf8'))
/** The text the live native approval card shows for a fixture (the r3 plain card, display filter applied by the server). */
export const nativeCommand = name => JSON.parse(readFileSync(join(here, '../fixtures/native', `${name}.native.json`), 'utf8')).command
/** What the server's approval display filter does to a card: runs of 20+ spaces become a marker. */
export const filtered = text => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)

export const TOOL = 'mcp__estie__estmere_qbo_api_preview'
export const previewEvent = (id, fx, tool = TOOL) => ({
  payload: { args: {}, name: tool, result: { result: JSON.stringify({ change_set: fx.text, ledger_change_set: fx.ledger, operation: 'preview', preview_id: id }) }, tool_id: `call-${id}` },
  session_id: 's1',
  type: 'tool.complete'
})
export const id = n => String(n).padStart(2, '0').repeat(16).slice(0, 32).replace(/[^0-9a-f]/g, 'a')

/** A fake Desktop gateway: `approval.pending` / `approval.respond` over a mutable list of pending rows. */
export function fakeGateway({ pending = [], failPending = false } = {}) {
  const calls = []
  const state = { pending: [...pending] }
  const request = async (method, params) => {
    calls.push({ method, params })

    if (method === 'approval.pending') {
      if (failPending) throw new Error(`unknown method ${method}`)

      return { approvals: state.pending.map(r => ({ ...r })) }
    }

    if (method === 'approval.respond') {
      const hit = state.pending.findIndex(r => r.request_id === params.request_id)

      if (hit < 0) return { resolved: 0 }
      state.pending.splice(hit, 1)

      return { resolved: 1 }
    }

    throw new Error(`unexpected ${method}`)
  }

  return { calls, request, state }
}
