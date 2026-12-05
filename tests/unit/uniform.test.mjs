// A set where every entry gets the same change (`qbo-change-set/4`, layout `uniform-account`; RJ Dec 5: "bulk same changes should get a compact version").
// The gateway states the change once and lists one row per entry. The plugin draws it as one table card only when the payload, rebuilt line for line into the
// gateway's own text, IS the text; anything else (a changed character, an unknown layout, a row that does not add up) is the native card.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, isApprovalFor, parseChangeSetCard, previewFromEvent, pyWrap, UNIFORM_SCHEMA } from '../../src/features/qbo-change-sets/model.js'
import { filtered, fixture, nativeCommand, realEvent } from './helpers.mjs'

const UNIFORM = ['set-uniform-two', 'set-uniform-25', 'set-uniform-why', 'set-uniform-eur']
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

describe('compact set (qbo-change-set/4): the same change on every entry', () => {
  it('draws the 2-, 25- and per-reason fixtures: rebuilt from the payload, the text is identical, so every row is the text\'s own', () => {
    for (const name of UNIFORM) {
      const fx = fixture(name)
      const set = parseChangeSetCard(wireOf(fx))

      assert.equal(fx.ledger_change_set.schema, UNIFORM_SCHEMA, name)
      assert.ok(set, name)
      assert.equal(set.kind, 'uniform', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.count, fx.count, name)
      assert.equal(set.fingerprint, fx.fingerprint, name)
      assert.deepEqual(set.items.map(row => row.fingerprint), fx.items.map(i => i.fingerprint), `${name}: every row keeps its own fingerprint`)
      assert.ok(set.items.every(row => agreesWithText(row).agrees), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
    }

    const big = parseChangeSetCard(wireOf(fixture('set-uniform-25')))

    assert.equal(big.items.length, 25)
    assert.ok(big.items.some(row => row.amount === '4,244.00'), 'an amount of 1,000.00 and more, with its separator')
    assert.deepEqual(big.items[3].lineNos, [1, 2], 'an entry that moves two lines names both')
    assert.equal(big.uniform.from, '6025 Subcontractor Pay G&A (id 264)')
    assert.equal(big.uniform.to, '5005 Cost of Goods Sold:Subcontractors (id 246)')
    assert.equal(big.uniform.total, '65,325.00')
    assert.match(big.items[1].party, /^Northgate Framing and Finish Carpentry Contractors of the Upper Valley$/, 'a long name, wrapped in the text, whole on the card')
    assert.ok(parseChangeSetCard(wireOf(fixture('set-uniform-why'))).items.every(row => /^Recode draw \d to COGS$/.test(row.why)), 'differing reasons ride on each row')
    assert.equal(parseChangeSetCard(wireOf(fixture('set-uniform-eur'))).uniform.currency, 'EUR', 'a shared currency the text names is drawn')
    assert.equal(big.uniform.currency, '', 'books with no currency on the entries name none')
    assert.deepEqual(big.items[4].projects, ['4100005'], 'a project is its own field, never the customer')
    assert.ok(big.items[4].customers.length === 1 && !big.items.some((row, i) => i !== 4 && row.projects.length), 'only the entry with a project names one')
  })

  it('the event the member runtime really sends is read, and the native approval for it is recognised as this preview', () => {
    for (const name of UNIFORM) {
      const got = previewFromEvent(realEvent(name))

      assert.ok(got, name)
      assert.equal(got.wire.schema, UNIFORM_SCHEMA)
      assert.ok(isApprovalFor(filtered(nativeCommand(name)), fixture(name).change_set), name)
    }
  })

  it('the card: one table, a row per entry, the change once, Approve all N / Reject all N, no carousel and no raw text', () => {
    const fx = fixture('set-uniform-25')
    const set = parseChangeSetCard(wireOf(fx))
    const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
    const tree = walk(ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store }))
    const text = tree.text.join(' ')

    assert.equal(tree.nodes.filter(n => 'data-change-set-row' in n.props).length, 25)
    assert.equal(tree.nodes.filter(n => 'data-change-set-row-fingerprint' in n.props).map(n => n.props['data-change-set-row-fingerprint']).join(), fx.items.map(i => i.fingerprint).join())
    assert.ok(!tree.nodes.some(n => 'data-carousel-dots' in n.props || 'data-carousel-next' in n.props), 'no carousel')
    assert.ok(!tree.nodes.some(n => n.type === 'pre'), 'no text block')
    for (const needle of ['Approve all 25', 'Reject all 25', '6025 Subcontractor Pay G&A (id 264)', '5005 Cost of Goods Sold:Subcontractors (id 246)', 'Total moved, 25 entries', '65,325.00',
      'Recode subcontractor cost from 6025 G&A to 5005 COGS', fx.fingerprint]) {
      assert.ok(text.includes(needle), needle)
    }
    assert.ok(!text.includes('QUICKBOOKS CHANGE SET') && !text.includes('ITEM FINGERPRINT'), 'the card draws, it does not paste the text')
  })

  it('anything that is not exactly the text is the native card: a changed amount, name, total, row, line, layout or schema', () => {
    const fx = fixture('set-uniform-25')
    const refused = (label, wire) => {
      const set = parseChangeSetCard(wire)

      assert.ok(set === null || ui.assess(set).ok === false, `${label}: must not be drawn`)
    }

    refused('an amount retyped in the text', wireOf(fx, { text: fx.change_set.replace('  1,087.25 ', '  1,078.25 ') }))
    const party = copy(fx.ledger_change_set)
    party.items[2].display.party = 'Someone Else'
    refused('a name in the payload that the text does not say', wireOf(fx, { ledger: party }))
    const amount = copy(fx.ledger_change_set)
    amount.items[0].display.amount = '951.00'
    amount.uniform.total = '65,326.00'
    refused('an amount and total that add up but are not the text', wireOf(fx, { ledger: amount }))
    const total = copy(fx.ledger_change_set)
    total.uniform.total = '65,325.01'
    refused('a total the rows do not add up to', wireOf(fx, { ledger: total }))
    const dropped = copy(fx.ledger_change_set)
    dropped.items.pop()
    dropped.count = 24
    dropped.uniform.count = 24
    refused('a row left out', wireOf(fx, { ledger: dropped }))
    refused('a line added to the text', wireOf(fx, { text: fx.change_set.replace('\nNothing is sent', '\nAlso moves the vendor.\nNothing is sent') }))
    const swapped = copy(fx.ledger_change_set)
    ;[swapped.items[0], swapped.items[1]] = [swapped.items[1], swapped.items[0]]
    refused('two rows swapped', wireOf(fx, { ledger: swapped }))
    const layout = copy(fx.ledger_change_set)
    layout.layout = 'uniform-class'
    assert.equal(parseChangeSetCard(wireOf(fx, { ledger: layout })), null, 'an unknown layout is never drawn')
    const field = copy(fx.ledger_change_set)
    field.uniform.field = 'ClassRef'
    assert.equal(parseChangeSetCard(wireOf(fx, { ledger: field })), null, 'an unknown field is never drawn')
    assert.equal(parseChangeSetCard(wireOf(fx, { schema: 'qbo-change-set/3' })), null, 'a /4 payload announced as /3 is never drawn')
    refused('another fingerprint in the result', wireOf(fx, { fingerprint: '000000000000' }))
    const eur = fixture('set-uniform-eur')
    const noCurrency = copy(eur.ledger_change_set)
    noCurrency.uniform.currency = null
    refused('a currency the text names but the payload drops', wireOf(eur, { ledger: noCurrency }))
    const otherCurrency = copy(eur.ledger_change_set)
    otherCurrency.uniform.currency = 'USD'
    refused('another currency in the payload', wireOf(eur, { ledger: otherCurrency }))
    const noProject = copy(fx.ledger_change_set)
    noProject.items[4].display.projects = []
    refused('a project the text names but the payload drops', wireOf(fx, { ledger: noProject }))
  })

  it('a bill recode next to a credit-memo recode is not uniform: the full layout (/3), drawn as a set as before', () => {
    const fx = fixture('set-near-uniform')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(fx.ledger_change_set.schema, 'qbo-change-set/3')
    assert.equal(fx.ledger_change_set.layout, 'full')
    assert.notEqual(set.kind, 'uniform')
    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
  })

  it('pyWrap wraps exactly as Python textwrap does (break_long_words, no hyphen breaks, code points)', () => {
    // expected values printed by CPython 3 textwrap.wrap with the same arguments
    assert.deepEqual(pyWrap('Northgate Framing and Finish Carpentry Contractors of the Upper Valley | line 1', 30, '   1 ab ', '     '),
      ['   1 ab Northgate Framing and', '     Finish Carpentry', '     Contractors of the Upper', '     Valley | line 1'])
    assert.deepEqual(pyWrap(`${'x'.repeat(90)} tail`, 40), ['x'.repeat(40), 'x'.repeat(40), `${'x'.repeat(10)} tail`])
    assert.deepEqual(pyWrap('Supplies \u{1F7E2} for the north yard, split per the estimate ok', 20, 'Reason:  ', '         '),
      ['Reason:  Supplies \u{1F7E2}', '         for the', '         north yard,', '         split per', '         the', '         estimate ok'])
    assert.deepEqual(pyWrap('word  with   spaces', 8), ['word', 'with', 'spaces'])
  })
})
