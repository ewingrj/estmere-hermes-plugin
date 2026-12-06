// Two more compact layouts under `qbo-change-set/4` (RJ Dec 6, "yes to both"): customer payments applied to open invoices (`apply-payments`) and expense
// lines linked to a customer/job (`link-customer`). The plugin draws either as one table card only when the payload, rebuilt line for line into the gateway's
// own text, IS the text; anything else (a changed character, a row that does not add up, an unknown layout) is the native card.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, isApprovalFor, parseChangeSetCard, previewFromEvent, UNIFORM_SCHEMA } from '../../src/features/qbo-change-sets/model.js'
import { filtered, fixture, nativeCommand, realEvent } from './helpers.mjs'

const APPLY = ['set-apply-two', 'set-apply-25', 'set-apply-why']
const LINK = ['set-link-two', 'set-link-25']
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
const view = fx => {
  const set = parseChangeSetCard(wireOf(fx))
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store }))
  return { set, text: tree.text.join(' '), tree }
}
const refused = (label, wire) => {
  const set = parseChangeSetCard(wire)

  assert.ok(set === null || ui.assess(set).ok === false, `${label}: must not be drawn`)
}

describe('payments applied to open invoices (qbo-change-set/4, apply-payments)', () => {
  it('draws the 2-, 25- and per-reason fixtures: rebuilt from the payload, the text is identical, so every row is the text\'s own', () => {
    for (const name of APPLY) {
      const fx = fixture(name)
      const set = parseChangeSetCard(wireOf(fx))

      assert.equal(fx.ledger_change_set.schema, UNIFORM_SCHEMA, name)
      assert.equal(set.kind, 'apply', name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.count, fx.count, name)
      assert.deepEqual(set.items.map(row => row.fingerprint), fx.items.map(i => i.fingerprint), `${name}: every payment keeps its own fingerprint`)
      assert.ok(set.items.every(row => agreesWithText(row).agrees), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
    }
    const big = parseChangeSetCard(wireOf(fixture('set-apply-25')))

    assert.equal(big.items.length, 25)
    assert.equal(big.apply.invoices, 50)
    assert.equal(big.apply.closed, 25)
    assert.equal(big.apply.unappliedLeft, '2,500.00')
    assert.deepEqual(big.items[0].applications.map(a => [a.openBefore, a.applied, a.openAfter]), [['1,180.00', '1,180.00', '0.00'], ['260.00', '160.00', '100.00']], 'amounts of 1,000.00 and more')
    assert.match(big.items[4].applications[0].docNumber, /^INVOICE-2026-PHASE-TWO-/, 'a long invoice number, wrapped in the text, whole on the card')
    assert.ok(big.items[1].customer.startsWith('Juniper Street Duplex, Phase Two'), 'a long customer name')
    assert.ok(parseChangeSetCard(wireOf(fixture('set-apply-why'))).items.every(row => /^Apply receipt \d to its invoices$/.test(row.why)), 'differing reasons ride on each row')
  })

  it('the card: a row per payment and per invoice, Approve all N, no carousel and no raw text', () => {
    const fx = fixture('set-apply-25')
    const { text, tree } = view(fx)

    assert.equal(tree.nodes.filter(n => 'data-change-set-row' in n.props).length, 25)
    assert.equal(tree.nodes.filter(n => 'data-change-set-application' in n.props).length, 50)
    assert.equal(tree.nodes.filter(n => 'data-change-set-closed' in n.props).length, 25)
    assert.equal(tree.nodes.filter(n => 'data-change-set-row-fingerprint' in n.props).map(n => n.props['data-change-set-row-fingerprint']).join(), fx.items.map(i => i.fingerprint).join())
    assert.ok(!tree.nodes.some(n => 'data-carousel-dots' in n.props || n.type === 'pre'), 'no carousel, no text block')
    for (const needle of ['Approve all 25', 'Reject all 25', '25 payments applied to open invoices', 'Total applied, 25 payments', fx.ledger_change_set.apply.total,
      'Invoices closed in full: 25 of 50. Unapplied left on these payments: 2,500.00.', 'Apply October receipts to open invoices', fx.fingerprint]) {
      assert.ok(text.includes(needle), needle)
    }
    assert.ok(!text.includes('QUICKBOOKS CHANGE SET') && !text.includes('ITEM FINGERPRINT'), 'the card draws, it does not paste the text')
  })

  it('anything that is not exactly the text is the native card', () => {
    const fx = fixture('set-apply-25')
    refused('an applied amount retyped in the text', wireOf(fx, { text: fx.change_set.replace('     1,180.00     1,180.00', '     1,180.00     1,108.00') }))
    const applied = copy(fx.ledger_change_set)
    applied.items[0].display.applications[1].applied = '161.00'
    applied.items[0].display.applications[1].open_after = '99.00'
    refused('an application the text does not say (open after adds up)', wireOf(fx, { ledger: applied }))
    const sums = copy(fx.ledger_change_set)
    sums.items[0].display.applications[1].open_after = '99.00'
    refused('an invoice row that does not add up', wireOf(fx, { ledger: sums }))
    const customer = copy(fx.ledger_change_set)
    customer.items[2].display.customer = 'Someone Else'
    refused('a customer the text does not say', wireOf(fx, { ledger: customer }))
    const total = copy(fx.ledger_change_set)
    total.apply.total = '1.00'
    refused('a total the rows do not add up to', wireOf(fx, { ledger: total }))
    const closed = copy(fx.ledger_change_set)
    closed.apply.closed = 24
    refused('a closed count that is not the rows\'', wireOf(fx, { ledger: closed }))
    const dropped = copy(fx.ledger_change_set)
    dropped.items[3].display.applications.pop()
    refused('an invoice left out', wireOf(fx, { ledger: dropped }))
    const swapped = copy(fx.ledger_change_set)
    ;[swapped.items[0], swapped.items[1]] = [swapped.items[1], swapped.items[0]]
    refused('two payments swapped', wireOf(fx, { ledger: swapped }))
    refused('a line added to the text', wireOf(fx, { text: fx.change_set.replace('\nNothing is sent', '\nAlso changes the deposit account.\nNothing is sent') }))
    const layout = copy(fx.ledger_change_set)
    layout.layout = 'apply-credit-memos'
    assert.equal(parseChangeSetCard(wireOf(fx, { ledger: layout })), null, 'an unknown layout is never drawn')
    assert.equal(parseChangeSetCard(wireOf(fx, { schema: 'qbo-change-set/3' })), null, 'a /4 payload announced as /3 is never drawn')
    refused('another fingerprint in the result', wireOf(fx, { fingerprint: '000000000000' }))
  })
})

describe('lines linked to a customer/job (qbo-change-set/4, link-customer)', () => {
  it('draws the 2- and 25-entry fixtures, every row the text\'s own', () => {
    for (const name of LINK) {
      const fx = fixture(name)
      const set = parseChangeSetCard(wireOf(fx))

      assert.equal(set.kind, 'link', name)
      assert.deepEqual(set.problems, [], name)
      assert.deepEqual(set.items.map(row => row.fingerprint), fx.items.map(i => i.fingerprint), name)
      assert.deepEqual(ui.assess(set), { ok: true, reasons: [] }, name)
    }
    const big = parseChangeSetCard(wireOf(fixture('set-link-25')))

    assert.deepEqual(big.items[0].moves.map(m => [m.lineNos, m.from, m.to, m.billable]), [[[1], '(none)', 'Harbor View Remodel', 'NotBillable']])
    assert.deepEqual(big.items[2].moves.map(m => [m.from, m.to]), [['Mill Pond ADU', 'Harbor View Remodel']], 'a line moved from one job to another')
    assert.equal(big.items[3].moves.length, 2, 'one entry, two lines, two jobs')
    assert.ok(big.items.some(row => row.amount === '4,244.00'))
    assert.equal(big.link.total, '65,325.00')
  })

  it('the card: a row per entry, customer before -> after and the billable status, Approve all N', () => {
    const fx = fixture('set-link-25')
    const { text, tree } = view(fx)

    assert.equal(tree.nodes.filter(n => 'data-change-set-row' in n.props).length, 25)
    assert.equal(tree.nodes.filter(n => 'data-change-set-move' in n.props).length, 26)
    assert.ok(!tree.nodes.some(n => 'data-carousel-dots' in n.props || n.type === 'pre'))
    for (const needle of ['Approve all 25', '25 Bills linked to a customer/job', 'Total linked, 25 entries', '65,325.00', 'billable status stays NotBillable', 'Mill Pond ADU', fx.fingerprint]) {
      assert.ok(text.includes(needle), needle)
    }
  })

  it('anything that is not exactly the text is the native card', () => {
    const fx = fixture('set-link-25')
    refused('a customer retyped in the text', wireOf(fx, { text: fx.change_set.replace('(none) -> Mill Pond ADU', '(none) -> Mill Pond ADV') }))
    const to = copy(fx.ledger_change_set)
    to.items[0].display.moves[0].to = 'Mill Pond ADU'
    refused('a customer in the payload the text does not say', wireOf(fx, { ledger: to }))
    const billable = copy(fx.ledger_change_set)
    billable.items[0].display.moves[0].billable = 'Billable'
    refused('another billable status', wireOf(fx, { ledger: billable }))
    const noBillable = copy(fx.ledger_change_set)
    noBillable.items[0].display.moves[0].billable = ''
    refused('a move without its billable status', wireOf(fx, { ledger: noBillable }))
    const amount = copy(fx.ledger_change_set)
    amount.items[0].display.amount = '951.00'
    amount.link.total = '65,326.00'
    refused('an amount and total that add up but are not the text', wireOf(fx, { ledger: amount }))
    const lines = copy(fx.ledger_change_set)
    lines.items[3].display.moves.pop()
    refused('a line left out', wireOf(fx, { ledger: lines }))
    const entity = copy(fx.ledger_change_set)
    entity.link.txn_type = 'JournalEntry'
    assert.equal(parseChangeSetCard(wireOf(fx, { ledger: entity })), null, 'only bills and expenses')
  })

  it('review round 1: the same text split into other fields, an unknown billable status, or another headline is never drawn', () => {
    const fx = fixture('set-link-25')
    // bill 4 links two lines: put its first move inside the vendor and keep only the second as a move. The rebuilt text is identical.
    const split = copy(fx.ledger_change_set)
    const row = split.items[3].display
    const first = row.moves.shift()
    row.party = `${row.party} | line ${first.line_nos.join(', ')}: ${first.from} -> ${first.to}, billable status stays ${first.billable}`
    const set = parseChangeSetCard(wireOf(fx, { ledger: split }))
    assert.deepEqual(set.problems.filter(p => p.startsWith('the text is not')), [], 'the rebuilt text is the same text')
    refused('a move hidden in the vendor', wireOf(fx, { ledger: split }))
    const odd = copy(fixture('set-link-two'))
    odd.change_set = odd.change_set.replaceAll('stays NotBillable', 'stays Odd')
    odd.ledger_change_set.items.forEach(i => i.display.moves.forEach(m => { m.billable = 'Odd' }))
    refused('a billable status outside QuickBooks\' own set', wireOf(odd))
    for (const name of ['set-link-two', 'set-apply-two', 'set-uniform-two']) {
      const f = fixture(name)
      const headline = copy(f.ledger_change_set)
      headline.headline = '2 changes: 2 delete Bill'
      refused(`${name}: a headline that is not the set`, wireOf(f, { ledger: headline }))
      assert.equal(parseChangeSetCard(wireOf(f)).headline, f.ledger_change_set.headline, `${name}: the subtitle is the validated set`)
    }
  })
})

describe('both: what the member runtime really sends, and a mixed set', () => {
  it('review round 2: the shipped bundle (plugin.js, every src module concatenated) parses: no name is declared twice across modules', () => {
    const run = spawnSync(process.execPath, ['--check', join(here, '../../plugin.js')], { encoding: 'utf8' })

    assert.equal(run.status, 0, run.stderr)
  })

  it('the real tool.complete event is read and the native approval for it is recognised as this preview', () => {
    for (const name of [...APPLY, ...LINK]) {
      const got = previewFromEvent(realEvent(name))

      assert.ok(got, name)
      assert.equal(got.wire.schema, UNIFORM_SCHEMA)
      assert.ok(isApprovalFor(filtered(nativeCommand(name)), fixture(name).change_set), name)
    }
  })

  it('a payment application next to a customer link is neither: the full layout (/3), never drawn as a compact card', () => {
    const fx = fixture('set-near-apply')
    const set = parseChangeSetCard(wireOf(fx))

    assert.equal(fx.ledger_change_set.schema, 'qbo-change-set/3')
    assert.equal(fx.ledger_change_set.layout, 'full')
    assert.ok(!['apply', 'link', 'uniform'].includes(set.kind))
  })
})
