// The state behind the QuickBooks change-set cards, with no React and no SDK in it (the feature hands it two functions), so it is tested in plain Node.
//
// previews   what the Estie gateway returned for estmere_qbo_api_preview, by preview_id (from the `tool.complete` event; memory only)
// decisions  what the person chose on an item (Approve / Skip), until it has been sent
// pending    which approvals Hermes is asking about right now, found with `approval.pending` and tied to a preview by the gateway's exact text
//
// Answering uses only the two RPCs the Desktop already has: `approval.pending` and `approval.respond` {session_id, request_id, choice, all:false}
// (what the native card's buttons send when their live request is not at hand). One approval is answered at most once, only when its text is the very
// text the gateway made for that item, and only after the person decided that item.

import { isApprovalFor, previewFromEvent } from './model.js'

export const MAX_KEPT = 48
export const RECOVER_TRIES = 3
const RECOVER_GAP_MS = 4000
const POLL_MS = 1200
const POLL_BUDGET_MS = 15 * 60 * 1000

/**
 * @param {object} deps
 * @param {(method: string, params: object) => Promise<any>} deps.request  the Desktop's gateway JSON-RPC (`host.request`)
 * @param {() => string | null} deps.sessionId                              the focused chat's runtime session id
 * @param {() => boolean} [deps.gatewayOpen]
 * @param {typeof setInterval} [deps.setTimer]
 * @param {typeof clearInterval} [deps.clearTimer]
 */
export function createStore({ request, sessionId, gatewayOpen = () => true, setTimer = setInterval, clearTimer = clearInterval }) {
  const previews = new Map() // preview_id -> {ledger, schema, text}
  const decisions = new Map() // preview_id -> {choice: 'once'|'deny', status: 'queued'|'sending'|'done'|'failed', error?: string}
  const requestOf = new Map() // preview_id -> request_id currently pending for it
  const seen = new Set() // preview_ids whose approval has been seen pending
  const answered = new Set() // request_ids already answered by this store
  const listeners = new Set()
  let version = 0
  let mode = request ? 'unknown' : 'native' // 'unknown' | 'buttons' | 'native' (no way to answer from here: the native card is the way)
  let refs = 0
  let timer = null
  let sweeping = null
  let budgetEnds = 0
  let disposed = false

  const bump = () => {
    version += 1
    listeners.forEach(fn => fn())
  }

  const queued = () => [...decisions.values()].some(d => d.status === 'queued')
  const wantsPolling = () => !disposed && (refs > 0 || queued()) && mode !== 'native' && gatewayOpen()

  function ensureTimer() {
    if (wantsPolling() && !timer) {
      budgetEnds = Date.now() + POLL_BUDGET_MS
      timer = setTimer(() => {
        if (!wantsPolling() || Date.now() > budgetEnds) {
          stopTimer()

          return
        }

        void sweep()
      }, POLL_MS)
    }
  }

  function stopTimer() {
    if (timer) {
      clearTimer(timer)
      timer = null
    }
  }

  async function respond(previewId, requestId, choice) {
    const decision = decisions.get(previewId)

    decision.status = 'sending'
    answered.add(requestId)
    bump()

    try {
      const result = await request('approval.respond', { all: false, choice, request_id: requestId, session_id: sessionId() })
      const resolved = result && typeof result === 'object' ? Number(result.resolved) : 0

      decision.status = resolved > 0 ? 'done' : 'failed'
      decision.error = resolved > 0 ? undefined : 'That approval is no longer waiting (it may have been answered on the card).'
    } catch (error) {
      answered.delete(requestId)
      decision.status = 'failed'
      decision.error = error instanceof Error ? error.message : String(error)
    }

    bump()
  }

  /** One pass: read the pending approvals, tie them to previews, answer the ones the person already decided. */
  function sweep() {
    if (sweeping) {
      return sweeping
    }

    sweeping = (async () => {
      const sid = sessionId()

      if (disposed || !request || !sid || !gatewayOpen()) {
        return
      }

      let rows

      try {
        const result = await request('approval.pending', { session_id: sid })

        rows = Array.isArray(result?.approvals) ? result.approvals : []

        if (mode === 'unknown') {
          mode = 'buttons'
          bump()
        }
      } catch {
        // No such RPC on this build, or no session yet: the buttons stay off and the native card is the way to answer.
        if (mode === 'unknown') {
          mode = 'native'
          stopTimer()
          bump()
        }

        return
      }

      const next = new Map()

      for (const row of rows) {
        const id = typeof row?.request_id === 'string' ? row.request_id : ''

        if (!id || answered.has(id)) {
          continue
        }

        const matches = [...previews].filter(([, wire]) => isApprovalFor(row.command, wire.text))

        if (matches.length === 1) {
          next.set(matches[0][0], id) // two previews with the same text would be ambiguous: left to the native card
        }
      }

      let changed = next.size !== requestOf.size

      for (const [previewId, id] of next) {
        if (requestOf.get(previewId) !== id) {
          changed = true
        }

        seen.add(previewId)
      }

      requestOf.clear()
      next.forEach((id, previewId) => requestOf.set(previewId, id))

      if (changed) {
        bump()
      }

      for (const [previewId, id] of next) {
        const decision = decisions.get(previewId)

        if (decision && decision.status === 'queued') {
          await respond(previewId, id, decision.choice)
        }
      }

      if (!wantsPolling()) {
        stopTimer()
      }
    })().finally(() => {
      sweeping = null
    })

    return sweeping
  }

  /** Keep a preview the gateway returned (from a `tool.complete` event). */
  function ingest(event) {
    const preview = previewFromEvent(event)

    if (!preview) {
      return false
    }

    previews.delete(preview.previewId)
    previews.set(preview.previewId, preview.wire)

    while (previews.size > MAX_KEPT) {
      const oldest = previews.keys().next().value

      previews.delete(oldest)
      decisions.delete(oldest)
      requestOf.delete(oldest)
      seen.delete(oldest)
    }

    bump()

    return true
  }

  // A preview this window never saw live (the app was reopened or reconnected, a chat was opened late, an event was dropped) is fetched from the server's own
  // replay of that chat's events: `session.events.since`, the read-only RPC the app itself uses to catch up after a reconnect. Only `tool.complete` events of
  // the exact preview tool are kept, by the same rule as a live one, so what is drawn is still what the gateway returned. A few tries per preview, spaced out.
  const recoverTries = new Map() // preview_id -> {n, at}
  let recovering = null

  function recover(previewId) {
    if (previews.has(previewId) || recovering || !request || disposed || !gatewayOpen() || mode === 'native') {
      return recovering ?? Promise.resolve(previews.has(previewId))
    }

    const sid = sessionId()
    const tried = recoverTries.get(previewId) ?? { at: 0, n: 0 }

    if (!sid || tried.n >= RECOVER_TRIES || Date.now() - tried.at < RECOVER_GAP_MS) {
      return Promise.resolve(false)
    }

    recoverTries.set(previewId, { at: Date.now(), n: tried.n + 1 })
    recovering = (async () => {
      try {
        const result = await request('session.events.since', { last_seen: 0, session_id: sid })

        for (const event of Array.isArray(result?.events) ? result.events : []) {
          if (event && event.type === 'tool.complete') {
            ingest({ payload: event.payload, type: 'tool.complete' })
          }
        }
      } catch {
        // An older server without the method: the live event (or the native card) is all there is.
      }

      recovering = null
      bump()

      return previews.has(previewId)
    })()

    return recovering
  }

  return {
    ingest,
    recover,

    wire: id => previews.get(id),
    mode: () => mode,

    /** Record the person's choice for an item; it is sent as soon as (or while) Hermes asks about it. */
    decide(previewId, choice) {
      if (!previews.has(previewId) || (choice !== 'once' && choice !== 'deny')) {
        return false
      }

      const existing = decisions.get(previewId)

      if (existing && (existing.status === 'sending' || existing.status === 'done')) {
        return false
      }

      decisions.set(previewId, { choice, status: 'queued' })
      bump()
      ensureTimer()
      void sweep()

      return true
    },

    /** Where an item stands. */
    statusOf(previewId) {
      const decision = decisions.get(previewId)

      if (decision) {
        if (decision.status === 'done') {
          return { kind: decision.choice === 'once' ? 'approved' : 'skipped' }
        }

        if (decision.status === 'failed') {
          return { error: decision.error, kind: 'failed' }
        }

        return { choice: decision.choice, kind: decision.status === 'sending' ? 'sending' : 'queued' }
      }

      if (requestOf.has(previewId)) {
        return { kind: 'pending' }
      }

      return { kind: seen.has(previewId) ? 'answered' : 'undecided' }
    },

    /** A card is on screen: keep looking for its approvals. Returns the release function. */
    retain() {
      refs += 1
      ensureTimer()
      void sweep()

      let released = false

      return () => {
        if (!released) {
          released = true
          refs = Math.max(0, refs - 1)

          if (!wantsPolling()) {
            stopTimer()
          }
        }
      }
    },

    /** The plugin was unloaded or reloaded: this store never asks or answers again. */
    dispose() {
      disposed = true
      stopTimer()
      listeners.clear()
      decisions.clear()
    },

    sweep,
    subscribe: fn => (listeners.add(fn), () => listeners.delete(fn)),
    snapshot: () => version,
    /** For tests and diagnostics. */
    debug: () => ({ answered: [...answered], decisions: [...decisions], pending: [...requestOf], previews: [...previews.keys()] })
  }
}
