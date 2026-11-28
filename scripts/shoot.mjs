// node scripts/shoot.mjs <out dir> <vite base url> [modes]
// Screenshots of the chat (members' theme nous-alt, Simple mode): the inline card, then the NATIVE approval card, in each state worth looking at.
// Needs playwright's chromium; set CHROME to a chrome/headless-shell binary when the bundled one is not installed.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

// playwright comes from the Hermes checkout's own node_modules (HERMES_DESKTOP = its apps/desktop), nothing is installed here
const { chromium } = createRequire(`${process.env.HERMES_DESKTOP}/package.json`)('@playwright/test')
const out = process.argv[2] ?? 'shots'
const base = process.argv[3] ?? 'http://127.0.0.1:5191'
const modes = (process.argv[4] ?? 'dark,light').split(',')
const click = selector => ({ click: selector })
const wait = ms => ({ wait: ms })
const status = kind => ({ waitFor: `[data-change-set-status="${kind}"]` })
const SHOTS = [
  { name: 'set-01-item-1-of-4-waiting', scenario: 'set', steps: [{ waitFor: '[data-change-set-status="pending"]' }, wait(300)] },
  { name: 'set-02-credit-memo-recode', scenario: 'set', steps: [click('[data-carousel-next]'), wait(300)] },
  { name: 'set-03-delete-in-red', scenario: 'set', steps: [click('[data-carousel-next]'), click('[data-carousel-next]'), wait(300)] },
  { name: 'set-04-void-in-red', scenario: 'set', steps: [click('[data-carousel-next]'), click('[data-carousel-next]'), click('[data-carousel-next]'), wait(300)] },
  { name: 'set-05-approve-all-confirms-delete-and-void', scenario: 'set', steps: [{ waitFor: '[data-action="approve"]' }, click('[data-action="approve"]'), wait(300)] },
  { name: 'set-06-approved', scenario: 'set', steps: [{ waitFor: '[data-action="approve"]' }, click('[data-action="approve"]'), click('[data-action="approve-all-confirm"]'), status('approved'), wait(400)] },
  { name: 'set-07-rejected', scenario: 'set', steps: [{ waitFor: '[data-action="skip"]' }, click('[data-action="skip"]'), status('skipped'), wait(400)] },
  { name: 'single-01-approve-or-reject', scenario: 'single', steps: [{ waitFor: '[data-change-set-status="pending"]' }, wait(300)] },
  { name: 'single-02-approved', scenario: 'single', steps: [{ waitFor: '[data-change-set-status="pending"]' }, click('[data-action="approve"]'), status('approved'), wait(400)] },
  { name: 'delete-01-single-delete', scenario: 'delete', steps: [{ waitFor: '[data-change-set-status="pending"]' }, wait(300)] },
  { name: 'fallback-approve-on-the-card-below', scenario: 'native', steps: [{ waitFor: '[data-native-hint]' }, wait(300)] }
]

fs.mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? undefined })
let failed = 0

for (const mode of modes) {
  const context = await browser.newContext({ colorScheme: mode, deviceScaleFactor: 2, viewport: { height: 1800, width: 1000 } })
  await context.addInitScript(m => {
    localStorage.setItem('hermes-desktop-mode-v1', m)
    localStorage.setItem('hermes-desktop-theme-v2', 'nous-alt')
    localStorage.setItem('hermes.desktop.interfaceMode.v1', 'simple')
  }, mode)

  for (const shot of SHOTS) {
    const page = await context.newPage()
    const errors = []

    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(`${base}/harness/chat.html?scenario=${shot.scenario}`, { timeout: 120000, waitUntil: 'load' })
    await page.waitForSelector('[data-harness-ready="yes"]', { timeout: 30000 })
    await page.waitForSelector('[data-estmere-changeset]', { timeout: 30000 })
    await page.waitForSelector('[data-slot="tool-approval-card"]', { timeout: 30000 })

    try {
      for (const step of shot.steps) {
        if (step.click) await page.locator(step.click).first().click({ timeout: 8000 })
        else if (step.wait) await page.waitForTimeout(step.wait)
        else if (step.waitFor) await page.waitForSelector(step.waitFor, { timeout: 15000 })
      }

      const file = path.join(out, `${shot.name}-${mode}.png`)

      await page.locator('[data-harness-thread]').screenshot({ path: file })
      console.log(file, errors.length ? `ERRORS: ${errors.slice(0, 2).join(' | ')}` : 'ok')
    } catch (error) {
      failed += 1
      console.log(`${shot.name}-${mode}: FAILED ${String(error).slice(0, 200)}`)
    }

    await page.close()
  }

  await context.close()
}

await browser.close()
process.exit(failed ? 1 : 0)
