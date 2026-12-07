// New $0 payments (0.1.9): the compact apply-credits card, and the full layout of one $0 payment, whose applied lines are not its total.
// Fixtures are synthetic, made by the gateway's own code (desktop-plugin/make_fixtures.py: set-zero-credits, payment-zero).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, parseChangeSetCard, ZERO_LAYOUT } from '../../src/features/qbo-change-sets/model.js'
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

describe('new $0 payments (apply-credits, 0.1.9)', () => {
  it('draws the set: every row the text\'s own, a credit memo used twice carried from its first row', () => {
    const fx = fixture('set-zero-credits')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(fx.ledger_change_set.layout, ZERO_LAYOUT)
    assert.equal(set.kind, 'zero')
    assert.deepEqual(set.problems, [])
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    assert.deepEqual(set.items[3].lines.map(l => [l.side, l.txnType, l.openBefore, l.applied, l.openAfter]),
      [['charge', 'Invoice', '900.00', '226.50', '673.50'], ['credit', 'CreditMemo', '480.00', '226.50', '253.50']])
    const { text, tree } = view(fx)

    assert.equal(tree.nodes.filter(n => 'data-change-set-zero-line' in n.props).length, 8)
    for (const needle of ['4 new $0 payments: credits applied to charges', 'Approve all 4', 'No money moves', 'totals 0.00']) {
      assert.ok(text.includes(needle), needle)
    }
  })

  it('anything that is not exactly the text is the native card', () => {
    const fx = fixture('set-zero-credits')
    refused('an applied amount retyped in the text', wireOf(fx, { text: fx.change_set.replace('     900.00       120.00       780.00', '     900.00       121.00       779.00') }))
    const lop = copy(fx.ledger_change_set)
    lop.items[0].display.lines[1].applied = '119.00'
    lop.items[0].display.lines[1].open_after = '481.00'
    refused('charges that are not the credits', wireOf(fx, { ledger: lop }))
    const side = copy(fx.ledger_change_set)
    side.items[0].display.lines[1].side = 'charge'
    refused('a credit memo drawn as a charge', wireOf(fx, { ledger: side }))
    const carry = copy(fx.ledger_change_set)
    carry.items[3].display.lines[1].open_before = '481.00'
    carry.items[3].display.lines[1].open_after = '254.50'
    refused('a credit that does not start where its earlier row left it', wireOf(fx, { ledger: carry }))
    const op = copy(fx.ledger_change_set)
    op.items[1].operation = 'update'
    refused('an update in a set of new payments', wireOf(fx, { ledger: op }))
    const kind = copy(fx.ledger_change_set)
    kind.items[1].display.lines[1].txn_type = 'Payment'
    refused('a payment used as a credit', wireOf(fx, { ledger: kind }))
  })
})

describe('one $0 payment in the full layout (0.1.9)', () => {
  it('says the payment is 0.00: the sum row is the amounts applied, never "Total"', () => {
    const fx = fixture('payment-zero')
    const set = parseChangeSetCard(wireOf(fx))
    const card = set.items[0]

    assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] })
    assert.equal(card.totalsLabel, 'Sum of the amounts applied')
    assert.ok(card.fields.some(f => f.path === 'Payment amount' && f.now === '0.00'), JSON.stringify(card.fields))
    const { text } = view(fx)

    assert.ok(text.includes('Sum of the amounts applied (not the payment amount)') && text.includes('Payment amount') && !/\bTotal\b/.test(text), text.slice(0, 900))
    refused('the closing sentence changed', wireOf(fx, { text: fx.change_set.replace('they are not added up into the payment.', 'they are added up.') }))
    const other = parseChangeSetCard(wireOf(fx, { text: fx.change_set.replace('Payment amount: 0.00.', 'Payment amount: 9.00.') }))
    assert.ok(other.items[0].fields.some(f => f.path === 'Payment amount' && f.now === '9.00'), 'the drawn amount is the text\'s own')
  })
})

describe('review round 1 (0.1.9)', () => {
  it('the memo is on the row; a Set row that says update is the native card', () => {
    const fx = fixture('set-zero-credits')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(set.items[0].memo, 'Apply CreditMemo 3701 to INV-7000')
    assert.ok(view(fx).text.includes('Memo: Apply CreditMemo 3701 to INV-7000'))
    refused('Set row says update', wireOf(fx, { text: fx.change_set.replace('Set:     4 create Payment.', 'Set:     4 update Payment.') }))
    const memo = copy(fx.ledger_change_set)
    memo.items[0].display.memo = 'something else'
    refused('a memo the text does not say', wireOf(fx, { ledger: memo }))
  })

  it('a payment amount of 1,000.00 wraps over three lines and still draws', () => {
    const fx = fixture('payment-with-credit')
    const card = parseChangeSetCard(wireOf(fx)).items[0]

    assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] })
    assert.ok(card.fields.some(f => f.path === 'Payment amount' && f.now === '1,000.00'))
    refused('the sentence reworded', wireOf(fx, { text: fx.change_set.replace('not money received', 'not money') }))
  })
})

describe('review round 2 (0.1.9)', () => {
  it('an unfinished payment-amount sentence, or a continued Set row, is the native card', () => {
    const fx = fixture('payment-with-credit')
    const cut = fx.change_set.replace('and credits used), not money received; they are not added up into the\npayment.\n', '')
    assert.ok(cut !== fx.change_set)
    assert.notDeepEqual(agreesWithText(parseChangeSetCard(wireOf(fx, { text: cut })).items[0]).agrees, true)
    const z = fixture('set-zero-credits')
    refused('a continuation under the Set row', wireOf(z, { text: z.change_set.replace('in this order.\n', 'in this order.\n         and one more thing\n') }))
  })
})
