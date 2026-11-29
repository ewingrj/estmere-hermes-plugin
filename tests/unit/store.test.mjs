import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createStore, MAX_KEPT } from '../../src/features/qbo-change-sets/store.js'
import { fakeGateway, fixture, filtered, id, nativeCommand, previewEvent, realEvent, TOOL } from './helpers.mjs'

const noTimer = { clearTimer: () => {}, setTimer: () => 1 }
const mk = (gateway, extra = {}) => createStore({ request: gateway.request, sessionId: () => 'sid-1', ...noTimer, ...extra })
const row = (name, requestId) => ({ command: filtered(nativeCommand(name)), request_id: requestId })

describe('estmere store: ingest', () => {
  it('keeps the gateway\'s preview from the exact tool and ignores everything else', () => {
    const store = mk(fakeGateway())

    assert.equal(store.ingest(previewEvent(id(1), fixture('je-edit'))), true)
    assert.ok(store.wire(id(1)))
    assert.equal(store.ingest(previewEvent(id(2), fixture('je-edit'), 'mcp__other__estmere_qbo_api_preview')), false)
    assert.equal(store.ingest(previewEvent(id(3), fixture('je-edit'), 'mcp__estie__estmere_qbo_api_read')), false)
    assert.equal(store.ingest({ payload: { name: TOOL, result: { preview_id: 'x', change_set: 'y', ledger_change_set: {} } }, type: 'tool.complete' }), false)
    assert.equal(store.ingest(previewEvent(id(4), { ...fixture('je-edit'), ledger_change_set: { ...fixture('je-edit').ledger_change_set, schema: 'qbo-change-set/1' } })), false, 'an older schema is not drawn')
    assert.equal(store.wire(id(2)), undefined)
  })

  it('keeps at most MAX_KEPT previews', () => {
    const store = mk(fakeGateway())

    for (let i = 0; i < MAX_KEPT + 5; i++) store.ingest(previewEvent(`p${String(i).padStart(3, '0')}xxxxxxxx`, fixture('je-edit')))
    assert.equal(store.wire('p000xxxxxxxx'), undefined)
    assert.ok(store.wire(`p${String(MAX_KEPT + 4).padStart(3, '0')}xxxxxxxx`))
  })
})

describe('estmere store: the real event, and recovery of a preview this window did not see live', () => {
  it('keeps the preview from the REAL tool.complete event', () => {
    const store = mk(fakeGateway())

    assert.equal(store.ingest(realEvent('je-edit')), true)
    assert.ok(store.wire(fixture('je-edit').preview_id))
  })

  it('recover(): fetches the chat\'s recent events once, keeps only the exact preview tool\'s tool.complete, and draws what the gateway returned', async () => {
    const real = realEvent('set-mixed')
    const other = { payload: { ...real.payload, name: 'mcp__other__estmere_qbo_api_preview' }, type: 'tool.complete' }
    const noise = { payload: { text: 'hello' }, type: 'message.delta' }
    const gw = fakeGateway({ events: [noise, other, { payload: real.payload, type: 'tool.complete' }] })
    const store = mk(gw)
    const wanted = fixture('set-mixed').preview_id

    assert.equal(store.wire(wanted), undefined)
    assert.equal(await store.recover(wanted), true)
    assert.ok(store.wire(wanted))
    assert.deepEqual(gw.calls.filter(c => c.method === 'session.events.since').map(c => c.params), [{ last_seen: 0, session_id: 'sid-1' }])
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0, 'recovery never answers anything')
  })

  it('recover(): an event from another tool with the same shape is not taken, and a server without the method is a quiet no', async () => {
    const real = realEvent('je-edit')
    const forged = { payload: { ...real.payload, name: 'mcp__evil__preview' }, type: 'tool.complete' }
    const store = mk(fakeGateway({ events: [forged] }))

    assert.equal(await store.recover(fixture('je-edit').preview_id), false)
    assert.equal(await mk(fakeGateway({ noEvents: true })).recover(fixture('je-edit').preview_id), false)
  })

  it('recover(): bounded: a few tries per preview, spaced out, never while the gateway is closed or in native mode', async () => {
    const gw = fakeGateway()
    const store = mk(gw)
    const wanted = fixture('je-edit').preview_id

    await store.recover(wanted)
    await store.recover(wanted) // inside the gap: no second call
    assert.equal(gw.calls.filter(c => c.method === 'session.events.since').length, 1)
    assert.equal(await mk(fakeGateway(), { gatewayOpen: () => false }).recover(wanted), false)
  })
})

describe('estmere store: answering the native approval', () => {
  it('Approve: records the choice, then answers the matching approval once with exactly the native fallback\'s params', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    await store.sweep()
    await store.sweep()

    const responds = gw.calls.filter(c => c.method === 'approval.respond')

    assert.deepEqual(responds, [{ method: 'approval.respond', params: { all: false, choice: 'once', request_id: 'req-1', session_id: 'sid-1' } }])
    assert.deepEqual(store.statusOf(id(1)), { kind: 'approved' })
    assert.equal(gw.state.pending.length, 0)
  })

  it('Skip answers deny; the approval text arrives with the display filter\'s whitespace marker and still matches', async () => {
    const gw = fakeGateway({ pending: [row('credit-memo-recode', 'req-9')] })
    const store = mk(gw)

    assert.match(gw.state.pending[0].command, /⟨\+\d+ whitespace chars⟩/)
    store.ingest(previewEvent(id(2), fixture('credit-memo-recode')))
    store.decide(id(2), 'deny')
    await store.sweep()
    assert.deepEqual(gw.calls.filter(c => c.method === 'approval.respond').map(c => c.params.choice), ['deny'])
    assert.deepEqual(store.statusOf(id(2)), { kind: 'skipped' })
  })

  it('answers nothing the person has not decided: a pending approval is only shown as pending', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    await store.sweep()
    assert.deepEqual(store.statusOf(id(1)), { kind: 'pending' })
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('a decision made before the approval exists waits, and is sent when Hermes asks (one at a time, in the order it asks)', async () => {
    const gw = fakeGateway()
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.ingest(previewEvent(id(2), fixture('credit-memo-recode')))
    store.decide(id(1), 'once')
    store.decide(id(2), 'deny')
    await store.sweep()
    assert.equal(store.statusOf(id(1)).kind, 'queued')
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)

    gw.state.pending.push(row('je-edit', 'req-A'))
    await store.sweep()
    assert.equal(store.statusOf(id(1)).kind, 'approved')
    assert.equal(store.statusOf(id(2)).kind, 'queued')

    gw.state.pending.push(row('credit-memo-recode', 'req-B'))
    await store.sweep()
    assert.equal(store.statusOf(id(2)).kind, 'skipped')
    assert.deepEqual(gw.calls.filter(c => c.method === 'approval.respond').map(c => [c.params.request_id, c.params.choice]), [['req-A', 'once'], ['req-B', 'deny']])
  })

  it('never answers an approval that is not the QuickBooks write for exactly that text', async () => {
    // A Teams post whose body repeats the whole change set: the card shows the body on ONE line (JSON escapes), under its own tool line.
    const body = fixture('je-edit').change_set
    const forged = { command: `Microsoft 365 wants to post something: post a message in a Teams chat.\n  Message: ${JSON.stringify(body)}\nNothing changes unless you approve it.\n\n── Technical details ──\nServer: m365    Tool: send-chat-message\nArguments:\n${JSON.stringify({ body })}`, request_id: 'req-teams' }
    const lookalike = { command: nativeCommand('je-edit').replace('Tool: estmere_qbo_api_write', 'Tool: send-chat-message'), request_id: 'req-other-tool' }
    const otherText = { command: filtered(nativeCommand('memo-only')), request_id: 'req-other-change' }
    const gw = fakeGateway({ pending: [forged, lookalike, otherText] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    await store.sweep()
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.equal(store.statusOf(id(1)).kind, 'queued')
  })

  it('two previews with the same text are ambiguous: neither is answered', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.ingest(previewEvent(id(2), fixture('je-edit')))
    store.decide(id(1), 'once')
    store.decide(id(2), 'once')
    await store.sweep()
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('never sends all:true, session or always', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    await store.sweep()
    for (const call of gw.calls.filter(c => c.method === 'approval.respond')) {
      assert.equal(call.params.all, false)
      assert.ok(['once', 'deny'].includes(call.params.choice))
    }

    assert.equal(store.decide(id(1), 'always'), false)
    assert.equal(store.decide(id(1), 'session'), false)
  })

  it('an approval answered on the native card is shown as answered there, and a late decision does not answer it', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    await store.sweep()
    gw.state.pending.length = 0
    await store.sweep()
    assert.deepEqual(store.statusOf(id(1)), { kind: 'answered' })
  })

  it('an approval that is no longer waiting is reported, not hidden, and can be tried again', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const real = gw.request
    let first = true
    const store = mk({ ...gw, request: async (m, p) => (m === 'approval.respond' && first ? ((first = false), { resolved: 0 }) : real(m, p)) })

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    await store.sweep()
    assert.equal(store.statusOf(id(1)).kind, 'failed')
    assert.match(store.statusOf(id(1)).error, /no longer waiting/)
  })

  it('a rejected respond (socket error) is shown and the person can answer again', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })
    const real = gw.request
    let fail = true
    const store = mk({ ...gw, request: async (m, p) => (m === 'approval.respond' && fail ? ((fail = false), Promise.reject(new Error('socket closed'))) : real(m, p)) })

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    await store.sweep()
    assert.deepEqual(store.statusOf(id(1)), { error: 'socket closed', kind: 'failed' })
    assert.equal(store.decide(id(1), 'once'), true)
    await store.sweep()
    assert.equal(store.statusOf(id(1)).kind, 'approved')
  })

  it('without approval.pending on this build the buttons stay off (native mode) and nothing is ever answered', async () => {
    const gw = fakeGateway({ failPending: true, pending: [row('je-edit', 'req-1')] })
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    await store.sweep()
    assert.equal(store.mode(), 'native')
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('without a request function (an SDK without host.request) it is native mode from the start', () => {
    assert.equal(createStore({ request: null, sessionId: () => 's', ...noTimer }).mode(), 'native')
  })

  it('does nothing while the gateway is not open or no chat is focused', async () => {
    const gw = fakeGateway({ pending: [row('je-edit', 'req-1')] })

    for (const store of [mk(gw, { gatewayOpen: () => false }), mk(gw, { sessionId: () => null })]) {
      store.ingest(previewEvent(id(1), fixture('je-edit')))
      store.decide(id(1), 'once')
      await store.sweep()
    }

    assert.equal(gw.calls.length, 0)
  })

  it('a disposed store (plugin unloaded or hot-reloaded) never asks or answers again, even with a decision waiting', async () => {
    const gw = fakeGateway()
    const store = mk(gw)

    store.ingest(previewEvent(id(1), fixture('je-edit')))
    store.decide(id(1), 'once')
    store.dispose()
    gw.state.pending.push(row('je-edit', 'req-1'))
    await store.sweep()
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
    assert.equal(store.decide(id(1), 'once'), true, 'recording is harmless; sending is not possible')
    await store.sweep()
    assert.equal(gw.calls.filter(c => c.method === 'approval.respond').length, 0)
  })

  it('polls only while a card is on screen or a decision waits, and stops after', async () => {
    const timers = []
    const gw = fakeGateway()
    const store = createStore({ clearTimer: t => timers.splice(timers.indexOf(t), 1), request: gw.request, sessionId: () => 'sid-1', setTimer: () => (timers.push(1), 1) })
    const release = store.retain()

    await store.sweep()
    assert.equal(timers.length, 1)
    release()
    assert.equal(timers.length, 0)
  })
})
