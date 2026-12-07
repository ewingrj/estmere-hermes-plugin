// Payment updates drawn in the full layout (qbo-change-set/3) whose lines are applications (Dec 6, 0.1.7): a payment line has no account, so the text prints
// "Line 1   NEW LINE   ->" with nothing after the arrow and states the applied transaction in its exact fields. 0.1.6 refused every such item ("text the
// card cannot draw"), so an 11-payment close-out fell back to the plain card. And the compact apply-payments card with A/R true-up journal entries.
// Fixtures are synthetic, made by the gateway's own code (desktop-plugin/make_fixtures.py: set-apply-full, set-apply-je).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, parseChangeSetCard } from '../../src/features/qbo-change-sets/model.js'
import { fixture } from './helpers.mjs'

const wireOf = (fx, patch = {}) => ({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set, ...patch })
const copy = value => JSON.parse(JSON.stringify(value))
const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../src/features/qbo-change-sets')
const shim = `export const createElement = (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.flat(Infinity) } })
export const useState = init => [typeof init === 'function' ? init() : init, () => {}]
export const useEffect = () => {}
export const useSyncExternalStore = (_s, snap) => snap()`
const asUrl = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const ui = await import(asUrl(`${readFileSync(join(src, 'ui.js'), 'utf8')
  .replace("from 'react'", `from '${asUrl(shim)}'`)
  .replace("from './model.js'", `from '${pathToFileURL(join(src, 'model.js')).href}'`)}\nexport { ChangeSetView as __view }`))

function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}
const view = (fx, set = parseChangeSetCard(wireOf(fx))) => {
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store }))
  return { text: tree.text.join(' '), tree }
}
const refused = (label, wire) => {
  const set = parseChangeSetCard(wire)

  assert.ok(set === null || ui.assess(set).ok === false, `${label}: must not be drawn`)
}

describe('payment updates whose lines are applications, in the full layout (0.1.7)', () => {
  it('draws all 11 payments of the close-out: every line labelled with what it applies, every text line accounted for', () => {
    const fx = fixture('set-apply-full')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(fx.ledger_change_set.layout, 'full')
    assert.equal(set.count, 11)
    assert.deepEqual(set.problems, [])
    for (const card of set.items) {
      assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] }, `item ${card.position}`)
    }
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.deepEqual(set.items[0].lines.map(l => [l.no, l.account, l.amount, l.mark]), [[1, 'applies invoice 3000', 2400, 'add']])
    assert.deepEqual(set.items[2].lines.map(l => l.account), ['applies invoice 3004', 'applies journal entry 3502'])
    assert.deepEqual(set.items[1].fields.map(f => [f.path, f.was, f.now]).slice(1, 3), [['Line[#0].LinkedTxn[#0].TxnId', '(none)', '3002'], ['Line[#0].LinkedTxn[#0].TxnType', '(none)', 'Invoice']],
      'the exact fields stay on the card')
    const { text } = view(fx)

    assert.ok(text.includes('applies invoice 3000') && text.includes('Approve all 11'), text.slice(0, 400))
  })

  it('stays fail-closed: a text line the card cannot place, an amount it does not say, or an unlabelled link keeps the native card', () => {
    const fx = fixture('set-apply-full')

    refused('a line added to the text', wireOf(fx, { text: fx.change_set.replace('\nLine 1               NEW LINE                 ->\n', '\nLine 1               NEW LINE                 ->\nLine 9               NEW LINE                 ->\n') }))
    refused('an amount retyped', wireOf(fx, { text: fx.change_set.replace(' 1* -                                      2,400.00', ' 1* -                                      2,401.00') }))
    const ledger = copy(fx.ledger_change_set)
    ledger.items[0].display.lines[0].amount = 2401
    refused('a drawing model amount the text does not say', wireOf(fx, { ledger }))
    // a link the card cannot name keeps its '?' row but is still drawn only if the text agrees: the label is cosmetic, the row is held to the text
    const odd = parseChangeSetCard(wireOf(fx, { text: fx.change_set.replace('(none) -> Invoice', '(none) -> Estimate') }))

    assert.equal(odd.items[0].lines[0].account, '?')
  })
})

describe('payments applied to invoices and A/R true-up journal entries (apply-payments, 0.1.7)', () => {
  it('draws journal-entry rows: rebuilt from the payload, the text is identical', () => {
    const fx = fixture('set-apply-je')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(set.kind, 'apply')
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.equal(set.apply.journals, true)
    assert.equal(set.apply.invoices, 7)
    assert.deepEqual(set.items[1].applications.map(a => [a.txnType, a.invoiceId, a.openBefore, a.applied, a.openAfter]),
      [['Invoice', '3002', '2,537.50', '2,537.50', '0.00'], ['JournalEntry', '3501', '330.00', '330.00', '0.00']])
    const { text, tree } = view(fx)

    assert.equal(tree.nodes.filter(n => 'data-change-set-journal' in n.props).length, 2)
    for (const needle of ['4 payments applied to open invoices and journal entries', 'Invoices and customer shares of journal entries paid in full: 7 of 7.', 'A/R aging detail report']) {
      assert.ok(text.includes(needle), needle)
    }
  })

  it('anything that is not exactly the text is the native card', () => {
    const fx = fixture('set-apply-je')
    const flag = copy(fx.ledger_change_set)
    delete flag.apply.journal_entries
    refused('journal-entry rows without the set saying so', wireOf(fx, { ledger: flag }))
    const kind = copy(fx.ledger_change_set)
    kind.items[1].display.applications[1].txn_type = 'CreditMemo'
    refused('an application of a type this card does not draw', wireOf(fx, { ledger: kind }))
    const asInvoice = copy(fx.ledger_change_set)
    delete asInvoice.items[1].display.applications[1].txn_type
    refused('a journal entry drawn as an invoice', wireOf(fx, { ledger: asInvoice }))
    refused('the label retyped in the text', wireOf(fx, { text: fx.change_set.replace('Journal entry TU-701', 'Invoice TU-701') }))
    const open = copy(fx.ledger_change_set)
    open.items[2].display.applications[1].open_before = '351.00'
    open.items[2].display.applications[1].open_after = '1.00'
    refused('an open amount the text does not say', wireOf(fx, { ledger: open }))
  })
})

describe('one monthly true-up applied by several customers (0.1.8)', () => {
  it('draws it: each customer\'s share of the journal entry is its own open item, carried from that customer\'s earlier row', () => {
    const fx = fixture('set-apply-je-shared')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(set.kind, 'apply')
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.equal(set.apply.invoices, 8, '5 invoices and 3 customers\' shares of one journal entry')
    assert.equal(set.apply.closed, 5)
    assert.deepEqual(set.items.map(r => r.applications[1].openBefore), ['600.00', '700.00', '300.00', '350.00', '440.00'])
  })

  it('a share that does not start where the same customer\'s row before left it is the native card', () => {
    const fx = fixture('set-apply-je-shared')
    const ledger = copy(fx.ledger_change_set)
    ledger.items[3].display.applications[1].open_before = '351.00'
    ledger.items[3].display.applications[1].open_after = '71.00'
    refused('a carried share that jumps', wireOf(fx, { ledger }))
  })
})
