/**
 * Real screens of the Speak flow for the landing page and the ads.
 * The app is real; the account, the spoken sentence and the AI answer are synthetic.
 *   node scripts/capture-speak-shots.mjs
 */
import { mkdirSync } from 'node:fs'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const OUT = 'public/landing/speak'
const SENTENCE = 'Call Dana tomorrow at ten, send Tom the quote by Thursday, pay the venue on Friday, meet Lena Monday at three, and lunch with Max on the sixteenth at one.'
const TASKS = [
  ['Call Dana', '2026-12-09', '10:00'],
  ['Send Tom the quote', '2026-12-10', null],
  ['Pay the venue', '2026-12-11', null],
  ['Meet Lena', '2026-12-14', '15:00'],
  ['Lunch with Max', '2026-12-16', '13:00'],
]
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,OPTIONS' }
const user = { id: 'demo', email: 'demo@example.com', name: 'Demo', role: 'user', authMethod: 'password' }

mkdirSync(OUT, { recursive: true })
const server = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark' })
  await page.clock.install({ time: new Date('2026-12-08T09:41:00') })
  await page.addInitScript(`window.SpeechRecognition = class {
    start() { this.onstart?.(); this.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: ${JSON.stringify(SENTENCE)}, confidence: 1 }, isFinal: true }] }); window.endSpeech = () => this.onend?.() }
    stop() { this.onend?.() }
  }`)
  await page.route('http://localhost:3001/api/**', (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const path = new URL(request.url()).pathname
    const json = (body) => route.fulfill({ headers: cors, json: body })
    if (path === '/api/auth/login') return json({ user, token: 'demo-token' })
    if (path === '/api/account/export') return json({ account: { email: user.email }, settings: [{ user_id: user.id, settings: { onboardingStatus: 'skipped' } }], items: [] })
    if (path === '/api/ai/consent') return json({ state: 'accepted', decidedAt: '2026-12-08T08:00:00.000Z', disclosure: { version: 'demo', title: 'AI', providers: ['OpenAI'], introduction: 'AI', dataCategories: ['Dictation'], processing: 'x', storage: 'x', optionalUse: 'x', futureProviders: 'x' } })
    if (path === '/api/ai/chat') return json({ message: 'ok', toolEvents: [], pendingActions: TASKS.map(([title, scheduledDate, startTime], index) => ({ id: `task-${index}`, capability: 'add_task', args: { title, scheduledDate, startTime, category: 'work' }, preview: {}, expiresAt: '2026-12-09T00:00:00.000Z' })) })
    return route.fulfill({ status: 503, headers: cors, json: { error: 'Outside this capture.' } })
  })
  await page.goto(`${origin}/app`)
  await page.evaluate(async () => {
    const store = await import('/src/lib/local/store.ts')
    store.setLocalStoreDriver(store.memoryDriver())
  })
  await page.locator('#email').fill(user.email)
  await page.locator('#password').fill('password123')
  await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('heading', { name: 'What did you just promise?' }).waitFor()
  await page.clock.runFor(15_000)
  await page.waitForTimeout(1500)
  const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` })
  await shot('speak')
  await page.getByRole('button', { name: 'Speak', exact: true }).click()
  await page.getByRole('heading', { name: 'I’m listening.' }).waitFor()
  await page.waitForTimeout(300)
  await shot('listening')
  await page.evaluate(() => window.endSpeech())
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Add 5 to calendar' }).waitFor()
  await page.waitForTimeout(300)
  await shot('review')
} finally {
  await browser.close()
  await server.close()
}
