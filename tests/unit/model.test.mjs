import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { agreesWithText, fingerprintOf, isApprovalFor, MAX_ITEMS, moneyText, normText, parseChangeSetCard, previewFromEvent, safeText } from '../../src/features/qbo-change-sets/model.js'
import { filtered, fixture, id, nativeCommand, previewEvent, realEvent } from './helpers.mjs'

const wire = (name, dir = '') => {
  const fx = fixture(`${dir}${name}`)

  return { fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set }
}
const ALL = ['je-edit', 'credit-memo-recode', 'memo-only', 'je-create', 'je-delete', 'invoice-void', 'set-mixed', 'set-create-two', 'je-edit-wide', 'set-wide-two', 'payment-create', 'je-remove-two', 'je-remove-all', 'credit-memo-recorded-total', 'je-create-edges', 'payment-applied', 'invoice-edges', 'customer-rename']
const V2 = ['je-edit', 'credit-memo-recode', 'memo-only', 'je-create', 'je-delete', 'invoice-void', 'set-mixed', 'set-create-two']

describe('model: the set', () => {
  it('reads the set fingerprint from the first line of the text, as the native card shows it', () => {
    for (const name of ALL) {
      assert.equal(fingerprintOf(fixture(name).change_set), fixture(name).fingerprint, name)
    }

    assert.equal(fingerprintOf('no fingerprint here'), '')
    assert.equal(fingerprintOf('QUICKBOOKS CHANGE SET [qbo-change-set/2] 4 changes fingerprint ead0d98de92e\nfingerprint 000000000000'), 'ead0d98de92e')
  })

  it('draws every gateway fixture, with no problems, and every drawn account and amount is in the text', () => {
    for (const name of ALL) {
      const set = parseChangeSetCard(wire(name))

      assert.ok(set, name)
      assert.deepEqual(set.problems, [], name)
      assert.equal(set.count, fixture(name).count)
      assert.equal(set.fingerprint, fixture(name).fingerprint)

      for (const card of set.items) {
        assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] }, `${name} item ${card.position}`)
      }
    }
  })

  it('a single change keeps the Ledger marks: green new/changed lines, red lines as they are now; create is all green', () => {
    const edit = parseChangeSetCard(wire('je-edit')).items[0]

    assert.equal(edit.operation, 'update')
    assert.deepEqual(edit.lines.map(l => l.mark), ['add'], 'the diff card draws only the line the edit changes')
    assert.equal(edit.unchanged, 1)
    assert.deepEqual(edit.beforeLines.map(l => l.mark), ['remove'])
    assert.equal(edit.balance.debit, edit.balance.credit)
    // the same edit from a gateway before the diff card (/2): the whole entry, the unchanged line unmarked
    const old = parseChangeSetCard(wire('je-edit', 'v2/')).items[0]

    assert.deepEqual(old.lines.map(l => l.mark), ['add', ''])
    assert.equal(old.unchanged, 0)
    assert.ok(parseChangeSetCard(wire('je-create')).items[0].lines.every(l => l.mark === 'add'))
    assert.equal(parseChangeSetCard(wire('memo-only', 'v2/')).items[0].was.text, 'no memo')
    const memoChip = parseChangeSetCard(wire('memo-only')).items[0]

    assert.deepEqual([memoChip.was.text, memoChip.now.text], ['no memo', '“Freight Oct, reclassified 2026-11-27 per RJ”'], 'a /3 memo change is the header chip, read from the text')
  })

  it('a set is split at its items: each item has its own text, fingerprint, head rows and operation, in order', () => {
    const set = parseChangeSetCard(wire('set-mixed'))

    assert.equal(set.count, 4)
    assert.deepEqual(set.items.map(c => c.operation), ['update', 'update', 'delete', 'void'])
    assert.deepEqual(set.items.map(c => c.fingerprint), fixture('set-mixed').items.map(i => i.fingerprint))
    assert.equal(set.destructive, 2)
    assert.match(set.items[0].text, /^ITEM 1 of 4/)
    assert.doesNotMatch(set.items[0].text, /ITEM 2 of 4/)
    assert.ok(set.items.every(c => (c.head.find(([k]) => k === 'Client') || [])[1] === 'Acme Co (acme-co)'), 'the set header rows are on every item')
    assert.equal((set.items[2].head.find(([k]) => k === 'Change') || [])[1], 'DELETE JournalEntry Id 151 (J-1050)')
    assert.match(set.text, /ITEM 4 of 4/, 'the exact text is the whole set')
  })

  it('delete and void draw the whole entry in red', () => {
    for (const [name, op] of [['je-delete', 'delete'], ['invoice-void', 'void']]) {
      const item = parseChangeSetCard(wire(name)).items[0]

      assert.equal(item.operation, op)
      assert.ok(item.lines.length > 0 && item.lines.every(l => l.mark === 'remove'), name)
    }

    const [, , del, vd] = parseChangeSetCard(wire('set-mixed')).items

    assert.ok(del.lines.every(l => l.mark === 'remove') && vd.lines.every(l => l.mark === 'remove'))
  })

  it('does not trust a preview that disagrees with itself: it says so, it does not draw it as proven', () => {
    const w = wire('set-mixed')
    const fp = { ...w, fingerprint: '000000000000' }
    const ledgerFp = { ...w, ledger: { ...w.ledger, fingerprint: '111111111111' } }
    const itemFp = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map((item, i) => (i === 1 ? { ...item, fingerprint: '222222222222' } : item)) } }

    assert.match(parseChangeSetCard(fp).problems.join(), /preview result and the text/)
    assert.match(parseChangeSetCard(ledgerFp).problems.join(), /drawing model and the text/)
    assert.match(parseChangeSetCard(itemFp).problems.join(), /item 2/)
  })

  it('draws nothing it does not understand: wrong schema, no items, too many items, cut text, a set whose text has the wrong number of items', () => {
    const w = wire('set-mixed')

    assert.equal(parseChangeSetCard({ ...w, schema: 'qbo-change-set/1' }), null)
    assert.equal(parseChangeSetCard({ ...w, ledger: { ...w.ledger, items: [] } }), null)
    assert.equal(parseChangeSetCard({ ...w, ledger: { ...w.ledger, items: Array.from({ length: MAX_ITEMS + 1 }, () => w.ledger.items[0]) } }), null)
    assert.equal(parseChangeSetCard({ ...w, text: w.text.slice(0, w.text.lastIndexOf('\n====')) }), null)
    assert.equal(parseChangeSetCard({ ...w, text: 'x'.repeat(40_000) }), null)
    assert.equal(parseChangeSetCard(null), null)
  })

  it('every field the request sets is visible, and hostile QuickBooks strings are escaped, never markup', () => {
    const w = wire('je-edit', 'v2/')
    const hostile = { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: { ...item.display, memo: '<img src=x onerror=1>\u202e\u200b', lines: item.display.lines.map(l => ({ ...l, account: `${l.account}\u202e<b>` })) } })) }
    const card = parseChangeSetCard({ ...w, ledger: hostile }).items[0]

    assert.doesNotMatch(card.memo, /[\u202e\u200b]/)
    assert.match(card.memo, /\\u202e\\u200b/)
    assert.ok(card.lines.every(l => !/\u202e/.test(l.account)))
    // The exact text, with every field the request sets, is always one click away on the card, whole.
    assert.equal(parseChangeSetCard(w).text, w.text)
  })

  it('draws a change the text does not back as untrusted (an account or amount missing from the text)', () => {
    const w = wire('je-edit')
    const forged = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: { ...item.display, lines: item.display.lines.map(l => ({ ...l, amount: 99999.99 })) } })) } }
    const card = parseChangeSetCard(forged).items[0]

    assert.equal(agreesWithText(card).agrees, false)
  })

  it('the approval for a preview is the pending approval whose text holds exactly the gateway text for it (whole set included)', () => {
    for (const name of ALL) {
      assert.equal(isApprovalFor(filtered(nativeCommand(name)), fixture(name).change_set), true, name)
    }

    assert.equal(isApprovalFor(filtered(nativeCommand('je-edit')), fixture('memo-only').change_set), false)
    assert.equal(isApprovalFor(nativeCommand('set-mixed'), fixture('je-edit').change_set), false, 'a set approval is not the approval for one of its items')
    assert.equal(isApprovalFor(fixture('je-edit').change_set, fixture('je-edit').change_set), false, 'without the write tool line it is not the QuickBooks write')
    assert.equal(normText('a ⟨+35 whitespace chars⟩ b\n c'), 'abc')
  })

  it('takes the preview from any of the envelope shapes the app can receive', () => {
    const fx = fixture('je-edit')
    const body = { ...fx, preview_id: id(7) }
    const tool = 'mcp__estie__estmere_qbo_api_preview'

    for (const result of [body, JSON.stringify(body), { result: JSON.stringify(body) }, { result: body }, { structuredContent: body }]) {
      assert.equal(previewFromEvent({ payload: { name: tool, result }, type: 'tool.complete' })?.previewId, id(7))
    }

    assert.equal(previewFromEvent(previewEvent(id(8), fx))?.previewId, id(8))
    assert.equal(previewFromEvent(previewEvent(id(9), fixture('set-mixed')))?.wire.fingerprint, fixture('set-mixed').fingerprint)
  })

  it('reads the preview from the REAL event: the gateway envelope {result: "<json>"} -> {outcome, reason, data: preview} (the first live test missed it one level up)', () => {
    for (const name of ALL) {
      const got = previewFromEvent(realEvent(name))

      assert.ok(got, `${name}: no preview found in the real event`)
      assert.equal(got.previewId, fixture(name).preview_id)
      assert.equal(got.wire.fingerprint, fixture(name).fingerprint)
      assert.ok(parseChangeSetCard(got.wire), name)
    }
  })

  it('a failed or refused preview, or an envelope without data, yields nothing (and never throws)', () => {
    const ev = realEvent('je-edit')
    const refused = { ...ev, payload: { ...ev.payload, result: { result: JSON.stringify({ outcome: 'needs_clarification', reason: 'x', message: 'no' }) } } }
    const error = { ...ev, payload: { ...ev.payload, result: { error: 'boom' } } }

    assert.equal(previewFromEvent(refused), null)
    assert.equal(previewFromEvent(error), null)
    assert.equal(previewFromEvent({ payload: { name: ev.payload.name, result: null }, type: 'tool.complete' }), null)
  })

  it('draws hostile strings as escapes', () => {
    assert.equal(safeText('a\u202eb\u200bc'), 'a\\u202eb\\u200bc')
  })
})

describe('model: the diff card (qbo-change-set/3: an update draws the lines it changes, with the whole entry\'s totals)', () => {
  const drawable = (card, name) => {
    assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] }, name)
    assert.equal(card.fieldsMore, 0, name)
  }

  it('(a) a two-line update to a 60-line journal entry: the two lines before and after, 58 unchanged counted, whole-entry totals, balanced', () => {
    const fx = fixture('je-edit-wide')
    const set = parseChangeSetCard(wire('je-edit-wide'))

    assert.equal(fx.ledger_change_set.schema, 'qbo-change-set/3')
    assert.ok(JSON.stringify(fx).length < 8_000, 'the preview the model also reads stays small')
    assert.deepEqual(set.problems, [])
    const card = set.items[0]

    drawable(card, 'je-edit-wide')
    assert.equal(card.operation, 'update')
    assert.deepEqual(card.lines.map(l => [l.no, l.mark, l.account, l.side, l.amount]), [
      [5, 'add', '6120 Shipping Expense (id 62)', 'debit', 1075],
      [6, 'add', '2100 Accounts Payable (id 21)', 'credit', 1075]
    ])
    assert.deepEqual(card.beforeLines.map(l => [l.no, l.mark, l.account]), [[5, 'remove', '6100 Freight (id 61)'], [6, 'remove', '1200 Accounts Receivable (id 12)']])
    assert.equal(card.unchanged, 58)
    assert.equal(card.lineCount, 60)
    assert.deepEqual(card.wholeTotals, { credit: 4_631_250, debit: 4_631_250 })
    // 30 pairs of 1000 + 37.5 * k: 30 * 1000 + 37.5 * 435 = 46,312.50 on each side, the entry's totals and not the two drawn lines' 1,075.00
    assert.deepEqual(card.balance, { credit: 4_631_250, debit: 4_631_250 })
    assert.match(card.text, /46,312\.50/)
  })

  it('(b) a delete still draws the whole entry, in red, with its totals', () => {
    for (const [name, op] of [['je-delete', 'delete'], ['invoice-void', 'void']]) {
      const card = parseChangeSetCard(wire(name)).items[0]

      drawable(card, name)
      assert.equal(card.operation, op)
      assert.equal(card.unchanged, 0)
      assert.ok(card.lines.length > 0 && card.lines.every(l => l.mark === 'remove'), name)
    }

    const del = parseChangeSetCard(wire('je-delete')).items[0]

    assert.deepEqual(del.lines.map(l => [l.no, l.account, l.amount]), [[1, '6120 Shipping Expense (id 62)', 500], [2, '1200 Accounts Receivable (id 12)', 500]])
    assert.deepEqual(del.balance, { credit: 50_000, debit: 50_000 })
  })

  it('(c) a multi-item set: every item draws, in order, with its own changed lines and its own entry totals', () => {
    for (const name of ['set-wide-two', 'set-mixed']) {
      const set = parseChangeSetCard(wire(name))

      assert.deepEqual(set.problems, [], name)
      set.items.forEach(card => drawable(card, `${name} item ${card.position}`))
    }

    const wide = parseChangeSetCard(wire('set-wide-two'))

    assert.equal(wide.count, 2)
    assert.deepEqual(wide.items.map(c => [c.position, c.lines.length, c.unchanged, c.balance.debit]), [[1, 2, 58, 4_631_250], [2, 2, 58, 4_631_250]])
    const mixed = parseChangeSetCard(wire('set-mixed'))

    assert.deepEqual(mixed.items.map(c => c.operation), ['update', 'update', 'delete', 'void'])
    assert.deepEqual(mixed.items.map(c => c.unchanged), [1, 1, 0, 0])
  })

  it('every /3 preview is read from the real event, and a /2 preview from an older gateway still draws as before', () => {
    for (const name of ['je-edit-wide', 'set-wide-two']) {
      assert.equal(previewFromEvent(realEvent(name))?.wire.schema, 'qbo-change-set/3', name)
    }
    for (const name of V2) {
      const set = parseChangeSetCard(wire(name, 'v2/'))

      assert.ok(set, name)
      assert.deepEqual(set.problems, [], name)
      set.items.forEach(card => assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] }, `v2 ${name}`))
    }
  })

  it('whole-entry totals the text does not back are not drawn as proven (a forged total)', () => {
    const w = wire('je-edit-wide')
    const forged = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: { ...item.display, totals: { ...item.display.totals, debit: 99_999.99, credit: 99_999.99 } } })) } }
    const lineSum = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: { ...item.display, totals: { ...item.display.totals, debit: 1075, credit: 1075 } } })) } }
    const none = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: { ...item.display, totals: undefined } })) } }

    assert.deepEqual(agreesWithText(parseChangeSetCard(forged).items[0]).missing, ['totals'])
    assert.deepEqual(agreesWithText(parseChangeSetCard(lineSum).items[0]).missing, ['totals'], 'a line amount that is also printed is not the entry total')
    assert.ok(agreesWithText(parseChangeSetCard(none).items[0]).missing.includes('totals'), '/3 without totals is not drawn as proven')
  })

  it('every drawn row is bound to its own row of the text: number, account start, column and exact amount', () => {
    const w = wire('je-edit-wide')
    const edit = fn => ({ ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, display: fn(item.display) })) } })
    const agrees = raw => agreesWithText(parseChangeSetCard(raw).items[0]).agrees
    const lines = (d, f) => ({ ...d, lines: d.lines.map(f) })

    assert.equal(agrees(w), true)
    assert.equal(agrees(edit(d => lines(d, l => (l.line_no === 5 ? { ...l, line_no: 7 } : l)))), false, 'another line number')
    assert.equal(agrees(edit(d => lines(d, l => (l.line_no === 5 ? { ...l, posting_type: 'Credit' } : l)))), false, 'the other column')
    assert.equal(agrees(edit(d => lines(d, l => (l.line_no === 5 ? { ...l, amount: 75 } : l)))), false, '75.00 is inside 1,075.00 but is not that row')
    assert.equal(agrees(edit(d => lines(d, l => (l.line_no === 5 ? { ...l, account: '6100 Freight (id 61)' } : l)))), false, 'the before account on the after row')
    assert.equal(agrees(edit(d => ({ ...d, lines: d.lines.slice(0, 1) }))), false, 'a changed line left out')
    assert.equal(agrees(edit(d => ({ ...d, unchanged_lines: 57 }))), false, 'the unchanged count')
    const extra = parseChangeSetCard(edit(d => ({ ...d, fields: [{ path: 'CustomerRef', was: '', now: 'Someone Else (id 9)' }] }))).items[0]

    assert.deepEqual(extra.fields, [], 'a /3 card never draws the payload\'s own field list')
    assert.ok(!JSON.stringify(extra).includes('Someone Else'))
    assert.equal(agrees(edit(d => lines(d, l => (l.line_no === 5 ? { ...l, description: 'job 999 wip' } : l)))), false, 'another memo on the row')
    assert.equal(agrees(edit(d => ({ ...d, lines: [d.lines[0], d.lines[0]] }))), false, 'one row drawn twice, another left out')
    assert.equal(agrees(edit(d => ({ ...d, line_count: 61 }))), false, 'the line count')
    assert.equal(moneyText(107_500), '1,075.00')
    assert.equal(moneyText(-1_250), '-12.50')
  })

  it('a memo-only edit draws no line, the entry totals and the header change; a void draws the entry facts (customer) the text lists', () => {
    const memo = parseChangeSetCard(wire('memo-only')).items[0]

    assert.equal(memo.lines.length, 0)
    assert.equal(memo.unchanged > 0, true)
    assert.ok(memo.wholeTotals)
    assert.deepEqual(agreesWithText(memo), { agrees: true, missing: [] })
    const voided = parseChangeSetCard(wire('invoice-void')).items[0]

    assert.deepEqual(voided.fields[0], { path: 'CustomerRef', was: '', now: 'Beacon Lease (id 7)' })
    assert.deepEqual(voided.wholeTotals, { amount: 51_500 })
    assert.deepEqual(agreesWithText(voided), { agrees: true, missing: [] })
  })

  it('an update in a set marks every line it sends as changed, and its fields keep the paths the text prints', () => {
    const recode = parseChangeSetCard(wire('set-mixed')).items[1]

    assert.ok(recode.lines.every(l => l.mark === 'add') && recode.beforeLines.every(l => l.mark === 'remove'))
    assert.ok(recode.fields.every(f => !/^Line\[\d+\]/.test(f.path)), 'a field is never re-numbered by position')
  })

  it('removal-only edits, a recorded total that is not the line sum, column edges and an accountless line all draw exactly what the text says', () => {
    const two = parseChangeSetCard(wire('je-remove-two')).items[0]

    assert.deepEqual([two.lines.length, two.beforeLines.map(l => [l.no, l.mark]), two.unchanged, two.lineCount], [0, [[3, 'remove'], [4, 'remove']], 2, 2])
    assert.deepEqual(two.wholeTotals, { credit: 40_000, debit: 40_000 })
    const all = parseChangeSetCard(wire('je-remove-all')).items[0]

    assert.deepEqual([all.lines.length, all.beforeLines.length, all.lineCount], [0, 4, 0])
    assert.deepEqual(all.wholeTotals, { credit: 0, debit: 0 })
    const memo = parseChangeSetCard(wire('credit-memo-recorded-total')).items[0]

    assert.deepEqual(memo.wholeTotals, { amount: 32_500 })
    assert.deepEqual(memo.fields.map(f => [f.path, f.was, f.now]), [['Recorded total (QuickBooks recomputes it)', '350.19', ''], ['Line[Id=2].SalesItemLineDetail.Qty', '3', '1'], ['Line[Id=2].SalesItemLineDetail.UnitPrice', '25.0', '75.0']])
    const edges = parseChangeSetCard(wire('je-create-edges')).items[0]

    assert.equal(edges.lines[0].rawAccount, '6300 Supplies 🟢 (id 63)')
    assert.match(edges.lines[0].note, /line Total$/)
    const applied = parseChangeSetCard(wire('payment-applied')).items[0]

    assert.equal(applied.lines[0].rawAccount, '')
    for (const card of [two, all, memo, edges, applied]) {
      assert.deepEqual(agreesWithText(card), { agrees: true, missing: [] }, card.text.split('\n')[0])
    }
  })

  it('a recorded total of 1,000.00 or more draws: the gateway wraps that sentence one word earlier', () => {
    // textwrap at 76 columns: "... 350.19 (QuickBooks recomputes" / "it)." but "... 1,350.19 (QuickBooks" / "recomputes it)."
    const w = wire('credit-memo-recorded-total')
    const narrow = "QuickBooks' recorded total before this change: 350.19 (QuickBooks recomputes\nit)."
    const wide = "QuickBooks' recorded total before this change: 1,350.19 (QuickBooks\nrecomputes it)."

    assert.ok(w.text.includes(narrow))
    const memo = parseChangeSetCard({ ...w, text: w.text.replace(narrow, wide) }).items[0]

    assert.deepEqual(memo.fields[0], { path: 'Recorded total (QuickBooks recomputes it)', was: '1,350.19', now: '' })
    assert.deepEqual(agreesWithText(memo), { agrees: true, missing: [] })
    // a wrap that is neither of the two is still text the card cannot draw
    const odd = parseChangeSetCard({ ...w, text: w.text.replace(narrow, "QuickBooks' recorded total before this change: 1,350.19 (QuickBooks\nrecomputes it) later.") }).items[0]

    assert.equal(agreesWithText(odd).agrees, false)
  })

  it('round 3: the Change row, not the payload, says what and which; values of dashes stay; spacing and case count; wide amounts draw', () => {
    const w = wire('je-delete')
    const asVoid = { ...w, ledger: { ...w.ledger, items: w.ledger.items.map(item => ({ ...item, operation: 'void', txn_id: '152', display: { ...item.display, op: 'void_je', operation: 'void_je', txn_id: '152', doc_number: 'J-9999', date: '2026-01-01' } })) } }
    const del = parseChangeSetCard(asVoid).items[0]

    assert.deepEqual([del.operation, del.txnId, del.docNumber, del.date], ['delete', '151', 'J-1050', '2026-09-28'], 'the payload cannot turn a DELETE of 151 into a VOID of 152')
    const inv = parseChangeSetCard(wire('invoice-edges')).items[0]

    assert.deepEqual(agreesWithText(inv), { agrees: true, missing: [] })
    assert.ok(inv.fields.filter(f => f.now.includes('-'.repeat(24))).length >= 2, 'a value of dashes is a field, not taken for a rule')
    assert.equal(inv.lines[0].amount, 12_345_678.9)
    const wide = wire('je-edit-wide')
    const shouted = { ...wide, ledger: { ...wide.ledger, items: wide.ledger.items.map(item => ({ ...item, display: { ...item.display, lines: item.display.lines.map(l => ({ ...l, description: l.description.toUpperCase() })) } })) } }
    const squeezed = { ...wide, ledger: { ...wide.ledger, items: wide.ledger.items.map(item => ({ ...item, display: { ...item.display, lines: item.display.lines.map(l => ({ ...l, description: l.description.replace(/ /g, '') })) } })) } }

    assert.equal(agreesWithText(parseChangeSetCard(shouted).items[0]).agrees, false, 'case counts')
    assert.equal(agreesWithText(parseChangeSetCard(squeezed).items[0]).agrees, false, 'spaces count')
    assert.equal(parseChangeSetCard(wire('je-edit-wide')).items[0].memo, '', 'a /3 card has no memo slot: an unchanged memo is not in the text')
    const customer = parseChangeSetCard(wire('customer-rename')).items[0]

    assert.deepEqual(agreesWithText(customer), { agrees: true, missing: [] })
    assert.deepEqual(customer.fields, [{ path: 'DisplayName', was: 'North Holdings', now: 'North Holdings LLC' }])
  })

  it('a payment (no lines) draws its amount and QuickBooks\' own customer name as fields, never the request\'s stale name', () => {
    const pay = parseChangeSetCard(wire('payment-create')).items[0]

    assert.deepEqual(pay.fields.map(f => [f.path, f.now]), [['CustomerRef', 'Beacon Lease'], ['TotalAmt', '120.0']])
    assert.ok(!JSON.stringify(pay).includes('old name'))
    assert.deepEqual(agreesWithText(pay), { agrees: true, missing: [] })
  })

  it('an amount over 999.99 agrees with the text, which writes it with a thousands separator', () => {
    const card = parseChangeSetCard(wire('je-edit-wide')).items[0]

    assert.ok(card.lines.every(l => l.amount >= 1000))
    assert.match(card.text, /1,075\.00/)
    assert.equal(agreesWithText(card).agrees, true)
  })
})
