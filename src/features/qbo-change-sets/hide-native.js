// Hides the native approval card for the exact requests a mounted Estmere card has taken over, and nothing else.
//
// How: one <style> element in the document head holds one rule per taken-over request,
//     [data-slot="tool-approval-card"][data-request-id="<id>"] { display: none !important }
// plus a small observer that hides the empty frame the app's card stack leaves behind (marked `data-estmere-replaced`, so one `[data-estmere-replaced]` rule
// does it). Both come from attributes the Desktop puts on its own approval card (`data-slot`, `data-request-id`, `data-approval-stack`). A rule for a request
// that is not on screen matches nothing; the moment the Estmere card releases the request (a failed answer, the card unmounted, the plugin unloaded) the rule
// goes and the native card is back. It never clicks, answers or removes the native card: only `display`.
//
// If a Desktop update renames those attributes, the rules stop matching and the native card simply stays visible beside the Estmere card (two cards that
// both work), until this file is updated. It cannot hide more than the requests it was given, and it never hides an approval it has no card for.
import { isRequestId } from './store.js'

const CARD = '[data-slot="tool-approval-card"]'
const STACK = '[data-approval-stack]'

export const hideRule = requestId => `${CARD}[data-request-id="${requestId}"]`

/** @param {{store: any, document?: Document, MutationObserverImpl?: any}} deps */
export function installNativeHider({ store, document: doc = typeof document === 'undefined' ? null : document, MutationObserverImpl = typeof MutationObserver === 'undefined' ? null : MutationObserver }) {
  if (!doc) {
    return () => {}
  }

  const style = doc.createElement('style')

  style.setAttribute('data-estmere-hide-native', '')
  doc.head.appendChild(style)

  const frames = () => {
    // The stack frame around a taken-over card: hidden only when every card in that frame is taken over.
    const taken = new Set(store.claimed())

    for (const stack of doc.querySelectorAll(STACK)) {
      const cards = [...stack.querySelectorAll(CARD)]
      const allTaken = cards.length > 0 && cards.every(card => taken.has(card.getAttribute('data-request-id') || ''))

      stack.toggleAttribute('data-estmere-replaced', allTaken)
    }
  }

  const apply = () => {
    const ids = store.claimed().filter(isRequestId)

    style.textContent = [...ids.map(id => `${hideRule(id)} { display: none !important; }`), `${STACK}[data-estmere-replaced] { display: none !important; }`].join('\n')
    frames()
  }

  const stop = store.subscribe(apply)
  const observer = MutationObserverImpl ? new MutationObserverImpl(frames) : null

  observer?.observe(doc.body, { childList: true, subtree: true })
  apply()

  return () => {
    stop()
    observer?.disconnect()
    style.remove()

    for (const stack of doc.querySelectorAll(STACK)) stack.removeAttribute('data-estmere-replaced')
  }
}
