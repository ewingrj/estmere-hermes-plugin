// Feature: QuickBooks change sets (ADR-0067). The Ledger-style card inline in the chat, a carousel for a batch, Approve / Skip answering the NATIVE approval.
//
// Areas used (all present on the Desktop members run, v0.23.4): `ctx.onEvent('tool.complete')` and `TRANSCRIPT_DIRECTIVE_AREA`, plus `host.request`
// for the two existing approval RPCs. Nothing here reaches the server except `approval.pending` and `approval.respond`.
import { directiveView } from './ui.js'
import { createStore } from './store.js'

/** @param {{ctx: any, sdk: any}} deps */
function registerQboChangeSets({ ctx, sdk }) {
  // An older Desktop without the directive area: do nothing, the approval card is complete on its own.
  if (typeof sdk.TRANSCRIPT_DIRECTIVE_AREA !== 'string') {
    return
  }

  const host = sdk.host
  const store = createStore({
    gatewayOpen: () => {
      const state = host?.state?.gateway?.get?.()

      return state === undefined || state === 'open'
    },
    request: typeof host?.request === 'function' ? (method, params) => host.request(method, params) : null,
    sessionId: () => host?.state?.focusedSessionId?.get?.() ?? host?.state?.activeSessionId?.get?.() ?? null
  })

  // A hot reload or an unload must stop this store: an old one still holding a decision would answer an approval after the new one took over.
  ctx.onDispose(() => store.dispose())

  ctx.onEvent('tool.complete', event => {
    store.ingest(event)
  })

  const views = directiveView(store)

  ctx.registerMany([
    { area: sdk.TRANSCRIPT_DIRECTIVE_AREA, data: { name: 'estmere-changeset', render: props => views.single({ attrs: props.attrs }) }, id: 'changeset' },
    { area: sdk.TRANSCRIPT_DIRECTIVE_AREA, data: { name: 'estmere-changeset-batch', render: props => views.batch({ attrs: props.attrs }) }, id: 'changeset-batch' }
  ])
}

export const qboChangeSetsFeature = { id: 'qbo-change-sets', register: registerQboChangeSets }
