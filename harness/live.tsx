// LIVE harness: the REAL Hermes Desktop renderer pieces (Thread, native approval stack, composer.top slot, plugin runtime loader, gateway registry and its
// `requestGatewayForAgent` pool, the real `HermesGateway` client) against TWO REAL member-runtime containers (the production image, `hermes serve`, the real MCP
// trust gate and approval-card code), each with a scripted model and a fake Estie MCP server (a recorded $0 preview; nothing is sent anywhere).
// Only Electron is replaced: a small `window.hermesDesktop` bridge hands the app the two connections' sockets.
//   /harness/live.html?plugin=new|old&focus=same|other&a=<ws url of connection A>&b=<ws url of connection B>
// Connection A is the app's ACTIVE gateway and shows its chat in the main pane (Thread + native approval stack + composer). Connection B is the second
// connection, open in the same app, with its own chat in a second pane. `focus=other` makes the app's focused/active session the chat on B (what the re-test had).
// scripts/shoot-live.mjs drives it.
import '../src/styles.css'

import { AssistantRuntimeProvider, type ThreadMessage, useExternalStoreRuntime } from '@assistant-ui/react'
import { atom } from 'nanostores'
import { StrictMode, useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'

import { ComposerTopSlot } from '../src/app/chat/composer/composer-top-slot'
import { PRIMARY_SESSION_VIEW, SessionViewProvider } from '../src/app/chat/session-view'
import { Thread } from '../src/components/assistant-ui/thread'
import { RootTooltipProvider } from '../src/components/ui/tooltip'
import { emitGatewayEvent } from '../src/contrib/events'
import { loadRuntimePlugin } from '../src/contrib/runtime-loader'
import { ProfileI18nProvider as I18nProvider } from '../src/i18n/profile-provider'
import { $gateway, configureGatewayRegistry, ensureGatewayForAgent, requestGatewayForAgent } from '../src/store/gateway'
import { approvalKindFields, receiveApprovalRequest } from '../src/store/prompts'
import { rememberServerRequest } from '../src/store/server-requests'
import { $activeSessionId, $gatewayState } from '../src/store/session'
import { ThemeProvider } from '../src/themes/context'

import newPlugin from './plugin.js?raw'
import oldPlugin from './plugin-old.js?raw'

const q = new URLSearchParams(location.search)
const WS = { 'conn-a': q.get('a') ?? '', 'conn-b': q.get('b') ?? '' } as Record<string, string>
const which = q.get('plugin') === 'old' ? 'old' : q.get('plugin') === 'none' ? 'none' : 'new'
const focus = q.get('focus') === 'other' ? 'other' : 'same'
// directive=1: the assistant writes its `::estmere-changeset{…}` line AFTER the approval is already pending (what the re-test's model did, after the refusal)
const directive = q.get('directive') === '1'
const at = new Date('2026-11-29T15:00:00.000Z')
const meta = { custom: {}, steps: [], unstable_annotations: [], unstable_data: [], unstable_state: null }
const str = (v: unknown) => (typeof v === 'string' ? v : '')

// -- a tiny Electron bridge: the two connections, as the registry would list them ---------------------------------------------------
const routes = ['conn-a', 'conn-b'].map((connectionId, i) => ({ connectionId, mode: 'remote', primary: i === 0 ? true : undefined, profile: 'default', targetProfile: 'default' }))

;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
  getConnectionFor: async ({ connectionId }: { connectionId: string }) => ({ baseUrl: 'http://127.0.0.1', connectionId, mode: 'remote', token: '', wsUrl: WS[connectionId] }),
  getGatewayWsUrlFor: async ({ connectionId }: { connectionId: string }) => WS[connectionId],
  getProfileRoutes: async () => routes
}

// -- what the real app's stream wiring does, in small: per-chat messages from the events, approvals parked from the server request ---------------
interface Chat { directiveSent?: boolean; live?: boolean; parked?: Set<string>; id: string; label: string; messages: ThreadMessage[]; preview?: { fingerprint: string; id: string }; user: string }
const chats = new Map<string, Chat>()
const listeners = new Set<() => void>()
let version = 0
const bump = () => {
  // New message objects on every change: the runtime store only repaints a message whose identity changed.
  for (const chat of chats.values()) chat.messages = chat.messages.map(m => ({ ...m, content: Array.isArray(m.content) ? [...m.content] : m.content }) as ThreadMessage)
  version += 1
  listeners.forEach(f => f())
}
const subscribe = (f: () => void) => (listeners.add(f), () => listeners.delete(f))

const assistantOf = (chat: Chat) => {
  let last = chat.messages[chat.messages.length - 1] as unknown as { content: unknown[]; role: string } | undefined

  if (!last || last.role !== 'assistant') {
    last = { content: [], createdAt: at, id: `a-${chat.messages.length}`, metadata: meta, role: 'assistant', status: { type: 'running' } } as never
    chat.messages.push(last as unknown as ThreadMessage)
  }

  return last
}

function onEvent(event: { payload?: Record<string, unknown>; session_id?: string; type: string }) {
  emitGatewayEvent(event as never) // the plugin hears every gateway event first, as in the app

  if (!/delta|session\.info|sessions\.changed|projects/.test(event.type)) console.log('[live] event', event.type, event.session_id ?? '', JSON.stringify(event.payload ?? {}).slice(0, 100))

  const chat = event.session_id ? chats.get(event.session_id) : undefined

  if (!chat) return

  const p = event.payload ?? {}
  const a = assistantOf(chat)

  if (event.type === 'tool.start') a.content.push({ args: (p.args as object) ?? {}, argsText: '{}', toolCallId: str(p.tool_id), toolName: str(p.name), type: 'tool-call' })
  else if (event.type === 'tool.complete') {
    const part = a.content.find(c => (c as { toolCallId?: string }).toolCallId === str(p.tool_id)) as { args?: unknown; result?: unknown } | undefined

    if (part) { part.args = p.args; part.result = p.result }

    if (str(p.name).endsWith('estmere_qbo_api_preview')) {
      try {
        const data = (JSON.parse(str((p.result as { result?: string })?.result)) as { data?: { fingerprint?: string; preview_id?: string } }).data

        if (data?.preview_id) chat.preview = { fingerprint: data.fingerprint ?? '', id: data.preview_id }
      } catch {
        // not the preview shape: nothing to name
      }
    }
  } else if (event.type === 'message.delta' && str(p.text).trim()) a.content.push({ text: str(p.text).trim(), type: 'text' })

  bump()
}

function onServerRequest(request: { id: string; method: string; params: Record<string, unknown> }) {
  console.log('[live] server request', request.method, JSON.stringify(request.params).slice(0, 120))

  if (request.method !== 'approval') return

  const p = request.params
  const owner = chats.get(str(p.session_id))
  const rid = str(p.request_id) || request.id

  if (owner) {
    owner.parked ??= new Set()
    if (owner.parked.has(rid)) return
    owner.parked.add(rid)
  }


  if (directive && owner?.preview && !owner.directiveSent) {
    owner.directiveSent = true
    assistantOf(owner).content.push({ text: `Sorry, I should have shown this first.\n\n::estmere-changeset{preview_id="${owner.preview.id}" fingerprint="${owner.preview.fingerprint}"}`, type: 'text' })
    bump()
  }

  rememberServerRequest(request as never)
  void receiveApprovalRequest(null, {
    allowPermanent: p.allow_permanent !== false,
    choices: Array.isArray(p.choices) ? p.choices.filter((c): c is string => typeof c === 'string') : undefined,
    command: str(p.command),
    description: str(p.description) || 'dangerous command',
    requestId: str(p.request_id) || undefined,
    serverRequestId: request.id,
    sessionId: str(p.session_id) || null,
    smartDenied: p.smart_denied === true,
    ...approvalKindFields(p)
  } as never).catch(() => undefined)
}

// This harness has no session attach, so the stream of a chat is read the way the app itself catches up after a reconnect: the server's replay of that chat's
// events (`session.events.since`) and the pending approvals (`approval.pending`, what `replayPendingApproval` does). Events are fed through the same fan-out
// as live ones; an approval is parked for the native card exactly once.
function pump(connectionId: string, chat: Chat) {
  let seen = 0

  const tick = async () => {
    try {
      const since = await requestGatewayForAgent<{ events?: Array<{ payload?: Record<string, unknown>; type: string }> }>(connectionId, 'default', 'session.events.since', { last_seen: 0, session_id: chat.id })
      const events = since.events ?? []

      if (!chat.live) for (const ev of events.slice(seen)) onEvent({ ...ev, session_id: chat.id })
      seen = events.length

      const pending = await requestGatewayForAgent<{ approvals?: Array<Record<string, unknown>> }>(connectionId, 'default', 'approval.pending', { session_id: chat.id })

      for (const row of pending.approvals ?? []) {
        const id = str(row.request_id)

        if (id) {
          onServerRequest({ id: `srq-${id}`, method: 'approval', params: { ...row, session_id: chat.id } })
        }
      }
    } catch {
      // the chat or its connection is gone: stop quietly
    }
  }

  const timer = setInterval(() => void tick(), 1000)

  setTimeout(() => clearInterval(timer), 5 * 60 * 1000)
}

async function open(connectionId: string, label: string, text: string): Promise<Chat> {
  await requestGatewayForAgent(connectionId, 'default', 'client.capabilities', { server_requests: true })

  const created = await requestGatewayForAgent<{ session_id: string }>(connectionId, 'default', 'session.create', {})
  const chat: Chat = { id: created.session_id, label, messages: [{ attachments: [], content: [{ text, type: 'text' }], createdAt: at, id: `u-${connectionId}`, metadata: { custom: {} }, role: 'user' } as unknown as ThreadMessage], user: text }

  chats.set(chat.id, chat)
  await requestGatewayForAgent(connectionId, 'default', 'prompt.submit', { session_id: chat.id, text })
  bump()
  pump(connectionId, chat)

  return chat
}

function Pane({ chat, main }: { chat: Chat; main: boolean }) {
  useSyncExternalStore(subscribe, () => version)

  const runtime = useExternalStoreRuntime<ThreadMessage>({ isRunning: true, messages: [...chat.messages], onNew: async () => {} })
  const view = { ...PRIMARY_SESSION_VIEW, $runtimeId: atom<null | string>(chat.id), $storedId: atom<null | string>(chat.id) }

  return (
    <section data-pane={main ? 'a' : 'b'} style={{ border: '1px solid var(--ui-stroke-secondary)', borderRadius: 8, display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, padding: 8 }}>
      <div style={{ color: 'var(--ui-text-tertiary)', fontSize: 11, paddingBottom: 6 }}>{chat.label} · chat {chat.id}</div>
      <SessionViewProvider value={view}>
        <AssistantRuntimeProvider runtime={runtime}>
          <div style={{ flex: 1, minHeight: 120, overflow: 'auto' }}>{main ? <Thread sessionId={chat.id} /> : <div style={{ fontSize: 12 }}>{chat.user}</div>}</div>
          <ComposerTopSlot sessionId={chat.id} />
          <div style={{ border: '1px solid var(--ui-stroke-secondary)', borderRadius: 8, color: 'var(--ui-text-tertiary)', fontSize: 12, padding: '10px 12px' }}>Message box (this is where the composer sits)</div>
        </AssistantRuntimeProvider>
      </SessionViewProvider>
    </section>
  )
}

let started = false

function Page() {
  const [ready, setReady] = useState<Chat[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (started) return
    started = true
    void (async () => {
      try {
        // Events and server requests that reach us from the registry's own sockets are live ones; the pump below only fills in what a socket did not deliver.
        const live = (event: { payload?: Record<string, unknown>; session_id?: string; type: string }) => {
          const chat = event.session_id ? chats.get(event.session_id) : undefined

          if (chat && !/gateway\./.test(event.type)) chat.live = true
          onEvent(event)
        }

        configureGatewayRegistry({ onEvent: live, onServerRequest } as never)
        $gatewayState.set('open' as never)
        if (which !== 'none') await loadRuntimePlugin(which === 'old' ? oldPlugin : newPlugin, 'live harness')
        // Connection A is the app's ACTIVE gateway; B is open beside it.
        await requestGatewayForAgent('conn-a', 'default', 'client.capabilities', { server_requests: true })
        await ensureGatewayForAgent('conn-a', 'default') // the app's own activation: `$gateway` (what `host.request` hits) becomes connection A's socket
        if (!$gateway.get()) throw new Error('the active gateway is not set after ensureGatewayForAgent')

        const a = await open('conn-a', 'Connection A · member runtime (the active gateway)', 'Please fix that posted journal entry as we discussed.')
        const b = await open('conn-b', 'Connection B · second connection, open in the same app', 'Please fix the memo on that entry.')

        $activeSessionId.set(focus === 'other' ? b.id : a.id)
        ;(window as unknown as { __chats: unknown }).__chats = { a: a.id, b: b.id }
        // For the proof: what the ACTIVE gateway answers when asked about a chat that lives on the other connection (what the previous release did).
        ;(window as unknown as { __askActive: unknown }).__askActive = async (sid: string) => {
          try {
            return { ok: await $gateway.get()!.request('approval.pending', { session_id: sid }) }
          } catch (e) {
            return { error: String((e as Error)?.message ?? e).slice(0, 200) }
          }
        }
        setReady([a, b])
      } catch (e) {
        setError(String((e as Error)?.stack ?? e))
      }
    })()
  }, [])

  return (
    <div data-harness-ready={ready ? 'yes' : error ? 'error' : 'no'} style={{ margin: '0 auto', maxWidth: 1500, padding: 12 }}>
      {error ? <pre data-harness-error="">{error}</pre> : null}
      {ready ? <div style={{ display: 'flex', gap: 12 }}><Pane chat={ready[0]} main /><Pane chat={ready[1]} main={false} /></div> : null}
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
