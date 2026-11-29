// The Ledger-style change-set card, drawn inline in the chat: one change, or a set of up to 25 as a carousel (1 of N). A set has ONE native approval, so one decision covers the whole set.
// Plain createElement (a Desktop plugin is one ESM file with no JSX), inline styles and the app's own theme variables, so it reads in light and dark.
// It draws what the Estie gateway returned (see store.js); the buttons answer the NATIVE approval through the store, never anything of their own.
import { createElement as h, useEffect, useState, useSyncExternalStore } from 'react'

import { agreesWithText, isPreviewId, parseChangeSetCard } from './model.js'

// -- look: the approved Ledger look, with the app's own theme variables -----------------------------------------------------
const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const muted = { color: 'var(--ui-text-tertiary)' }

function useDark() {
  const read = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  const [dark, setDark] = useState(read)

  useEffect(() => {
    const watch = new MutationObserver(() => setDark(read()))

    watch.observe(document.documentElement, { attributeFilter: ['class'], attributes: true })

    return () => watch.disconnect()
  }, [])

  return dark
}

const palette = dark => ({
  add: dark ? 'rgba(16,185,129,0.30)' : 'rgba(16,185,129,0.20)',
  remove: dark ? 'rgba(239,68,68,0.32)' : 'rgba(239,68,68,0.18)',
  green: dark ? '#34d399' : '#047857',
  red: dark ? '#fca5a5' : '#b91c1c',
  amber: dark ? '#fcd34d' : '#92400e',
  accent: dark ? '#93c5fd' : '#1d4ed8'
})

const money = value => (value === null ? '' : value.toLocaleString('en-US', { currency: 'USD', style: 'currency' }))
const fmtCents = value => money(value / 100)

const cell = { borderBottom: '1px solid var(--ui-stroke-tertiary)', padding: '5px 10px', verticalAlign: 'top' }
const head = { ...cell, ...muted, borderBottom: '1px solid var(--ui-stroke-secondary)', fontSize: '0.6875rem', fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap' }
const num = { ...cell, fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' }

function Pill({ children, tone, c }) {
  const colour = tone === 'danger' ? c.red : tone === 'success' ? c.green : c.amber

  return h(
    'span',
    {
      style: {
        background: `color-mix(in srgb, ${colour} 16%, transparent)`,
        borderRadius: 3,
        color: colour,
        fontSize: '0.65rem',
        fontWeight: 600,
        lineHeight: 1,
        padding: '3px 6px',
        whiteSpace: 'nowrap'
      }
    },
    children
  )
}

function Field({ label, children }) {
  return h(
    'div',
    { 'data-change-set-field': label.toLowerCase(), style: { alignItems: 'baseline', display: 'grid', gap: 8, gridTemplateColumns: '92px minmax(0, 1fr)' } },
    h('div', { style: { ...muted, fontSize: '0.6875rem', whiteSpace: 'nowrap' } }, label),
    h('div', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, children)
  )
}

function Banner({ children, c, tone = 'danger' }) {
  const colour = tone === 'danger' ? c.red : c.amber

  return h(
    'div',
    {
      'data-change-set-banner': tone,
      role: 'alert',
      style: { background: `color-mix(in srgb, ${colour} 16%, transparent)`, borderRadius: 3, color: colour, fontWeight: 500, padding: '6px 8px' }
    },
    children
  )
}

function Lines({ card, lines, name, title, totals, c }) {
  const ground = mark => (mark === 'add' ? c.add : mark === 'remove' ? c.remove : 'transparent')
  const debit = card.balance ? card.balance.debit : 0
  const credit = card.balance ? card.balance.credit : 0

  return h(
    'div',
    { 'data-change-set-lines': name, style: { display: 'grid', gap: 4, maxWidth: '100%', minWidth: 0 } },
    h('div', { style: { ...muted, fontSize: '0.6875rem' } }, title),
    lines.length
      ? h(
          'div',
          { style: { margin: 0, overflowX: 'auto' } },
          h(
            'table',
            { style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { style: head }, 'Account'),
                card.hasSides ? [h('th', { key: 'd', style: { ...head, textAlign: 'right' } }, 'Debit'), h('th', { key: 'c', style: { ...head, textAlign: 'right' } }, 'Credit')] : h('th', { style: { ...head, textAlign: 'right' } }, 'Amount'),
                h('th', { style: head }, 'Note')
              )
            ),
            h(
              'tbody',
              null,
              lines.map((line, index) =>
                h(
                  'tr',
                  { 'data-change-set-line': line.mark || 'same', key: index, style: { background: ground(line.mark) } },
                  h(
                    'td',
                    { style: cell },
                    line.account,
                    line.entity ? h('span', { style: { ...muted, marginLeft: 6 } }, `· ${line.entity}`) : null,
                    line.klass ? h('span', { style: { ...muted, marginLeft: 6 } }, `· class ${line.klass}`) : null
                  ),
                  card.hasSides
                    ? [h('td', { key: 'd', style: num }, line.side === 'debit' ? money(line.amount) : ''), h('td', { key: 'c', style: num }, line.side === 'debit' ? '' : money(line.amount))]
                    : h('td', { style: num }, money(line.amount)),
                  h('td', { style: { ...cell, ...muted } }, line.note)
                )
              ),
              totals && card.balance
                ? h(
                    'tr',
                    { 'data-change-set-total': '', style: { fontWeight: 600 } },
                    h('td', { style: cell }, 'Total'),
                    h('td', { style: num }, fmtCents(debit)),
                    h('td', { style: num }, fmtCents(credit)),
                    h(
                      'td',
                      { style: cell },
                      debit === credit
                        ? h('span', { 'data-change-set-balance': 'balanced', style: { color: c.green } }, 'Balanced')
                        : h('span', { 'data-change-set-balance': 'out', style: { color: c.red } }, `Out of balance by ${fmtCents(Math.abs(debit - credit))}`)
                    )
                  )
                : null
            )
          )
        )
      : h('div', { style: muted }, 'No lines were recorded for this entry.')
  )
}

function Fields({ card, c }) {
  const update = card.operation === 'update'

  return h(
    'div',
    { 'data-change-set-fields': '', style: { display: 'grid', gap: 4, minWidth: 0 } },
    h('div', { style: { ...muted, fontSize: '0.6875rem' } }, update ? 'Also changes (exact fields, before → after)' : 'Also sets (exact fields)'),
    h(
      'div',
      { style: { margin: 0, overflowX: 'auto' } },
      h(
        'table',
        { style: { borderCollapse: 'collapse', fontSize: '0.75rem', margin: 0, width: '100%' } },
        h('thead', null, h('tr', null, h('th', { style: head }, 'Field'), update ? h('th', { style: head }, 'Before') : null, h('th', { style: head }, update ? 'After' : 'Value'))),
        h(
          'tbody',
          null,
          card.fields.map(field =>
            h(
              'tr',
              { key: field.path },
              h('td', { style: { ...cell, fontFamily: mono, fontSize: '0.6875rem', overflowWrap: 'anywhere' } }, field.path),
              update ? h('td', { style: { ...cell, background: field.was && field.was !== field.now ? c.remove : 'transparent' } }, field.was || '(none)') : null,
              h('td', { style: { ...cell, background: update && field.was !== field.now ? c.add : 'transparent' } }, field.now || '(none)')
            )
          )
        )
      )
    ),
    card.fieldsMore > 0 ? h('div', { style: { ...muted, fontSize: '0.6875rem' } }, `…and ${card.fieldsMore} more fields (the exact text below lists the change in full).`) : null
  )
}

const OPERATION = {
  create: card => [card.entity === 'JournalEntry' ? 'Create journal' : `Create ${card.entity}`, 'success'],
  update: card => [card.entity === 'JournalEntry' ? 'Edit journal' : `Edit ${card.entity}`, 'warn'],
  delete: card => [`DELETE ${card.entity}`, 'danger'],
  void: card => [`VOID ${card.entity}`, 'danger']
}


// -- one item's body ---------------------------------------------------------------------------------------------------------
const cards = new WeakMap()
const cardOf = wire => {
  if (!wire) return null
  if (!cards.has(wire)) cards.set(wire, parseChangeSetCard(wire))
  return cards.get(wire)
}

const isDestructive = card => card.operation === 'delete' || card.operation === 'void'

function ItemBody({ card, claimed, c, set }) {
  const fingerprint = set.fingerprint
  const destructive = isDestructive(card)
  const edit = card.operation === 'update'
  const agreement = agreesWithText(card)
  const [label, tone] = OPERATION[card.operation](card)
  const change = (card.head.find(([k]) => k === 'Change') || [])[1]
  const dateRow = card.head.find(([k]) => k === 'Date' || k === 'Books')
  const other = card.head.filter(([k]) => !['Client', 'Company', 'Change', 'Date', 'Books', 'Set'].includes(k))
  const mismatch = claimed && fingerprint && claimed.toLowerCase() !== fingerprint
  // A drawing that does not say what the exact text says is not trusted: no colour, the text open.
  const trusted = agreement.agrees && !mismatch && set.problems.length === 0
  const drawn = trusted ? card : { ...card, lines: card.lines.map(l => ({ ...l, mark: '' })), beforeLines: card.beforeLines.map(l => ({ ...l, mark: '' })) }

  return h(
    'div',
    { 'data-change-set-body': '', 'data-change-set-operation': card.operation, style: { display: 'grid', gap: 6, padding: '10px' } },
    mismatch ? h(Banner, { c }, `This message names fingerprint ${claimed}, but the change set the gateway prepared is ${fingerprint}. Trust only the fingerprint on the approval card.`) : null,
    set.problems.length ? h(Banner, { c }, `The gateway's preview does not agree with itself (${set.problems.join('; ')}). Read the exact text below and the approval card; do not rely on the drawing.`) : null,
    !agreement.agrees ? h(Banner, { c }, `This drawing does not match the exact text (${agreement.missing.join(', ')}). Read the exact text below and the approval card; do not rely on the drawing.`) : null,
    h(
      'div',
      { style: { alignItems: 'baseline', display: 'flex', flexWrap: 'wrap', fontSize: '0.875rem', gap: 8 } },
      h(Pill, { c, tone }, label),
      card.date ? h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, card.date) : h('span', { style: muted }, 'no date'),
      h('span', { style: muted }, '·'),
      card.memo ? h('span', { style: { fontWeight: 600 } }, card.memo) : h('span', { style: muted }, 'no memo')
    ),
    destructive
      ? h(Banner, { c }, card.operation === 'delete' ? 'This entry will be deleted from QuickBooks. The lines below are what is removed.' : 'This transaction will be voided in QuickBooks. The lines below are what is voided.')
      : null,
    card.alert ? h(Banner, { c }, card.alert) : null,
    card.warnings.map((warning, index) => h(Banner, { c, key: index }, warning)),
    h(Field, { label: 'Transaction' }, edit || destructive ? `${change || `${card.entity} ${card.txnId || '?'}`} · ${edit ? 'this edits it' : card.operation === 'delete' ? 'this deletes it' : 'this voids it'} in QuickBooks` : 'New: created in QuickBooks when this is approved'),
    dateRow && !card.alert ? h(Field, { label: dateRow[0] }, dateRow[1]) : null,
    other.map(([k, v]) => h(Field, { key: k, label: k }, v)),
    card.was
      ? h(
          Field,
          { label: 'Header' },
          h('span', { style: { background: trusted ? c.remove : 'transparent', borderRadius: 3, padding: '0 4px' } }, card.was.text),
          h('span', { style: { ...muted, padding: '0 6px' } }, '→'),
          h('span', { style: { background: trusted ? c.add : 'transparent', borderRadius: 3, padding: '0 4px' } }, card.now.text)
        )
      : null,
    h(Lines, { c, card: drawn, lines: drawn.lines, name: 'after', title: destructive ? 'Entry that will be removed (as it is now)' : edit ? 'Proposed entry' : 'Entry to create', totals: card.hasSides }),
    edit && drawn.beforeLines.length ? h(Lines, { c, card: drawn, lines: drawn.beforeLines, name: 'before', title: 'Lines this edit changes or removes (as they are now)', totals: false }) : null,
    card.fields.length ? h(Fields, { c, card }) : null,
    h(Field, { label: 'Why' }, card.why || h('span', { style: muted }, 'no reason recorded')),
    h(
      'div',
      { 'data-change-set-fingerprint': fingerprint, style: { alignItems: 'baseline', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 6 } },
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, set.count > 1 ? 'Set fingerprint' : 'Fingerprint'),
      h('span', { style: { fontFamily: mono, fontWeight: 600 } }, fingerprint || '(none in the text)'),
      set.count > 1 ? h('span', { style: { ...muted, fontSize: '0.6875rem' } }, `· this change ${card.fingerprint || '-'}`) : null,
      h('span', { style: { ...muted, fontSize: '0.6875rem' } }, 'The first line of the approval card below shows the same fingerprint.')
    ),
    h('details', { 'data-change-set-details': '', style: { ...muted, fontSize: '0.6875rem' } }, h('summary', { style: { cursor: 'pointer' } }, 'Details'), h('div', { style: { paddingTop: 4 } }, `SyncToken ${card.syncToken || '-'} · ${card.entity} id ${card.txnId || '(new)'}`)),
    h(
      'details',
      { 'data-change-set-text': '', open: !agreement.agrees || undefined, style: { ...muted, fontSize: '0.6875rem' } },
      h('summary', { style: { cursor: 'pointer' } }, set.count > 1 ? `Exact text of the whole set (what the approval is held to)` : 'Exact text of this change set (what the approval is held to)'),
      h('pre', { style: { color: 'var(--ui-text-primary)', fontFamily: mono, margin: 0, maxHeight: 224, overflow: 'auto', overflowWrap: 'anywhere', paddingTop: 4, whiteSpace: 'pre-wrap' } }, card.text)
    )
  )
}

// -- status and buttons ------------------------------------------------------------------------------------------------------
function statusLine(status, set, c) {
  const verb = set.count > 1 ? `set of ${set.count}` : set.items[0].operation === 'delete' || set.items[0].operation === 'void' ? set.items[0].operation : 'change'

  switch (status.kind) {
    case 'pending':
      return { colour: c.accent, text: 'Waiting for your decision. This is the same request as the approval card below.' }
    case 'queued':
      return { colour: status.choice === 'once' ? c.green : undefined, text: status.choice === 'once' ? `Approved. It is sent when the assistant submits this ${verb}.` : `Rejected. It is declined when the assistant submits this ${verb}.` }
    case 'sending':
      return { text: 'Sending your answer…' }
    case 'approved':
      return { colour: c.green, text: set.count > 1 ? `Approved ✓ all ${set.count} changes` : 'Approved ✓' }
    case 'skipped':
      return { text: set.count > 1 ? `Rejected. Nothing was changed: none of the ${set.count} changes was sent.` : 'Rejected. Nothing was changed.' }
    case 'answered':
      return { text: 'Answered on the approval card.' }
    case 'failed':
      return { colour: c.red, text: `Could not send your answer: ${status.error || 'unknown error'}. You can answer on the approval card.` }
    default:
      return null
  }
}

const buttonBase = { borderRadius: 4, cursor: 'pointer', font: 'inherit', fontSize: '0.75rem', fontWeight: 500, lineHeight: 1.2, padding: '6px 12px' }
const Button = ({ children, onClick, disabled, kind = 'secondary', c, label, ...rest }) =>
  h(
    'button',
    {
      ...rest,
      'aria-label': label,
      disabled,
      onClick,
      style: {
        ...buttonBase,
        ...(kind === 'primary'
          ? { background: 'var(--primary, #18181b)', border: '1px solid transparent', color: 'var(--primary-foreground, #fafafa)' }
          : kind === 'danger'
            ? { background: '#dc2626', border: '1px solid transparent', color: '#fff' }
            : { background: 'transparent', border: '1px solid var(--ui-stroke-secondary)', color: 'var(--ui-text-primary)' }),
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1
      },
      type: 'button'
    },
    children
  )

const dotColour = (card, status, c) => (status.kind === 'approved' ? c.green : status.kind === 'skipped' || status.kind === 'answered' ? 'var(--ui-text-tertiary)' : status.kind === 'failed' ? c.red : isDestructive(card) ? c.red : 'var(--ui-stroke-secondary)')

// -- the card ------------------------------------------------------------------------------------------------------------------
function ChangeSetView({ claimed, id, store }) {
  const c = palette(useDark())

  useSyncExternalStore(store.subscribe, store.snapshot)
  useEffect(() => store.retain(), [store])

  const [index, setIndex] = useState(0)
  const [confirm, setConfirm] = useState(false)
  const set = cardOf(store.wire(id))
  const status = store.statusOf(id)
  const missing = !set

  // A preview this window did not see live is fetched once from the server's replay of the chat's events (see store.recover).
  useEffect(() => {
    if (!missing) {
      return undefined
    }

    void store.recover(id)

    const again = setInterval(() => void store.recover(id), 5000)

    return () => clearInterval(again)
  }, [store, id, missing])

  if (!set) {
    return h(Note, null, 'This window does not have the gateway’s preview for this change (looked it up from the chat’s recent events too). The approval card below shows the full text, so you can still decide there.')
  }

  const many = set.count > 1
  const at = Math.min(index, set.count - 1)
  const card = set.items[at]
  const buttons = store.mode() !== 'native'
  const line = statusLine(status, set, c)
  const editable = ['undecided', 'pending', 'queued', 'failed'].includes(status.kind)
  const destructive = set.destructive > 0
  const client = (set.head.find(([k]) => k === 'Client') || [])[1]
  const company = (set.head.find(([k]) => k === 'Company') || [])[1]
  const go = delta => {
    setConfirm(false)
    setIndex(Math.max(0, Math.min(set.count - 1, at + delta)))
  }
  const what = many ? `all ${set.count}` : destructive ? set.items[0].operation : ''
  const approveLabel = many ? `Approve all ${set.count}` : destructive ? `Approve ${set.items[0].operation}` : 'Approve'
  const rejectLabel = many ? `Reject all ${set.count}` : 'Reject'
  const decide = choice => (setConfirm(false), store.decide(id, choice))
  // A set with a delete or a void asks once more: a delete cannot be undone from here.
  const needsConfirm = many && destructive

  return h(
    'section',
    {
      'data-estmere-changeset': set.fingerprint,
      'data-estmere-carousel': many ? set.count : undefined,
      onKeyDown: event => {
        if (event.key === 'ArrowLeft') go(-1)
        else if (event.key === 'ArrowRight') go(1)
      },
      style: {
        border: status.kind === 'pending' ? `2px solid ${c.accent}` : '1px solid var(--ui-stroke-secondary)',
        borderRadius: 8,
        fontSize: '0.8125rem',
        lineHeight: 1.45,
        margin: '8px 0',
        maxWidth: 760,
        overflow: 'hidden'
      },
      tabIndex: -1
    },
    h(
      'header',
      { style: { alignItems: 'center', borderBottom: '1px solid var(--ui-stroke-secondary)', display: 'flex', flexWrap: 'wrap', gap: 10, padding: '8px 10px' } },
      h(
        'div',
        { style: { flex: 1, minWidth: 200 } },
        h(
          'div',
          { 'data-change-set-headline': '', style: { fontWeight: 600 } },
          isDestructive(card) ? `${card.operation.toUpperCase()} · ${card.entity}${card.txnId ? ` ${card.txnId}` : ''}${card.docNumber ? ` (${card.docNumber})` : ''}` : many ? `${card.entity} to ${card.operation}` : set.headline,
          many ? h('span', { 'data-carousel-position': '', style: { ...muted, fontWeight: 500, marginLeft: 8 } }, `${at + 1} of ${set.count}`) : null
        ),
        h('div', { style: { ...muted, fontSize: '0.6875rem' } }, [client, company, many ? `set of ${set.count}: ${set.headline.replace(/^\d+ changes?: ?/, '')}` : 'QuickBooks change set'].filter(Boolean).join(' · '))
      ),
      many
        ? h(
            'div',
            { style: { alignItems: 'center', display: 'flex', gap: 4 } },
            h(Button, { c, 'data-carousel-prev': '', disabled: at === 0, label: 'Previous change', onClick: () => go(-1) }, '‹'),
            h(Button, { c, 'data-carousel-next': '', disabled: at === set.count - 1, label: 'Next change', onClick: () => go(1) }, '›')
          )
        : null,
      h(Pill, { c, tone: destructive ? 'danger' : 'warn' }, many ? `one decision for all ${set.count}` : 'preview: not yet approved')
    ),
    many
      ? h(
          'div',
          { 'data-carousel-dots': '', style: { alignItems: 'center', borderBottom: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 6, padding: '6px 10px' } },
          set.items.map((item, i) =>
            h(
              'button',
              {
                'aria-label': `Change ${i + 1}: ${OPERATION[item.operation](item)[0]}`,
                'data-carousel-dot': status.kind,
                key: i,
                onClick: () => (setConfirm(false), setIndex(i)),
                style: {
                  alignItems: 'center',
                  background: i === at ? `color-mix(in srgb, ${dotColour(item, status, c)} 22%, transparent)` : 'transparent',
                  border: `2px solid ${dotColour(item, status, c)}`,
                  borderRadius: 999,
                  color: 'var(--ui-text-primary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  font: 'inherit',
                  fontSize: '0.6875rem',
                  fontWeight: i === at ? 700 : 500,
                  height: 24,
                  justifyContent: 'center',
                  minWidth: isDestructive(item) ? 52 : 24,
                  padding: '0 6px'
                },
                type: 'button'
              },
              isDestructive(item) ? `${item.operation.toUpperCase()} ${i + 1}` : String(i + 1)
            )
          )
        )
      : null,
    h(ItemBody, { c, card, claimed, set }),
    h(
      'footer',
      { 'data-change-set-actions': '', style: { alignItems: 'center', borderTop: '1px solid var(--ui-stroke-tertiary)', display: 'flex', flexWrap: 'wrap', gap: 8, padding: '8px 10px' } },
      line ? h('div', { 'data-change-set-status': status.kind, style: { color: line.colour || 'var(--ui-text-secondary, inherit)', flex: 1, fontSize: '0.75rem', fontWeight: 500, minWidth: 200 } }, line.text) : h('div', { style: { flex: 1 } }),
      buttons && editable
        ? confirm
          ? [
              h('span', { key: 'sure', style: { color: c.red, flex: '1 1 100%', fontSize: '0.75rem', fontWeight: 600 } }, `Approve all ${set.count} changes, including ${set.destructive} delete/void? This cannot be undone from here.`),
              h(Button, { c, 'data-action': 'confirm-cancel', key: 'cancel', onClick: () => setConfirm(false) }, 'Not yet'),
              h(Button, { c, 'data-action': 'approve-all-confirm', key: 'yes', kind: 'danger', onClick: () => decide('once') }, `Yes, approve all ${set.count}`)
            ]
          : [
              h(Button, { c, 'data-action': 'skip', key: 'skip', onClick: () => decide('deny') }, rejectLabel),
              h(Button, { c, 'data-action': 'approve', key: 'approve', kind: destructive ? 'danger' : 'primary', onClick: () => (needsConfirm ? setConfirm(true) : decide('once')) }, approveLabel)
            ]
        : null,
      !buttons && status.kind !== 'answered'
        ? h('div', { 'data-native-hint': '', style: { color: status.kind === 'pending' ? c.accent : 'var(--ui-text-secondary, inherit)', fontSize: '0.75rem', fontWeight: 600 } }, 'Approve on the card below ↓')
        : null
    ),
    many && buttons && editable && !confirm
      ? h('div', { 'data-change-set-all': '', style: { ...muted, borderTop: '1px solid var(--ui-stroke-tertiary)', fontSize: '0.6875rem', padding: '6px 10px' } }, `One approval covers all ${set.count} changes, in this order. Approving ${what} sends them one by one; each is checked, written and read back on its own.`)
      : null
  )
}

const cleanFp = value => (typeof value === 'string' && /^[0-9a-f]{8,64}$/i.test(value) ? value : '')

/** `::estmere-changeset{preview_id fingerprint}`: the agent only NAMES a preview (and the set fingerprint it expects). */
export function directiveView(store) {
  return {
    single: ({ attrs }) => {
      const id = attrs && attrs.preview_id

      return isPreviewId(id)
        ? h(ChangeSetView, { claimed: cleanFp(attrs.fingerprint), id, store })
        : h(Note, null, 'A change-set preview was named here without a valid id, so nothing is drawn. The approval card has the full text.')
    }
  }
}

function Note({ children }) {
  return h('div', { 'data-estmere-changeset-note': '', style: { ...muted, border: '1px dashed var(--ui-stroke-secondary)', borderRadius: 8, fontSize: '0.75rem', margin: '8px 0', maxWidth: 760, padding: '8px 10px' } }, children)
}
