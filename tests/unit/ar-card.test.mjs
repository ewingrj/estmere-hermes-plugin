// ONE AR card (0.1.10, RJ Dec 7): existing payments and new $0 payments mixed on one compact card, in ONE signed column (charges +, credits -), every item and
// total a net; and the full layout of one $0 payment, whose total row is its net. Fixtures are synthetic, made by the gateway's own code
// (desktop-plugin/make_fixtures.py: set-ar-mixed, set-ar-true-ups, set-ar-big, payment-zero-true-up).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, AR_LAYOUT, MAX_ITEMS, parseChangeSetCard } from '../../src/features/qbo-change-sets/model.js'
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

describe('ONE AR card (apply-ar, 0.1.10; compact row 0.1.11)', () => {
  it('draws existing payments and new $0 payments in one set, one signed column, every item and the total netting to 0.00', () => {
    const fx = fixture('set-ar-mixed')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(fx.ledger_change_set.layout, AR_LAYOUT)
    assert.equal(set.kind, 'ar')
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.deepEqual(set.items.map(row => [row.kind, row.operation, row.net]), [['apply', 'update', '0.00'], ['zero', 'create', '0.00'], ['zero', 'create', '0.00'],
      ['apply', 'update', '0.00'], ['zero', 'create', '0.00']])
    // a Brookens-shaped true-up: 4,000.00 charge and -4,000.00 credit, never added up to 8,000.00
    assert.deepEqual(set.items[2].lines.map(l => [l.side, l.txnType, l.openBefore, l.applied, l.openAfter]),
      [['charge', 'JournalEntry', '4,020.00', '4,000.00', '20.00'], ['credit', 'JournalEntry', '-4,200.00', '-4,000.00', '-200.00']])
    assert.deepEqual(set.items[0].lines.at(-1), { side: 'credit', txnType: 'Payment', txnId: '900', date: '2026-10-01', docNumber: '', openBefore: '-1,440.00',
      applied: '-1,340.00', openAfter: '-100.00', label: 'Unapplied' })
    // option A (0.1.11): an entry is named by kind and Id on its row; its number and date are listed once, below the rows
    assert.ok(set.ar.entries.includes('JE 3702: TU-DEC25, 2025-12-31') && fx.change_set.includes('Entries (Id: number, date): '), set.ar.entries)
    assert.equal(set.ar.net, '0.00')
    assert.ok(set.items.every(card => agreesWithText(card).agrees))
    const { text, tree } = view(fx)

    assert.equal(tree.nodes.filter(n => 'data-change-set-ar-line' in n.props).length, 12)
    for (const needle of ['5 payments and credits applied to open charges (net 0.00)', 'Approve all 5', 'no money moves', 'Unapplied', 'JE 3702']) {
      assert.ok(text.includes(needle), needle)
    }
    assert.ok(!text.includes('8,000.00') && !fx.change_set.includes('8,000.00'))
  })

  it('draws true-ups applied to true-ups and invoices, and a set over 25 (the set size is a setting)', () => {
    for (const [name, rows] of [['set-ar-true-ups', 3], ['set-ar-big', 36]]) {
      const set = parseChangeSetCard(wireOf(fixture(name)))

      assert.equal(set.kind, 'ar', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.items.length, rows)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    }
    assert.ok(MAX_ITEMS >= 200)
  })

  it('anything that is not exactly the text, or does not net, is the native card', () => {
    const fx = fixture('set-ar-mixed')
    refused('an applied amount retyped in the text', wireOf(fx, { text: fx.change_set.replace('1,180.00   1,180.00       0.00', '1,180.00   1,179.00       1.00') }))
    const sign = copy(fx.ledger_change_set)
    for (const k of ['open_before', 'applied', 'open_after']) sign.items[2].display.lines[1][k] = sign.items[2].display.lines[1][k].replace('-', '')
    refused('a credit drawn as a positive amount', wireOf(fx, { ledger: sign }))
    const net = copy(fx.ledger_change_set)
    net.items[1].display.lines[1].applied = '-150.00'
    net.items[1].display.lines[1].open_after = '-300.00'
    refused('an item that does not net to 0.00', wireOf(fx, { ledger: net }))
    const total = copy(fx.ledger_change_set)
    total.ar.charges = '25,356.00'
    refused('a total that is the plain sum of charges and credits', wireOf(fx, { ledger: total }))
    const own = copy(fx.ledger_change_set)
    own.items[0].display.lines.reverse()
    refused('the payment\'s own unapplied line not last', wireOf(fx, { ledger: own }))
    const label = copy(fx.ledger_change_set)
    label.items[1].display.lines[0].label = 'Inv 9999'
    refused('a label that names another entry', wireOf(fx, { ledger: label }))
    const entries = copy(fx.ledger_change_set)
    entries.ar.entries[0] = entries.ar.entries[0].replace('INV-5000', 'INV-5999')
    refused('an entry list that is not the rows\' own', wireOf(fx, { ledger: entries }))
    const again = copy(fx.ledger_change_set)
    const reused = again.items.flatMap(i => i.display.lines).filter(l => l.txn_type === 'JournalEntry' && l.txn_id === '3900')
    assert.ok(reused.length >= 2, 'the fixture uses one true-up twice')
    reused[1].doc_number = 'OTHER'
    refused('a later row of an entry with another number than its first (review A1)', wireOf(fx, { ledger: again }))
    const boundary = copy(fx.ledger_change_set)
    const line0 = boundary.items[1].display.lines[0]
    line0.doc_number = `${line0.doc_number},`
    line0.date = `x ${line0.date}`
    refused('an entry date that is not YYYY-MM-DD (the number/date boundary, review A2)', wireOf(fx, { ledger: boundary }))
    const ownDate = copy(fx.ledger_change_set)
    ownDate.items[0].display.lines.at(-1).date = '2026-01-01'
    refused('an unapplied line not dated as its payment (review A1)', wireOf(fx, { ledger: ownDate }))
    const width = copy(fx.ledger_change_set)
    width.ar.money_width = 12
    refused('a money column wider than the text', wireOf(fx, { ledger: width }))
    const op = copy(fx.ledger_change_set)
    op.items[1].operation = 'update'
    refused('a new payment drawn as an update', wireOf(fx, { ledger: op }))
    const head = copy(fx.ledger_change_set)
    head.headline = '5 changes: 5 create Payment'
    refused('a headline that is not the set', wireOf(fx, { ledger: head }))
  })

  it('the full layout of one $0 payment prints its amount (0.00) as the total, never the sum of its lines', () => {
    const fx = fixture('payment-zero-true-up')
    const set = parseChangeSetCard(wireOf(fx))

    assert.deepEqual(set.problems, [])
    assert.equal(set.items[0].totalsLabel, 'Payment amount')
    assert.ok(agreesWithText(set.items[0]).agrees, JSON.stringify(agreesWithText(set.items[0])))
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    const { text } = view(fx)

    assert.ok(text.includes('Payment amount (the lines are not added up)') && !text.includes('8,000.00'), text.slice(0, 2000))
  })
})
