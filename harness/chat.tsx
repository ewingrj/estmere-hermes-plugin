// Screenshot harness: the REAL Hermes Desktop transcript (`Thread`, v0.23.4) with the estmere plugin loaded through the app's REAL runtime loader, previews delivered as
// `tool.complete` events, the assistant's message with the directive, and the REAL native approval card parked under it with the text the live card shows. A fake gateway
// answers `approval.pending` / `approval.respond` for the set's one approval, the way Hermes does. No QuickBooks, no server, no core change.
//   /harness/chat.html?scenario=set|single|delete|native   (dark/light comes from the page's stored theme)
// scripts/shoot.mjs drives it. Copy into apps/desktop/harness/ of a Hermes v0.23.4 checkout (scripts/shoot.sh does).
import '../src/styles.css'

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import { Thread } from '../src/components/assistant-ui/thread'
import { RootTooltipProvider } from '../src/components/ui/tooltip'
import { emitGatewayEvent } from '../src/contrib/events'
import { loadRuntimePlugin } from '../src/contrib/runtime-loader'
import type { HermesGateway } from '../src/hermes'
import { ProfileI18nProvider as I18nProvider } from '../src/i18n/profile-provider'
import { $gateway } from '../src/store/gateway'
import { clearApprovalRequest, setApprovalRequest } from '../src/store/prompts'
import { $activeSessionId, $gatewayState } from '../src/store/session'
import { ThemeProvider } from '../src/themes/context'

import pluginSource from './plugin.js?raw'

const fixtures = import.meta.glob('../tests/fixtures/*.json', { eager: true, import: 'default' }) as Record<string, Record<string, unknown> & { change_set: string; fingerprint: string }>
const natives = import.meta.glob('../tests/fixtures/native/*.native.json', { eager: true, import: 'default' }) as Record<string, { command: string; description: string }>
const params = new URLSearchParams(location.search)
const scenario = params.get('scenario') ?? 'set'
// scenario: set (4 changes: edit, credit memo, delete, void) | single (one edit) | delete (one delete) | native (no way to answer from the app)
const name = { delete: 'je-delete', native: 'je-edit', set: 'set-mixed', single: 'je-edit' }[scenario] ?? 'set-mixed'
const id = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const fixture = fixtures[`../tests/fixtures/${name}.json`]
const native = natives[`../tests/fixtures/native/${name}.native.json`]
const filtered = (text: string) => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)
const at = new Date('2026-11-28T09:30:00.000Z')
const meta = { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null }
const many = (fixture.count as number) > 1

const user = (mid: string, text: string) => ({ attachments: [], content: [{ text, type: 'text' }], createdAt: at, id: mid, metadata: { custom: {} }, role: 'user' }) as unknown as ThreadMessage
// The shape the member runtime really sends: the MCP envelope {result: "<json>"} around the gateway's {outcome, reason, data}.
const previewResult = { result: JSON.stringify({ outcome: 'success', reason: 'ok', data: { ...fixture, operation: 'preview', preview_id: id } }) }
const directive = `::estmere-changeset{preview_id="${id}" fingerprint="${fixture.fingerprint}"}`

const messages: ThreadMessage[] = [
  user('u1', many ? 'Clean up those four entries from the September review.' : scenario === 'delete' ? 'Remove the duplicate J-1050.' : 'Please fix that posted entry as we discussed.'),
  {
    content: [
      { text: many ? `I prepared ${fixture.count} changes as one set. Nothing is sent to QuickBooks until you approve.` : 'I read the entry and prepared the change.', type: 'text' },
      { args: { client: 'acme-co' }, argsText: '{}', result: previewResult, toolCallId: 'call-preview', toolName: 'mcp__estie__estmere_qbo_api_preview', type: 'tool-call' },
      { text: `${directive}\n\nApprove or reject it here or on the card below.`, type: 'text' },
      { args: {}, argsText: '{}', toolCallId: 'call-write', toolName: 'mcp__estie__estmere_qbo_api_write', type: 'tool-call' }
    ],
    createdAt: at,
    id: 'a1',
    metadata: meta,
    role: 'assistant',
    status: { type: 'running' }
  } as unknown as ThreadMessage
]

// -- a fake gateway with ONE pending approval for the set, like the real gate ---------------------------------------------------------
const pending: Array<{ command: string; request_id: string }> = []
const log: Array<{ method: string; params: unknown }> = []
;(window as unknown as { __log: typeof log }).__log = log

function ask() {
  pending.push({ command: filtered(native.command), request_id: 'req-1' })
  setApprovalRequest({ choices: ['once', 'deny'], command: native.command, description: native.description, requestId: 'req-1', serverRequestId: 'srq-1', sessionId: 's1' })
}

const gateway = {
  request: async (method: string, p: Record<string, unknown>) => {
    log.push({ method, params: p })

    if (scenario === 'native' && method === 'approval.pending') throw new Error('unknown method approval.pending')

    if (method === 'approval.pending') return { approvals: pending.map(r => ({ ...r })) }

    if (method === 'approval.respond') {
      const hit = pending.findIndex(r => r.request_id === p.request_id)

      if (hit < 0) return { resolved: 0 }
      pending.splice(hit, 1)
      clearApprovalRequest('s1', String(p.request_id))

      return { resolved: 1 }
    }

    throw new Error(`unexpected ${method}`)
  }
}

function Runtime({ children }: { children: React.ReactNode }) {
  const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: true, messages, onNew: async () => {} })

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}

let started = false

function Page() {
  const [ready, setReady] = useState(false)

  useEffect(() => {
    // StrictMode runs effects twice; the scenario must start once.
    if (started) return
    started = true
    void (async () => {
      $gateway.set(gateway as unknown as HermesGateway)
      $gatewayState.set('open' as never)
      $activeSessionId.set('s1')
      await loadRuntimePlugin(pluginSource, 'harness')
      emitGatewayEvent({ payload: { args: {}, name: 'mcp__estie__estmere_qbo_api_preview', result: previewResult, tool_id: 'call-preview' }, session_id: 's1', type: 'tool.complete' } as never)
      ask() // the approval is already waiting when the card is drawn
      setReady(true)
    })()
  }, [])

  return (
    <div data-harness-ready={ready ? 'yes' : 'no'} data-harness-thread="" style={{ margin: '0 auto', maxWidth: 860, padding: 16 }}>
      {ready && (
        <Runtime>
          <Thread sessionId="s1" />
        </Runtime>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <RootTooltipProvider>
          <Page />
        </RootTooltipProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>
)
