// node scripts/shoot-live.mjs <out dir> <vite base url>   (env WS_A, WS_B = the two runtimes' websocket urls; HERMES_DESKTOP = the checkout's apps/desktop)
// Drives harness/live.html against the two live member runtimes and writes screenshots plus a JSON of what the page showed (events.json).
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

const { chromium } = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)('@playwright/test')
const out = process.argv[2] ?? 'shots'
const base = process.argv[3] ?? 'http://127.0.0.1:5193'
const { WS_A, WS_B } = process.env
const mode = process.env.MODE ?? 'light'

fs.mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined })
const log = []
let failed = 0

async function scenario(name, params, steps) {
  if (process.env.ONLY && !name.startsWith(process.env.ONLY)) return
  const context = await browser.newContext({ colorScheme: mode, deviceScaleFactor: 1.5, viewport: { height: 1300, width: 1500 } })

  await context.addInitScript(m => {
    localStorage.setItem('hermes-desktop-mode-v1', m)
    localStorage.setItem('hermes-desktop-theme-v2', 'nous-alt')
    localStorage.setItem('hermes.desktop.interfaceMode.v1', 'simple')
  }, mode)

  const page = await context.newPage()
  const errors = []

  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => /^\[live\]|estmere/.test(m.text()) && console.log('   console:', m.text().slice(0, 200)))
  const url = `${base}/harness/live.html?a=${encodeURIComponent(WS_A)}&b=${encodeURIComponent(WS_B)}&${params}`

  try {
    await page.goto(url, { timeout: 120000, waitUntil: 'load' })
    await page.waitForSelector('[data-harness-ready="yes"],[data-harness-ready="error"]', { timeout: 90000 })

    if ((await page.getAttribute('[data-harness-ready]', 'data-harness-ready')) === 'error') throw new Error(await page.textContent('[data-harness-error]'))

    const chats = await page.evaluate(() => window.__chats)
    const facts = await steps(page)

    await page.locator('[data-harness-ready]').screenshot({ path: path.join(out, `${name}-${mode}.png`) })
    log.push({ chats, errors: errors.slice(0, 3), facts, name, params })
    console.log(name, JSON.stringify({ chats, facts }), errors.length ? `PAGE ERRORS: ${errors[0].slice(0, 160)}` : '')
  } catch (error) {
    failed += 1
    log.push({ error: String(error).slice(0, 400), name })
    console.log(`${name}: FAILED ${String(error).slice(0, 300)}`)
    await page.screenshot({ path: path.join(out, `${name}-FAILED-${mode}.png`) }).catch(() => undefined)
  }

  await context.close()
}

const display = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return e ? getComputedStyle(e).display : 'absent' }, sel)
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent?.slice(0, 160) ?? null, sel)
const nativeA = '[data-pane="a"] [data-slot="tool-approval-card"]'

// 1. The re-test's state (the app's focused chat is the OTHER connection's), the new plugin: no directive from the assistant, one card per chat.
await scenario('01-one-card-no-directive', 'plugin=new&focus=other', async page => {
  await page.waitForSelector('[data-pane="a"] [data-change-set-status="pending"]', { timeout: 60000 })
  await page.waitForSelector('[data-pane="b"] [data-change-set-status="pending"]', { timeout: 60000 })
  await page.waitForTimeout(800)

  return {
    approveButtonsInPaneA: await page.locator('[data-pane="a"] [data-action="approve"]').count(),
    approveButtonsInPaneB: await page.locator('[data-pane="b"] [data-action="approve"]').count(),
    detailsToggles: await page.locator('details, [data-change-set-details], [data-change-set-text]').count(),
    nativeCardInDom: await page.locator(nativeA).count(),
    nativeCardDisplay: await display(page, nativeA),
    nativeFrameDisplay: await display(page, '[data-pane="a"] [data-approval-stack]')
  }
})

// 2. Approve on A (the active gateway's chat), Reject on B (the second connection's chat): each answers its OWN runtime, and the runtimes prove it afterwards.
await scenario('02-approve-a-reject-b', 'plugin=new&focus=other', async page => {
  await page.waitForSelector('[data-pane="a"] [data-action="approve"]', { timeout: 60000 })
  await page.waitForSelector('[data-pane="b"] [data-action="skip"]', { timeout: 60000 })
  await page.locator('[data-pane="a"] [data-action="approve"]').click()
  await page.waitForSelector('[data-pane="a"] [data-change-set-status="approved"]', { timeout: 20000 })
  await page.locator('[data-pane="b"] [data-action="skip"]').click()
  await page.waitForSelector('[data-pane="b"] [data-change-set-status="rejected"]', { timeout: 20000 })
  await page.waitForTimeout(800)

  return { paneA: await text(page, '[data-pane="a"] [data-change-set-status]'), paneB: await text(page, '[data-pane="b"] [data-change-set-status]') }
})

// 3. No plugin: the native card is the whole story, as today.
await scenario('03-no-plugin-native-card', 'plugin=none&focus=same', async page => {
  await page.waitForSelector(nativeA, { timeout: 60000 })
  await page.waitForTimeout(500)

  return { estmereCards: await page.locator('[data-estmere-changeset]').count(), nativeCardDisplay: await display(page, nativeA) }
})

// 4. The previous release (0.1.1) in the same state, and the assistant writes its directive line late (after the approval is pending): the old card is drawn,
//    asks the active gateway about the chat that is focused on the OTHER connection (see the runtime log), and so has no working buttons.
await scenario('04-previous-release-0.1.1-same-state', 'plugin=old&focus=other&directive=1', async page => {
  await page.waitForSelector(nativeA, { timeout: 60000 })
  await page.waitForSelector('[data-pane="a"] [data-estmere-changeset]', { timeout: 30000 })
  await page.waitForTimeout(6000)

  const asked = await page.evaluate(() => window.__askActive(window.__chats.b))

  return { activeGatewayAnswersAboutChatB: asked, approveButtonsOnOldCard: await page.locator('[data-pane="a"] [data-estmere-changeset] [data-action]').count(), oldCardHint: await text(page, '[data-pane="a"] [data-native-hint]'), oldCardStatus: await text(page, '[data-pane="a"] [data-change-set-status]'), nativeCardDisplay: await display(page, nativeA) }
})

fs.writeFileSync(path.join(out, 'live-run.json'), JSON.stringify(log, null, 2))
await browser.close()
process.exit(failed ? 1 : 0)
