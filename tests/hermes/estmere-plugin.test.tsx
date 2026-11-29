// Runs inside a Hermes Desktop checkout (v0.23.4, the version members run): `sh scripts/test-in-hermes.sh <hermes checkout>` copies this file and the built
// plugin there and runs vitest. It loads plugin.js through the app's REAL runtime loader (import allowlist, SDK shim, error boundary), draws a directive through the
// app's real transcript-directive leaf, and answers through the app's real `$gateway` store, comparing with what the native card's own `answerApproval` sends.
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TranscriptDirectiveLeaf } from '@/components/assistant-ui/transcript-directive'
import type { HermesGateway } from '@/hermes'
import { $gateway } from '@/store/gateway'
import { answerApproval } from '@/store/prompts'
import { $activeSessionId, $gatewayState } from '@/store/session'

import { emitGatewayEvent } from './events'
import { loadRuntimePlugin, unloadRuntimePlugin } from './runtime-loader'
import { routeBlobImportsToDataUrls } from './runtime-loader.test-helpers'

const base = process.env.ESTMERE_PLUGIN_REPO

if (!base) {
  throw new Error('set ESTMERE_PLUGIN_REPO to the estmere-hermes-plugin checkout')
}

const source = readFileSync(join(base, 'plugin.js'), 'utf8')
const fixture = (name: string) => JSON.parse(readFileSync(join(base, 'tests/fixtures', `${name}.json`), 'utf8')) as Record<string, unknown> & { change_set: string; fingerprint: string }
const native = (name: string) => (JSON.parse(readFileSync(join(base, 'tests/fixtures/native', `${name}.native.json`), 'utf8')) as { command: string }).command
// What the server's approval display filter does to the card text.
const filtered = (text: string) => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)
const hex = (n: number) => n.toString(16).padStart(2, '0').repeat(16)

const realPayload = (name: string) => JSON.parse(readFileSync(join(base, 'tests/fixtures/events', `${name}.tool-complete.json`), 'utf8')) as { result: { result: string } }

/** The tool.complete the member runtime REALLY sends (made by the real tui_gateway code), with the preview id of the test. */
function previewEvent(id: string, name: string) {
  const payload = realPayload(name)
  const inner = JSON.parse(payload.result.result) as { data: Record<string, unknown> }

  inner.data.preview_id = id

  return { payload: { ...payload, result: { result: JSON.stringify(inner) } }, session_id: 's1', type: 'tool.complete' }
}

/** A fake gateway: approval.pending lists `pending`; approval.respond removes the row. */
function fakeGateway(pending: Array<{ command: string; request_id: string }> = [], opts: { events?: unknown[]; noPending?: boolean } = {}) {
  const state = { pending: [...pending] }

  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'session.events.since') return { events: opts.events ?? [], latest_seq: 0, truncated: false }

    if (method === 'approval.pending') {
      if (opts.noPending) throw new Error('unknown method approval.pending')

      return { approvals: state.pending.map(r => ({ ...r })) }
    }

    if (method === 'approval.respond') {
      const at = state.pending.findIndex(r => r.request_id === params.request_id)

      if (at < 0) return { resolved: 0 }
      state.pending.splice(at, 1)

      return { resolved: 1 }
    }

    throw new Error(`unexpected ${method}`)
  })

  $gateway.set({ request } as unknown as HermesGateway)

  return { request, state }
}

const responds = (request: ReturnType<typeof vi.fn>) => request.mock.calls.filter(c => c[0] === 'approval.respond').map(c => c[1] as Record<string, unknown>)
const click = (container: HTMLElement, selector: string) => act(() => void fireEvent.click(container.querySelector(selector)!))
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

let restore: () => void

beforeEach(async () => {
  restore = routeBlobImportsToDataUrls()
  $gatewayState.set('open' as never)
  $activeSessionId.set('s1')
  expect(await loadRuntimePlugin(source, 'estmere test')).toBe('estmere')
})

afterEach(() => {
  cleanup()
  unloadRuntimePlugin('estmere')
  $gateway.set(null)
  $activeSessionId.set(null)
  restore()
})

const single = (id: string, fp = '') => render(<TranscriptDirectiveLeaf text={`::estmere-changeset{preview_id="${id}"${fp ? ` fingerprint="${fp}"` : ''}}`} />)

describe('estmere plugin: the first live test (real event shape, late directive, a preview never seen live)', () => {
  it('draws the card from the REAL tool.complete event, and also when the directive is only written later (after the approval is already pending)', async () => {
    const id = hex(31)

    fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-1' }])
    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    // The turn's first message had no directive: the card is drawn when a later message carries it.
    const { container } = single(id, fixture('je-edit').fingerprint)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/Edit journal/)
    expect(container.querySelector('[data-change-set-banner="danger"]')).toBeNull()
  })

  it('recovers a preview this window never saw live, from the server\'s replay of the chat\'s events', async () => {
    const id = hex(32)

    fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-1' }], { events: [{ payload: previewEvent(id, 'je-edit').payload, type: 'tool.complete' }] })
    const { container } = single(id, fixture('je-edit').fingerprint)

    await waitFor(() => expect(container.querySelector('[data-change-set-body]')).not.toBeNull(), { timeout: 4000 })
    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
  })

  it('without any way to get it, the card says so plainly and the native card stays the way to decide', async () => {
    fakeGateway()
    const { container } = single(hex(33), fixture('je-edit').fingerprint)

    await sleep(200)
    expect(container.querySelector('[data-estmere-changeset-note]')?.textContent).toMatch(/approval card below shows the full text/)
    expect(container.querySelector('[data-action="approve"]')).toBeNull()
  })
})

describe('estmere plugin: one item', () => {
  it('Approve answers the pending native approval with exactly what the native card\'s own fallback sends, then shows Approved', async () => {
    const id = hex(1)
    const gw = fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-1' }])

    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    const { container } = single(id)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
    click(container, '[data-action="approve"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())

    const ours = responds(gw.request)

    expect(ours).toEqual([{ all: false, choice: 'once', request_id: 'req-1', session_id: 's1' }])

    // The native card, answering the same request without a live server request in hand, sends the same call.
    const nativeGw = fakeGateway()

    await answerApproval({ request: nativeGw.request } as never, { requestId: 'req-1', serverRequestId: undefined, sessionId: 's1' } as never, 'once')
    expect(responds(nativeGw.request)[0]).toMatchObject(ours[0])
  })

  it('highlights the inline card while its approval is pending (same request as the card below)', async () => {
    const id = hex(2)

    fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-1' }])
    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    const { container } = single(id)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')?.textContent).toMatch(/same request as the approval card below/))
  })

  it('a decision made before Hermes asks waits, then is sent when the approval appears', async () => {
    const id = hex(3)
    const gw = fakeGateway()

    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    const { container } = single(id)

    await waitFor(() => expect(gw.request).toHaveBeenCalled())
    click(container, '[data-action="skip"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="queued"]')).not.toBeNull())
    expect(responds(gw.request)).toHaveLength(0)
    gw.state.pending.push({ command: filtered(native('je-edit')), request_id: 'req-late' })
    await waitFor(() => expect(container.querySelector('[data-change-set-status="skipped"]')).not.toBeNull(), { timeout: 4000 })
    expect(responds(gw.request)).toEqual([{ all: false, choice: 'deny', request_id: 'req-late', session_id: 's1' }])
  })

  it('without approval.pending it falls back: no buttons, "Approve on the card below"', async () => {
    const id = hex(4)

    fakeGateway([], { noPending: true })
    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    const { container } = single(id)

    await waitFor(() => expect(container.querySelector('[data-native-hint]')?.textContent).toMatch(/Approve on the card below/))
    expect(container.querySelector('[data-action="approve"]')).toBeNull()
  })

  it('answers nothing it cannot tie to the preview\'s exact text', async () => {
    const id = hex(5)
    const gw = fakeGateway([{ command: filtered(native('memo-only')), request_id: 'req-other' }])

    emitGatewayEvent(previewEvent(id, 'je-edit') as never)
    const { container } = single(id)

    await waitFor(() => expect(gw.request).toHaveBeenCalled())
    click(container, '[data-action="approve"]')
    await sleep(300)
    expect(responds(gw.request)).toHaveLength(0)
    expect(container.querySelector('[data-change-set-status="queued"]')).not.toBeNull()
  })

  it('a missing preview draws a plain note, and a different fingerprint in the message shows a warning', async () => {
    fakeGateway()
    expect(single(hex(6)).container.querySelector('[data-estmere-changeset-note]')?.textContent).toMatch(/does not have the gateway/)
    cleanup()

    emitGatewayEvent(previewEvent(hex(7), 'je-edit') as never)
    const { container } = single(hex(7), '0123456789ab')

    expect(container.querySelector('[data-change-set-banner="danger"]')?.textContent).toMatch(/names fingerprint 0123456789ab/)
  })
})

describe('estmere plugin: a set (carousel)', () => {
  const id = hex(11)
  const fp = fixture('set-mixed').fingerprint

  beforeEach(() => emitGatewayEvent(previewEvent(id, 'set-mixed') as never))

  it('flips through the items, with red DELETE/VOID markers, and keeps the Ledger body per item', async () => {
    fakeGateway()
    const { container } = single(id, fp)

    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('1 of 4')
    expect(Array.from(container.querySelectorAll('[data-carousel-dot]')).map(d => d.textContent)).toEqual(['1', '2', 'DELETE 3', 'VOID 4'])
    expect(container.querySelector('[data-change-set-banner="danger"]')).toBeNull()
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('2 of 4')
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/CreditMemo/)
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/DELETE JournalEntry/)
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/VOID Invoice/)
    expect(container.querySelector('[data-carousel-next]')?.hasAttribute('disabled')).toBe(true)
    expect(container.querySelector('[data-action="approve"]')?.textContent).toBe('Approve all 4')
    expect(container.querySelector('[data-action="skip"]')?.textContent).toBe('Reject all 4')
    fireEvent.keyDown(container.querySelector('[data-estmere-carousel]')!, { key: 'ArrowLeft' })
    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('3 of 4')
  })

  it('one native approval covers the set: Approve all asks again because of the delete and void, then answers that one approval once', async () => {
    const gw = fakeGateway([{ command: filtered(native('set-mixed')), request_id: 'req-set' }])
    const { container } = single(id, fp)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
    click(container, '[data-action="approve"]')
    expect(container.textContent).toMatch(/including 2 delete\/void/)
    expect(responds(gw.request)).toHaveLength(0)
    click(container, '[data-action="approve-all-confirm"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="approved"]')).not.toBeNull())
    expect(responds(gw.request)).toEqual([{ all: false, choice: 'once', request_id: 'req-set', session_id: 's1' }])
  })

  it('Reject all declines the one approval and nothing else', async () => {
    const gw = fakeGateway([{ command: filtered(native('set-mixed')), request_id: 'req-set' }, { command: filtered(native('je-edit')), request_id: 'req-other' }])
    const { container } = single(id, fp)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
    click(container, '[data-action="skip"]')
    await waitFor(() => expect(container.querySelector('[data-change-set-status="skipped"]')).not.toBeNull())
    expect(responds(gw.request)).toEqual([{ all: false, choice: 'deny', request_id: 'req-set', session_id: 's1' }])
  })

  it('a set of creates and edits without a delete needs no second click', async () => {
    const two = hex(21)
    const gw = fakeGateway([{ command: filtered(native('set-create-two')), request_id: 'req-two' }])

    emitGatewayEvent(previewEvent(two, 'set-create-two') as never)
    const { container } = single(two, fixture('set-create-two').fingerprint)

    await waitFor(() => expect(container.querySelector('[data-change-set-status="pending"]')).not.toBeNull())
    click(container, '[data-action="approve"]')
    await waitFor(() => expect(responds(gw.request)).toHaveLength(1))
  })

  it('a different fingerprint in the message turns the card red and uncoloured', () => {
    fakeGateway()
    const { container } = single(id, '0123456789ab')

    expect(container.querySelector('[data-change-set-banner="danger"]')?.textContent).toMatch(/names fingerprint 0123456789ab/)
  })

  it('a set the gateway never returned draws a note, not content', () => {
    fakeGateway()
    const { container } = single(hex(91), fp)

    expect(container.querySelector('[data-estmere-changeset-note]')).not.toBeNull()
    expect(container.querySelector('[data-change-set-body]')).toBeNull()
  })

  it('a decision on a set never answers a different pending approval (another change, another set)', async () => {
    const gw = fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-edit' }])
    const { container } = single(id, fp)

    await waitFor(() => expect(gw.request).toHaveBeenCalled())
    click(container, '[data-action="approve"]')
    click(container, '[data-action="approve-all-confirm"]')
    await sleep(300)
    expect(responds(gw.request)).toHaveLength(0)
  })
})
