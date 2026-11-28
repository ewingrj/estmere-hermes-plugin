// Runs inside a Hermes Desktop checkout (v0.23.4, the version members run): `sh scripts/test-in-hermes.sh <hermes checkout>` copies this file and the built
// plugin there and runs vitest. It loads dist/plugin.js through the app's REAL runtime loader (import allowlist, SDK shim, error boundary), draws a directive through the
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

const source = readFileSync(join(base, 'dist/plugin.js'), 'utf8')
const fixture = (name: string) => JSON.parse(readFileSync(join(base, 'tests/fixtures', `${name}.json`), 'utf8')) as { ledger: Record<string, unknown>; text: string }
const native = (name: string) => (JSON.parse(readFileSync(join(base, 'tests/fixtures/native', `${name}.native.json`), 'utf8')) as { command: string }).command
// What the server's approval display filter does to the card text.
const filtered = (text: string) => text.replace(/ {20,}/g, run => `⟨+${run.length} whitespace chars⟩`)
const hex = (n: number) => n.toString(16).padStart(2, '0').repeat(16)

function previewEvent(id: string, name: string) {
  const fx = fixture(name)

  return { payload: { args: {}, name: 'mcp__estie__estmere_qbo_api_preview', result: { result: JSON.stringify({ change_set: fx.text, ledger_change_set: fx.ledger, operation: 'preview', preview_id: id }) }, tool_id: `c-${id}` }, session_id: 's1', type: 'tool.complete' }
}

/** A fake gateway: approval.pending lists `pending`; approval.respond removes the row. */
function fakeGateway(pending: Array<{ command: string; request_id: string }> = [], opts: { noPending?: boolean } = {}) {
  const state = { pending: [...pending] }

  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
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
const batch = (ids: string[]) => render(<TranscriptDirectiveLeaf text={`::estmere-changeset-batch{preview_ids="${ids.join(',')}"}`} />)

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
    expect(single(hex(6)).container.querySelector('[data-estmere-changeset-note]')?.textContent).toMatch(/not in this window/)
    cleanup()

    emitGatewayEvent(previewEvent(hex(7), 'je-edit') as never)
    const { container } = single(hex(7), '0123456789ab')

    expect(container.querySelector('[data-change-set-banner="danger"]')?.textContent).toMatch(/names fingerprint 0123456789ab/)
  })
})

describe('estmere plugin: a batch (carousel)', () => {
  const ids = [hex(11), hex(12), hex(13)]
  const names = ['je-edit', 'credit-memo-recode', 'je-delete']

  beforeEach(() => names.forEach((name, i) => emitGatewayEvent(previewEvent(ids[i], name) as never)))

  it('flips through the items, with a red DELETE marker, and keeps the Ledger body per item', async () => {
    fakeGateway()
    const { container } = batch(ids)

    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('1 of 3')
    expect(container.querySelectorAll('[data-carousel-dot]')).toHaveLength(3)
    expect(container.querySelectorAll('[data-carousel-dot]')[2].textContent).toBe('DELETE 3')
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('2 of 3')
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/Edit CreditMemo/)
    click(container, '[data-carousel-next]')
    expect(container.querySelector('[data-change-set-body]')?.textContent).toMatch(/DELETE JournalEntry/)
    expect(container.querySelector('[data-action="approve"]')?.textContent).toBe('Approve delete')
    expect(container.querySelector('[data-carousel-next]')?.hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(container.querySelector('[data-estmere-carousel]')!, { key: 'ArrowLeft' })
    expect(container.querySelector('[data-carousel-position]')?.textContent).toBe('2 of 3')
  })

  it('Approve / Skip / Approve per item are answered one by one, in the order Hermes asks', async () => {
    const gw = fakeGateway()
    const { container } = batch(ids)

    await waitFor(() => expect(gw.request).toHaveBeenCalled())
    click(container, '[data-action="approve"]') // item 1
    click(container, '[data-carousel-next]')
    click(container, '[data-action="skip"]') // item 2
    click(container, '[data-carousel-next]')
    click(container, '[data-action="approve"]') // item 3, the delete
    expect(responds(gw.request)).toHaveLength(0)

    for (const [i, name] of names.entries()) {
      gw.state.pending.push({ command: filtered(native(name)), request_id: `req-${i + 1}` })
      await waitFor(() => expect(responds(gw.request)).toHaveLength(i + 1), { timeout: 4000 })
    }

    expect(responds(gw.request).map(p => [p.request_id, p.choice])).toEqual([['req-1', 'once'], ['req-2', 'deny'], ['req-3', 'once']])
    expect(container.querySelector('[data-carousel-position]')?.parentElement?.textContent).toMatch(/DELETE/)
  })

  it('Approve all asks for a second click when the batch holds a delete or void, and sends the whole set after it', async () => {
    const gw = fakeGateway([{ command: filtered(native('je-edit')), request_id: 'req-1' }])
    const { container } = batch(ids)

    await waitFor(() => expect(container.querySelector('[data-action="approve-all"]')).not.toBeNull())
    click(container, '[data-action="approve-all"]')
    expect(container.querySelector('[data-change-set-all]')?.textContent).toMatch(/including 1 delete\/void/)
    expect(responds(gw.request)).toHaveLength(0)
    click(container, '[data-action="approve-all-confirm"]')

    for (const [i, name] of names.entries()) {
      if (i > 0) gw.state.pending.push({ command: filtered(native(name)), request_id: `req-${i + 1}` })
      await waitFor(() => expect(responds(gw.request)).toHaveLength(i + 1), { timeout: 4000 })
    }

    expect(responds(gw.request).every(p => p.choice === 'once' && p.all === false)).toBe(true)
  })

  it('Skip the rest declines every undecided item', async () => {
    const gw = fakeGateway()
    const { container } = batch(ids)

    await waitFor(() => expect(gw.request).toHaveBeenCalled())
    click(container, '[data-action="skip-rest"]')
    for (const [i, name] of names.entries()) {
      gw.state.pending.push({ command: filtered(native(name)), request_id: `req-${i + 1}` })
      await waitFor(() => expect(responds(gw.request)).toHaveLength(i + 1), { timeout: 4000 })
    }

    expect(responds(gw.request).every(p => p.choice === 'deny')).toBe(true)
  })

  it('a batch that names ids the gateway never returned draws notes, not content', () => {
    fakeGateway()
    const { container } = batch([hex(91), hex(92)])

    expect(container.querySelector('[data-estmere-changeset-note]')).not.toBeNull()
    expect(container.querySelector('[data-change-set-body]')).toBeNull()
  })
})
