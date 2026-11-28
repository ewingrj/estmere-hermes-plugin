// Screenshot harness: the REAL Hermes Desktop transcript (`Thread`, v0.23.4) with the estmere plugin loaded through the app's REAL runtime loader, previews delivered as
// `tool.complete` events, the assistant's message with the directive, and the REAL native approval card parked under it with the text the live card shows. A fake gateway
// answers `approval.pending` / `approval.respond` and asks the batch's approvals one at a time, the way Hermes does. No QuickBooks, no server, no core change.
//   /harness/chat.html?scenario=batch|single|native   (&at=1 selects the item, &dark/light comes from the page's stored theme)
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

const fixtures = import.meta.glob('../tests/fixtures/*.json', { eager: true, import: 'default' }) as Record<string, { ledger: unknown; text: string }>
const natives = import.meta.glob('../tests/fixtures/native/*.native.json', { eager: true, import: 'default' }) as Record<string, { command: string; description: string }>
const params = new URLSearchParams(location.search)
const scenario = params.get('scenario') ?? 'batch'
const names = scenario === 'single' || scenario === 'native' ? ['je-edit'] : ['je-edit', 'credit-memo-recode', 'je-delete', 'memo-only']
const ids = names.map((_, i) => `${(i + 1).toString(16).padStart(2, '0').repeat(16)}`)
const fixture = (name: string) => fixtures[`../tests/fixtures/${name}.json`]
const native = (name: string) => natives[`../tests/fixtures/native/${name}.native.json`]
const filtered = (text: string) => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)
const at = new Date('2026-11-28T09:30:00.000Z')
const meta = { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null }
const fingerprint = (name: string) => /Fingerprint:? ([0-9a-f]+)/.exec(fixture(name).text)![1]

const user = (id: string, text: string) => ({ attachments: [], content: [{ text, type: 'text' }], createdAt: at, id, metadata: { custom: {} }, role: 'user' }) as unknown as ThreadMessage
const previewResult = (i: number) => ({ result: JSON.stringify({ change_set: fixture(names[i]).text, ledger_change_set: fixture(names[i]).ledger, operation: 'preview', preview_id: ids[i] }) })

const directive =
  names.length === 1
    ? `::estmere-changeset{preview_id="${ids[0]}" fingerprint="${fingerprint(names[0])}"}`
    : `::estmere-changeset-batch{preview_ids="${ids.join(',')}" fingerprints="${names.map(fingerprint).join(',')}"}`

const messages: ThreadMessage[] = [
  user('u1', names.length === 1 ? 'Please fix that posted entry as we discussed.' : 'Clean up those four entries from the September review.'),
  {
    content: [
      { text: names.length === 1 ? 'I read the entry and prepared the change.' : `I prepared ${names.length} changes. Nothing is sent to QuickBooks yet; you decide each one below.`, type: 'text' },
      ...names.map((_, i) => ({ args: { client: 'acme-co' }, argsText: '{}', result: previewResult(i), toolCallId: `call-preview-${i}`, toolName: 'mcp__estie__estmere_qbo_api_preview', type: 'tool-call' })),
      { text: `${directive}\n\nSay yes or skip on each one.`, type: 'text' },
      { args: {}, argsText: '{}', toolCallId: 'call-write', toolName: 'mcp__estie__estmere_qbo_api_write', type: 'tool-call' }
    ],
    createdAt: at,
    id: 'a1',
    metadata: meta,
    role: 'assistant',
    status: { type: 'running' }
  } as unknown as ThreadMessage
]

// -- a fake gateway that asks the batch's approvals one at a time ----------------------------------------------------------------
let asked = -1
const pending: Array<{ command: string; request_id: string }> = []
const log: Array<{ method: string; params: unknown }> = []
;(window as unknown as { __log: typeof log }).__log = log

function askNext() {
  asked += 1

  if (asked >= names.length) return

  const command = filtered(native(names[asked]).command)

  pending.push({ command, request_id: `req-${asked + 1}` })
  setApprovalRequest({
    choices: ['once', 'deny'],
    command: native(names[asked]).command,
    description: native(names[asked]).description,
    requestId: `req-${asked + 1}`,
    serverRequestId: `srq-${asked + 1}`,
    sessionId: 's1'
  })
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
      setTimeout(askNext, 900) // Hermes asks the next one after the writer has run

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
      names.forEach((_, i) => emitGatewayEvent({ payload: { args: {}, name: 'mcp__estie__estmere_qbo_api_preview', result: previewResult(i), tool_id: `call-preview-${i}` }, session_id: 's1', type: 'tool.complete' } as never))
      askNext() // the first approval is already waiting when the card is drawn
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
