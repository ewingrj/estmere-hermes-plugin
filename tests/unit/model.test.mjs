import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { fingerprintOf, isApprovalFor, MAX_BATCH, normText, parseBatchAttrs, parseChangeSetCard, previewFromEvent, safeText } from '../../src/features/qbo-change-sets/model.js'
import { filtered, fixture, id, nativeCommand, previewEvent } from './helpers.mjs'

describe('model', () => {
  it('reads a fingerprint from the header row or from the closing line', () => {
    assert.equal(fingerprintOf('QUICKBOOKS CHANGE SET\nChange:  UPDATE X\nFingerprint: d769ff391ed9\n----'), 'd769ff391ed9')
    assert.equal(fingerprintOf('x\nNothing is sent to QuickBooks until you approve. Fingerprint 4b56de62c679.'), '4b56de62c679')
    assert.equal(fingerprintOf('no fingerprint here'), '')
  })

  it('the native approval text, display filter applied, is the approval for its own gateway text and no other', () => {
    for (const name of ['je-edit', 'credit-memo-recode', 'memo-only', 'je-create', 'je-delete', 'invoice-void']) {
      const command = filtered(nativeCommand(name))
      assert.equal(isApprovalFor(command, fixture(name).text), true, name)
    }

    assert.equal(isApprovalFor(filtered(nativeCommand('je-edit')), fixture('memo-only').text), false)
    assert.equal(isApprovalFor('Server: estie    Tool: estmere_qbo_api_write\n' + fixture('je-edit').text, fixture('je-edit').text), true)
    assert.equal(isApprovalFor(fixture('je-edit').text, fixture('je-edit').text), false, 'without the write tool line it is not the QuickBooks write')
    assert.equal(normText('a ⟨+35 whitespace chars⟩ b\n c'), 'abc')
  })

  it('parses a batch directive: bounded, deduplicated, ids validated, fingerprints optional', () => {
    const many = Array.from({ length: 40 }, (_, i) => `id${String(i).padStart(3, '0')}abcdef`).join(',')

    assert.equal(parseBatchAttrs({ preview_ids: many }).length, MAX_BATCH)
    assert.deepEqual(parseBatchAttrs({ fingerprints: 'abcdef012345,zzz', preview_ids: `${id(1)}, ${id(1)},../x,${id(2)}` }), [
      { fingerprint: 'abcdef012345', id: id(1) },
      { fingerprint: '', id: id(2) }
    ])
    assert.deepEqual(parseBatchAttrs({}), [])
    assert.deepEqual(parseBatchAttrs({ preview_ids: 5 }), [])
  })

  it('reads delete and void as the whole entry, create and update as before', () => {
    const del = parseChangeSetCard(fixture('je-delete'))
    const vd = parseChangeSetCard(fixture('invoice-void'))

    assert.equal(del.operation, 'delete')
    assert.ok(del.lines.length && del.lines.every(l => l.mark === 'remove'))
    assert.equal(vd.operation, 'void')
    assert.equal(parseChangeSetCard(fixture('je-create')).operation, 'create')
    assert.equal(parseChangeSetCard(fixture('je-edit')).operation, 'update')
  })

  it('draws hostile strings as escapes', () => {
    assert.equal(safeText('a\u202eb\u200bc'), 'a\\u202eb\\u200bc')
  })

  it('takes the preview from any of the envelope shapes the app can receive', () => {
    const fx = fixture('je-edit')
    const body = { change_set: fx.text, ledger_change_set: fx.ledger, preview_id: id(7) }
    const tool = 'mcp__estie__estmere_qbo_api_preview'

    for (const result of [body, JSON.stringify(body), { result: JSON.stringify(body) }, { result: body }, { structuredContent: body }]) {
      assert.equal(previewFromEvent({ payload: { name: tool, result }, type: 'tool.complete' })?.previewId, id(7))
    }

    assert.equal(previewFromEvent(previewEvent(id(8), fx))?.previewId, id(8))
  })
})
