// The QuickBooks card as the Desktop draws it (ChangeSetView through a static React stand-in): the clean 0.1.2 layout, no raw approval-text block.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { agreesWithText, parseChangeSetCard } from '../../src/features/qbo-change-sets/model.js'
import { fixture } from './helpers.mjs'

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

/** Every element (type, props) and the whole visible text of a rendered tree. */
function walk(node, out = { nodes: [], text: [] }) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return out }
  if (typeof node !== 'object') { out.text.push(String(node)); return out }
  if (typeof node.type === 'function') return walk(node.type(node.props), out)
  out.nodes.push(node)
  walk(node.props.children, out)
  return out
}

function render(name, item = 0) {
  const fx = fixture(name)
  const wire = { fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: fx.change_set }
  const set = parseChangeSetCard(wire)
  set.items = [...set.items.slice(item), ...set.items.slice(0, item)]
  const store = { subscribe: () => () => {}, snapshot: () => 0, statusOf: () => ({ kind: 'pending' }), cardsFor: () => [{ previewId: fx.preview_id, requestId: 'r1' }], routeOf: () => 'c', claim: () => () => {}, decide: async () => true }
  const tree = walk(ui.__view({ previewId: fx.preview_id, sessionId: 's1', set, store }))
  return { set, tree, text: tree.text.join(' ') }
}

const noTextBlock = (tree, text, name) => {
  assert.ok(!tree.nodes.some(n => n.type === 'pre'), `${name}: no monospace text block`)
  assert.ok(!tree.nodes.some(n => 'data-change-set-verbatim' in n.props), `${name}: no verbatim section`)
  for (const raw of ['as the approval text says it', 'WHAT CHANGES', 'BEFORE', '->  AFTER', '   was: ', 'THE ENTRY AS IT IS NOW', 'ALSO CHANGES', 'QUICKBOOKS CHANGE SET']) {
    assert.ok(!text.includes(raw), `${name}: the card does not show "${raw}"`)
  }
}

describe('the drawn card: the clean layout, no approval-text block (RJ, Dec 1)', () => {
  it('(a) a two-line update to a 60-line entry: green and red rows, "58 other lines", Total with Balanced, Why, Fingerprint, Reject / Approve', () => {
    const { set, tree, text } = render('je-edit-wide')

    assert.deepEqual(ui.assess(set), { ok: true, reasons: [] })
    noTextBlock(tree, text, 'je-edit-wide')
    assert.match(text, /Lines this edit changes, as they will be \(2 of 60\)/)
    assert.match(text, /Lines this edit changes or removes \(as they are now\)/)
    assert.match(text, /58 other lines of this entry are unchanged/)
    assert.match(text, /Total \(all 60 lines\)/)
    assert.match(text, /Balanced/)
    assert.match(text, /46,312\.50/)
    for (const label of ['Why', 'Fingerprint', 'Reject', 'Approve']) assert.ok(text.includes(label), label)
    assert.equal(tree.nodes.filter(n => n.props['data-change-set-line'] === 'add').length, 2)
    assert.equal(tree.nodes.filter(n => n.props['data-change-set-line'] === 'remove').length, 2)
  })

  it('a memo edit shows the Header chip (before → after) and no text block', () => {
    const { set, tree, text } = render('je-edit')

    assert.equal(ui.assess(set).ok, true)
    noTextBlock(tree, text, 'je-edit')
    assert.match(text, /Header\s+no memo\s+→\s+“recode per RJ”/)
  })

  it('(b) a delete: the whole entry in red under the DELETE banner, no text block', () => {
    const { set, tree, text } = render('je-delete')

    assert.equal(ui.assess(set).ok, true)
    noTextBlock(tree, text, 'je-delete')
    assert.match(text, /This entry will be deleted from QuickBooks/)
    assert.equal(tree.nodes.filter(n => n.props['data-change-set-line'] === 'remove').length, 2)
    assert.match(text, /Duplicate of J-1049/)
  })

  it('(c) a set: every item draws, none with a text block', () => {
    for (const name of ['set-wide-two', 'set-mixed']) {
      const count = fixture(name).count

      for (let item = 0; item < count; item++) {
        const { set, tree, text } = render(name, item)

        assert.equal(ui.assess(set).ok, true, `${name} item ${item + 1}`)
        noTextBlock(tree, text, `${name} item ${item + 1}`)
      }
    }
  })

  it('a line of the approval text the clean card has no place for keeps the card from being drawn (the native card shows the whole text)', () => {
    const fx = fixture('je-edit-wide')
    const odd = fx.change_set.replace('\nNothing is sent to QuickBooks', '\nSomething the card cannot place\nNothing is sent to QuickBooks')
    const card = parseChangeSetCard({ fingerprint: fx.fingerprint, ledger: fx.ledger_change_set, schema: fx.ledger_change_set.schema, text: odd }).items[0]

    assert.equal(agreesWithText(card).agrees, false)
    assert.match(agreesWithText(card).missing.join(), /cannot draw: Something the card cannot place/)
  })
})
