import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Browser } from '@playwright/test'
import { createServer } from 'vite'
import { format } from 'date-fns'

test('the app starts in a Vite development browser without server-only module errors', { timeout: 60_000 }, async () => {
  const server = await createServer({
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
    },
  })
  let browser: Browser | undefined

  try {
    await server.listen()
    const address = server.httpServer?.address()
    assert.ok(address && typeof address === 'object', 'Vite did not expose a listening port')

    browser = await chromium.launch()
    const page = await browser.newPage()
    await page.clock.install()
    const spokenText = 'For Atlas, tomorrow at ten call Danny for half an hour. Send Maya from Alpha the invoice by Friday.'
    await page.addInitScript({ content: `
      window.SpeechRecognition = class {
        // Held open, words stay interim until stop() delivers the last of them.
        stop() {
          this.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: window.heldSpeech, confidence: 1 }, isFinal: true }] })
          this.onend?.()
        }
        start() {
          this.onstart?.()
          if (window.heldSpeech !== undefined) {
            if (window.heldSpeech) this.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'For Atlas', confidence: 0 }, isFinal: false }] })
            return
          }
          this.onresult?.({
            resultIndex: 0,
            results: [{ 0: { transcript: ${JSON.stringify(spokenText)}, confidence: 1 }, isFinal: true }],
          })
          this.onend?.()
        }
      }
    ` })
    const pageErrors: string[] = []
    let reportFirstPageError: () => void
    const firstPageError = new Promise<void>((resolve) => {
      reportFirstPageError = resolve
    })
    page.on('pageerror', (error) => {
      pageErrors.push(error.message)
      reportFirstPageError()
    })

    await page.goto(`http://127.0.0.1:${address.port}/app`, { waitUntil: 'domcontentloaded' })
    await Promise.race([
      page.locator('#root > *').first().waitFor({ state: 'attached', timeout: 10_000 }),
      firstPageError,
    ])

    assert.deepEqual(pageErrors, [], `uncaught browser errors:\n${pageErrors.join('\n')}`)
    assert.ok(
      await page.locator('#root').evaluate((root) => root.childElementCount > 0),
      'React did not render into #root',
    )
    const dayCoreExports = await page.evaluate(async (modulePath) => (
      Object.keys(await import(modulePath))
    ), '/backend/src/day-summary-core.ts')
    assert.ok(
      dayCoreExports.includes('buildDaySummaryCore'),
      'the browser-safe day core did not load through Vite',
    )

    const accountId = 'browser-login-account'
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    }
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const scheduledDate = format(tomorrow, 'yyyy-MM-dd')
    const item = {
      id: 'dictated-task',
      title: 'Call Danny',
      type: 'task',
      category: 'personal',
      completed: false,
      scheduledDate,
      startTime: '10:00',
      location: null,
      duration: 30,
      repeat: 'none',
      position: null,
      isHabitInstance: false,
      originalHabitId: null,
      rolledOverFromTaskId: null,
      originalCreatedAt: null,
      googleEventId: null,
      syncedToGoogle: false,
      createdAt: tomorrow.toISOString(),
    }
    const action = {
      id: '11111111-1111-4111-8111-111111111111',
      capability: 'add_task',
      args: { title: item.title, category: item.category, startTime: item.startTime, scheduledDate },
      preview: { action: 'add_task', willCreate: { item } },
      expiresAt: tomorrow.toISOString(),
    }
    const secondAction = {
      ...action,
      id: '22222222-2222-4222-8222-222222222222',
      args: { title: 'Send invoice', category: 'work' },
      preview: { action: 'add_task', willCreate: { item: { ...item, title: 'Send invoice' } } },
    }
    let captureRequest: unknown
    let captureAttempts = 0
    let confirmed = false
    let confirmationAttempts = 0
    let archiveAvailable = false
    let cloudRequests = 0
    let offline = false
    await page.route('http://localhost:3001/api/**', async (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: corsHeaders })
        return
      }

      const path = new URL(request.url()).pathname
      if (offline && path.startsWith('/api/ai/')) return route.abort('internetdisconnected')
      const json = (body: unknown) => route.fulfill({ headers: corsHeaders, json: body })
      if (path === '/api/ai/conversations') return json([])
      if (path.startsWith('/api/ai/conversations/') && request.method() === 'PUT') return json(request.postDataJSON())
      if (path === '/api/ai/consent') {
        return json({
          state: 'accepted',
          decidedAt: tomorrow.toISOString(),
          disclosure: {
            version: 'mock', title: 'AI permission', providers: ['OpenAI'],
            introduction: 'AI processing', dataCategories: ['Dictation'],
            processing: 'Process input', storage: 'Save conversation',
            optionalUse: 'Optional', futureProviders: 'Disclose future providers',
          },
        })
      }
      if (path === '/api/ai/chat') {
        captureRequest = request.postDataJSON()
        if (++captureAttempts === 1) {
          return json({
            message: 'Ready', toolEvents: [], pendingActions: [action],
            captureContext: {
              speaker: 'self', mentions: [],
              actions: [{ deadline: null, links: [
                { mentionIndex: 0, role: 'recipient', evidence: 'Danny', reason: 'Named in the call' },
              ] }],
            },
          })
        }
        const third = { ...secondAction, id: '33333333-3333-4333-8333-333333333333', args: { ...secondAction.args, title: 'Not a task' } }
        const reply = { message: '', toolEvents: [], pendingActions: [action, secondAction, third] }
        if (captureAttempts === 3) return json(reply) // Legacy reply without context.
        const mention = (kind: string, name: string) => ({ kind, name, evidence: name })
        const link = (mentionIndex: number, role: string, evidence: string) =>
          ({ mentionIndex, role, evidence, reason: evidence })
        const project = link(2, 'subject', 'Atlas')
        return json({ ...reply, captureContext: {
          speaker: 'self',
          mentions: [mention('person', 'Danny'), mention('person', 'Maya'), mention('project', 'Atlas'), mention('company', 'Alpha')],
          actions: [
            { deadline: null, links: [link(0, 'contact', 'call Danny'), project] },
            { deadline: { date: '2027-01-01', time: null, evidence: 'by Friday' },
              links: [link(1, 'recipient', 'Send Maya'), project, link(3, 'subject', 'Alpha')] },
            { deadline: null, links: [link(3, 'subject', 'Alpha')] },
          ],
        } })
      }
      if (path === '/api/ai/chat/confirm') {
        confirmationAttempts += 1
        if (confirmationAttempts === 1) {
          return route.fulfill({ status: 503, headers: corsHeaders, json: { error: 'Try confirming again.' } })
        }
        confirmed = request.postDataJSON().actionId === action.id
        return json({ action, result: { item } })
      }
      if (path === '/api/ai/chat/cancel') return json(secondAction)
      if (path === '/api/auth/login') {
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            user: {
              id: accountId,
              email: 'local-first@example.com',
              name: 'Local First',
              role: 'user',
              authMethod: 'password',
            },
            token: 'browser-login-token',
          }),
        })
        return
      }
      if (path === '/api/account/export') {
        if (!archiveAvailable) {
          await route.fulfill({
            status: 503,
            headers: corsHeaders,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'Could not create account export' }),
          })
          return
        }
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            account: { email: 'local-first@example.com' },
            settings: [{
              user_id: accountId,
              settings: { onboardingStatus: 'skipped' },
            }],
            items: [{
              id: 'downloaded-task',
              user_id: accountId,
              title: 'Downloaded onto this device',
              type: 'task',
              category: 'personal',
              start_time: null,
              location: null,
              duration: 20,
              repeat_type: 'none',
              completed: false,
              completed_at: null,
              scheduled_date: '2026-08-25',
              position: 0,
              original_habit_id: null,
              habit_target_value: null,
              habit_target_unit: null,
              habit_outcome: null,
              overdue_notified: false,
              rolled_over_from_task_id: null,
              original_created_at: null,
              deleted_at: null,
              created_at: '2026-08-25T08:00:00.000Z',
            }],
          }),
        })
        return
      }
      if (path === '/api/credits/summary') {
        cloudRequests += 1
        await route.fulfill({
          status: 200,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({
            balance: 100,
            subscriptionBalance: 100,
            topupBalance: 0,
            usedThisMonth: 0,
            freeGrant: { state: 'claimed', kind: 'monthly', nextAvailableAt: '2026-10-01T00:00:00.000Z' },
            entitlementUsed: {
              photo: 0,
              premium: 0,
              photoCap: 100,
              premiumCap: 50,
            },
            pricing: {
              promoActive: false,
              phase: 'regular',
              priceUsd: 19,
              topUpPriceUsd: 5,
              topUpCredits: 300,
              actionPrice: { text: 1, photo: 5, premium: 10 },
              foundingMemberLimit: 100,
            },
            subscription: {
              active: true,
              pricePhase: 'regular',
              monthlyCredits: 500,
              renewalDate: null,
              lastMonthlyGrantAt: null,
              updatedAt: null,
            },
          }),
        })
        return
      }
      if (path === '/api/sync') {
        cloudRequests += 1
        await route.fulfill({
          status: 503,
          headers: corsHeaders,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Cloud exchange unavailable' }),
        })
        return
      }

      await route.fulfill({
        status: 500,
        headers: corsHeaders,
        contentType: 'application/json',
        body: JSON.stringify({ error: `Unexpected browser test request: ${path}` }),
      })
    })
    const signInWithFreshStore = async () => {
      await page.evaluate(async (modulePath) => {
        const store = await import(modulePath)
        store.setLocalStoreDriver(store.memoryDriver())
      }, '/src/lib/local/store.ts')

      await page.locator('#email').fill('local-first@example.com')
      await page.locator('#password').fill('password123')
      await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click()
    }
    await signInWithFreshStore()
    await page.getByText('Could not bring your day onto this device. Nothing was changed.').waitFor({ state: 'visible' })

    const failedLogin = await page.evaluate(async ({ servicesPath, sessionPath }) => {
      const services = await import(servicesPath)
      const session = await import(sessionPath)
      return {
        activeUserId: services.localDayUser(),
        token: session.readSessionToken(),
        rememberedUser: session.readRememberedSessionUser(),
      }
    }, {
      servicesPath: '/src/lib/local/services.ts',
      sessionPath: '/src/lib/session.ts',
    })
    assert.deepEqual(failedLogin, {
      activeUserId: null,
      token: null,
      rememberedUser: null,
    }, 'a failed account download changed the active session')

    archiveAvailable = true
    await page.locator('form').getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.locator('#email').waitFor({ state: 'detached' })

    const localLogin = await page.evaluate(async ({ servicesPath, storePath, expectedUserId }) => {
      const services = await import(servicesPath)
      const store = await import(storePath)
      const database = await store.loadLocalDatabase(expectedUserId)
      return {
        activeUserId: services.localDayUser(),
        taskTitles: database.tasks.map((task: { title: string }) => task.title),
      }
    }, {
      servicesPath: '/src/lib/local/services.ts',
      storePath: '/src/lib/local/store.ts',
      expectedUserId: accountId,
    })
    assert.equal(localLogin.activeUserId, accountId, 'login did not switch the account onto its Local day')
    assert.deepEqual(localLogin.taskTitles, ['Downloaded onto this device'])
    assert.equal(cloudRequests, 0, 'free v1 probed a Cloud entitlement or sync endpoint')
    assert.equal(
      await page.getByText(/Cloud (sync|status)/).count(),
      0,
      'free v1 rendered a Cloud status notice',
    )

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForURL('**/app/capture')
    assert.equal(await page.getByRole('navigation', { name: 'Primary' }).count(), 0, 'the one screen has no tabs')
    const shot = async (name: string) => {
      if (process.env.SPEAK_SHOTS) await page.screenshot({ path: `${process.env.SPEAK_SHOTS}/${name}.png` })
    }
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await page.waitForURL('**/app/settings')
    assert.equal(await page.getByRole('combobox', { name: 'Dictation language' }).inputValue(), 'en-US')
    // A hovered welcome notice can stay visible indefinitely. Back must still work.
    const welcome = page.getByText('Welcome back! Your day is on this device.')
    await welcome.waitFor({ state: 'visible', timeout: 2000 })
    const back = page.getByRole('link', { name: 'Back', exact: true })
    // The toast itself animates in from above. Measure its resting container.
    const noticeArea = await page.locator('#_rht_toaster').boundingBox()
    const backBox = await back.boundingBox()
    assert.ok(noticeArea && backBox && noticeArea.y >= backBox.y + backBox.height,
      'mobile notifications must leave the Back row clear')
    await shot('settings')
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    await page.waitForURL('**/app/capture')
    await page.getByRole('heading', { name: 'What did you just promise?' }).waitFor()
    await shot('speak')

    const dictation = page.getByRole('textbox', { name: 'What you need to do' })
    await page.getByRole('button', { name: 'Speak', exact: true }).click()
    await page.waitForFunction((text) => (
      document.querySelector<HTMLTextAreaElement>('[aria-label="What you need to do"]')?.value === text
    ), spokenText)
    assert.equal(await dictation.inputValue(), spokenText)
    await dictation.focus()
    await page.setViewportSize({ width: 390, height: 460 })
    const continueButton = page.getByRole('button', { name: 'Continue', exact: true })
    await page.waitForFunction(() => {
      const box = document.querySelector('[aria-label="Continue"]')?.getBoundingClientRect()
      return Boolean(box && box.bottom <= window.innerHeight)
    })
    await page.setViewportSize({ width: 390, height: 844 })
    await continueButton.click()

    const list = page.getByRole('list', { name: 'Your list' })
    await page.getByText('Could not verify the tasks. Check your words and try again.').waitFor({ timeout: 5000 })
    assert.equal(await list.count(), 0)
    assert.equal(await dictation.inputValue(), spokenText)
    // A reload drops the mock in-memory day. Reopen the same account
    // and check the persisted draft before retrying with a valid reply.
    await page.reload()
    await page.locator('#email').waitFor()
    await signInWithFreshStore()
    await page.waitForFunction(text => (
      document.querySelector<HTMLTextAreaElement>('[aria-label="What you need to do"]')?.value === text
    ), spokenText, { timeout: 3000 })
    await continueButton.click()
    await list.getByText('Tomorrow · 10:00').waitFor()
    await list.getByText('Pick a day').first().waitFor()
    const sent = captureRequest as { captureTasks: boolean; extractContext: boolean; model: string; messages: Array<{ content: string }> }
    assert.equal(sent.captureTasks, true)
    assert.equal(sent.extractContext, true)
    assert.equal(sent.model, 'gpt-5.4-mini')
    assert.deepEqual(sent.messages.map((message) => message.content), [spokenText], 'the server takes one dictation')
    const keep = page.getByRole('checkbox', { name: /Keep this transcript/ })
    assert.equal(await keep.isChecked(), false)
    const add = page.getByRole('button', { name: 'Add 3 to calendar' })
    assert.equal(await add.isDisabled(), true, 'a task without a day cannot be added')
    await page.getByRole('button', { name: 'Remove Not a task' }).click()
    const firstTask = list.getByRole('listitem').first()
    const secondTask = list.getByRole('listitem').last()
    assert.equal(await firstTask.getByText('Alpha').count(), 0)
    await firstTask.getByRole('button', { name: /Person · contact.*Danny/ }).click()
    await firstTask.getByText('call Danny', { exact: true }).waitFor({ timeout: 3000 })
    await firstTask.getByLabel('Person name').fill('Daniel')
    await firstTask.getByRole('button', { name: 'Done' }).click()
    await secondTask.getByRole('button', { name: 'Remove link to Alpha' }).click()
    assert.equal(await list.getByText('Atlas', { exact: true }).count(), 2)
    await list.getByRole('button', { name: /^Send invoice/ }).click()
    await page.getByLabel('Date', { exact: true }).fill(scheduledDate)
    await shot('review')
    // #335: leaving the screen mid-review used to drop the whole list.
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await page.waitForURL('**/app/settings')
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    await page.waitForURL('**/app/capture')
    await list.getByText('Tomorrow · 10:00').waitFor({ timeout: 5_000 })
    assert.equal(
      await page.getByRole('button', { name: 'Add 2 to calendar' }).isDisabled(),
      false,
      'the edited list came back after leaving the screen',
    )
    await firstTask.getByText('Daniel').waitFor({ timeout: 3000 })
    await secondTask.getByText('Due Fri, Jan 1').waitFor({ timeout: 3000 })
    assert.equal(await list.getByText('Alpha').count(), 0)
    const storedSources = () => page.evaluate(async path =>
      (await (await import(path)).loadLocalDatabase('browser-login-account')).captureLinks,
    '/src/lib/local/store.ts') as Promise<import('../src/lib/local/store').LocalDatabase['captureLinks']>
    assert.deepEqual(await storedSources(), [], 'review suggestions must stay outside the day')
    const storedTitles = () => page.evaluate(async (modulePath) => {
      const store = await import(modulePath)
      const database = await store.loadLocalDatabase('browser-login-account')
      return database.tasks
        .filter((task: { calendar_requested?: boolean }) => task.calendar_requested)
        .map((task: { title: string; scheduled_date: string; start_time: string | null }) => [task.title, task.scheduled_date, task.start_time])
    }, '/src/lib/local/store.ts')
    assert.deepEqual(await storedTitles(), [], 'nothing is saved before approval')
    // Simulate one interrupted save. The retry list survives without the raw
    // transcript, even between the first write and the next render.
    await page.evaluate(async path => {
      const { taskService } = await import(path)
      const addTask = taskService.addTask
      taskService.addTask = async (...args: unknown[]) => {
        const review = JSON.parse(localStorage.getItem('healthyflow:speak-review:browser-login-account')!)
        if (review.draft !== '') throw new Error('Draft still persisted during approval')
        if ((args[0] as { title: string }).title === 'Send invoice') {
          taskService.addTask = addTask
          throw new Error('Interrupted save')
        }
        return addTask(...args)
      }
    }, '/src/services/api.ts')
    await page.getByRole('button', { name: 'Add 2 to calendar' }).click()
    await list.getByText('Interrupted save').waitFor({ timeout: 5_000 })
    assert.equal((await storedTitles()).length, 1)
    assert.ok(!await page.evaluate(text => JSON.stringify(localStorage).includes(text), spokenText))
    assert.equal(await keep.count(), 0)
    await page.getByRole('button', { name: 'Add 1 to calendar' }).click()
    await page.getByRole('button', { name: 'Speak again' }).waitFor()
    assert.deepEqual(await storedTitles(), [
      ['Call Danny', scheduledDate, '10:00'],
      ['Send invoice', scheduledDate, null],
    ])
    const [call, invoice] = (await storedSources()).map(source => source.context!)
    assert.deepEqual(call.links.map(link => link.name), ['Daniel', 'Atlas'])
    assert.deepEqual(invoice.links.map(link => link.name), ['Maya', 'Atlas'])
    assert.equal(call.links[1].entityId, invoice.links[1].entityId)
    assert.equal(call.links[0].corrected, true)
    const { start, length } = call.links[0].evidence
    assert.equal(spokenText.slice(start, start + length), 'call Danny')
    assert.equal(invoice.deadline?.date, '2027-01-01')
    assert.equal(JSON.stringify([call, invoice]).includes('call Danny'), false)
    assert.equal(await page.getByText(/in your calendar\./).count(), 0, 'a calendar write is not claimed without confirmation')
    // Advance past the ten-second calendar confirmation window.
    await page.clock.fastForward(11_000)
    await page.getByRole('heading', { name: '2 saved.' }).waitFor({ timeout: 15_000 })
    const hasTranscript = () => page.evaluate(async (path) =>
      (await import(path)).transcripts.has('browser-login-account'), '/src/lib/local/transcripts.ts')
    assert.equal(await hasTranscript(), false)
    assert.ok(!await page.evaluate(text => JSON.stringify(localStorage).includes(text), spokenText))
    await shot('done')
    await page.getByRole('button', { name: 'Speak again' }).click()
    assert.equal(await dictation.inputValue(), '')
    // #336: what was dictated stays findable, with its calendar state.
    await page.getByRole('link', { name: 'History', exact: true }).click()
    await page.waitForURL('**/app/history')
    const history = page.getByRole('list', { name: 'History' })
    await history.getByText('Call Danny').waitFor({ timeout: 5_000 })
    await history.getByText('Send invoice').waitFor()
    assert.equal(await history.getByText('Waiting for calendar').count(), 2, 'no calendar is linked in this browser')
    await shot('history')
    // #345: either direction is read-only, including for a task still awaiting Calendar.
    const detail = page.getByRole('dialog')
    await history.getByRole('button', { name: /Capture · 2 tasks/ }).click()
    await detail.getByRole('heading', { name: 'Capture' }).waitFor()
    await detail.getByRole('button', { name: 'Close details' }).click()
    await history.getByRole('button', { name: /^Call Danny/ }).click()
    await detail.getByRole('heading', { name: 'Call Danny' }).waitFor()
    // Page spacing once overrode the dialog's margins and pinned it under the status bar.
    const detailBox = (await detail.boundingBox())!
    const below = 844 - detailBox.y - detailBox.height
    assert.ok(Math.abs(detailBox.y - below) < 2, `details are not centered: ${detailBox.y} above, ${below} below`)
    await shot('history-detail')
    await detail.getByRole('button', { name: 'View capture' }).click()
    await detail.getByRole('heading', { name: 'Capture' }).waitFor()
    assert.equal(await detail.getByText('Waiting for calendar').count(), 2)
    assert.equal(await detail.getByText(spokenText).count(), 0)
    await detail.getByRole('button', { name: /Send invoice/ }).click()
    await detail.getByRole('heading', { name: 'Send invoice' }).waitFor()
    await detail.getByRole('button', { name: 'Send to calendar' }).click()
    await detail.getByRole('heading', { name: 'Schedule task' }).waitFor()
    await detail.getByRole('button', { name: 'Close scheduling sheet' }).click()
    assert.equal((await storedTitles()).length, 2)
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    await page.waitForURL('**/app/capture')
    // #346: opt-in is per approval. Neither day replication, analytics nor any
    // subsequent request receives the retained text (extraction ran already).
    const privateText = 'private-sentinel-346 הכתבה'
    await dictation.fill(privateText)
    await continueButton.click()
    await list.getByRole('button', { name: 'Remove Not a task' }).click()
    await list.getByRole('button', { name: 'Remove Send invoice' }).click()
    assert.equal(await keep.isChecked(), false)
    await keep.check()
    assert.equal(await hasTranscript(), false)
    const leaks: string[] = []
    page.on('request', request => {
      if (request.postData()?.includes('private-sentinel-346') || request.url().includes('private-sentinel-346')) leaks.push('request')
    })
    page.on('console', message => {
      if (message.text().includes('private-sentinel-346')) leaks.push('console')
    })
    await page.evaluate(async (path) => {
      const { analytics } = await import(path)
      const capture = analytics.capture.bind(analytics)
      analytics.capture = (...args: unknown[]) => {
        if (JSON.stringify(args).includes('private-sentinel-346')) throw new Error('Transcript in analytics')
        return capture(...args)
      }
    }, '/src/lib/analytics/index.ts')
    await page.getByRole('button', { name: 'Add 1 to calendar' }).click()
    await page.getByRole('button', { name: 'Speak again' }).click()
    assert.equal(await hasTranscript(), true)
    assert.equal(await page.evaluate(async path => {
      const day = await (await import(path)).loadLocalDatabase('browser-login-account')
      return JSON.stringify([day, localStorage, sessionStorage]).includes('private-sentinel-346')
    }, '/src/lib/local/store.ts'), false)
    await page.getByRole('link', { name: 'History', exact: true }).click()
    await history.getByRole('button', { name: /Capture · 1 task/ }).click()
    await detail.getByText(/Transcript · only/).click()
    await detail.getByText(privateText).waitFor()
    const eraseAll = page.getByRole('button', { name: 'Erase all saved transcripts' })
    await eraseAll.waitFor({ state: 'attached' })
    await detail.getByRole('button', { name: 'Erase transcript' }).click()
    await eraseAll.waitFor({ state: 'detached' })
    assert.equal(await hasTranscript(), false)
    assert.equal(await detail.getByText(privateText).count(), 0)
    assert.equal((await storedTitles()).length, 3)
    await detail.getByRole('button', { name: 'Close details' }).click()
    assert.deepEqual(leaks, [])
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    await page.waitForURL('**/app/capture')

    // The same dictation can be approved again with no links at all.
    await dictation.fill(spokenText)
    await continueButton.click()
    await list.getByRole('button', { name: 'Remove Not a task' }).click()
    // #350: names approved earlier are offered with their source, once per mention.
    const sameAtlas = list.getByRole('group', { name: 'Is this the same Atlas?' })
    await sameAtlas.waitFor({ timeout: 3000 })
    assert.equal(await sameAtlas.count(), 1)
    await shot('review-known')
    await sameAtlas.getByRole('button', { name: /“Send invoice”.*Maya/ }).click()
    await secondTask.getByRole('group', { name: 'Is this the same Maya?' }).getByRole('button', { name: 'No, a different person' }).click()
    assert.equal(await list.getByRole('group').count(), 2, 'only the two context fieldsets remain')
    assert.equal(await list.getByRole('button', { name: /Project · seen before.*Atlas/ }).count(), 2)
    await secondTask.getByRole('button', { name: /Project.*Atlas/ }).click()
    await secondTask.getByLabel('Project name').fill('Harbor')
    await firstTask.getByText('Atlas').waitFor({ timeout: 3000 })
    await secondTask.getByRole('button', { name: /Company.*Alpha/ }).click()
    await secondTask.getByLabel('Company name').fill('Beta')
    await secondTask.getByText('Beta').waitFor({ timeout: 3000 })
    await list.getByRole('button', { name: 'Remove Send invoice' }).click()
    await firstTask.getByRole('button', { name: 'Remove link to Atlas' }).click()
    await firstTask.getByRole('button', { name: 'Remove link to Danny' }).click()
    await page.getByRole('button', { name: 'Add 1 to calendar' }).click()
    await page.getByRole('button', { name: 'Speak again' }).click()
    const sources = await storedSources()
    assert.equal(sources.length, 4)
    assert.equal(sources[3].context, undefined)
    assert.notEqual(sources[3].captureId, sources[0].captureId)

    // #351: a question is answered from this device, without AI or a new task.
    const beforeQuestion = captureAttempts
    await dictation.fill('What is still open with Nobody?')
    await continueButton.click()
    await page.getByText('No saved task is linked to “Nobody”.').waitFor({ timeout: 3000 })
    await dictation.fill('What is still open with Maya?')
    await continueButton.click()
    await page.getByRole('heading', { name: 'Open with Maya' }).waitFor({ timeout: 3000 })
    const openTasks = page.getByRole('list', { name: 'Open tasks' }).getByRole('listitem')
    assert.match(await openTasks.nth(0).innerText(), /Send invoice\s+Names Maya/)
    assert.match(await openTasks.nth(1).innerText(), /Call Danny\s+Through Atlas · linked in “Send invoice”/)
    assert.equal(captureAttempts, beforeQuestion)
    assert.equal((await storedSources()).length, 4)
    await shot('open-work')
    await page.getByRole('button', { name: 'Mark done: Send invoice' }).click()
    await page.getByText('Done: Send invoice').waitFor({ timeout: 3000 })
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Open tasks"] > li').length === 1)
    await page.getByRole('button', { name: 'Undo' }).click()
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Open tasks"] > li').length === 2)
    await page.getByRole('link', { name: 'Source: Call Danny' }).click()
    await detail.getByRole('heading', { name: 'Call Danny' }).waitFor({ timeout: 3000 })
    await detail.getByRole('button', { name: 'Close details' }).click()
    // A failed read must never look like nothing is open.
    const savedDay = await page.evaluate(async path => {
      const store = await import(path)
      const day = JSON.stringify(await store.loadLocalDatabase('browser-login-account'))
      store.setLocalStoreDriver({ ...store.memoryDriver(), read: Promise.reject.bind(Promise, new Error('Unreadable')) })
      return day
    }, '/src/lib/local/store.ts')
    await page.getByRole('link', { name: 'What’s open by name' }).click()
    await page.getByText('This does not mean nothing is open.').waitFor({ timeout: 3000 })
    await page.evaluate(async ([path, day]) => {
      const store = await import(path)
      store.setLocalStoreDriver(store.memoryDriver(day))
    }, ['/src/lib/local/store.ts', savedDay])
    await page.getByRole('button', { name: 'Retry' }).click()
    await page.getByRole('button', { name: /^Atlas.*2 open/ }).waitFor({ timeout: 3000 })
    await shot('open-names')
    await page.getByRole('link', { name: 'Back', exact: true }).click()

    // Words can be thrown away, and brought back if that was a slip.
    await dictation.fill('Wrong words')
    await page.getByRole('button', { name: 'Clear text' }).click()
    assert.equal(await dictation.inputValue(), '')
    await page.getByRole('button', { name: 'Undo clear' }).click()
    assert.equal(await dictation.inputValue(), 'Wrong words')
    await shot('speak-draft')
    await page.getByRole('button', { name: 'Clear text' }).click()

    // Sending from the recording includes the words that arrive only on stop.
    await page.evaluate(words => { (window as unknown as { heldSpeech: string }).heldSpeech = words }, spokenText)
    await page.getByRole('button', { name: 'Speak', exact: true }).click()
    const sendNow = page.getByRole('button', { name: 'Stop and continue' })
    await sendNow.waitFor({ timeout: 3000 })
    await shot('speak-listening')
    await sendNow.click()
    await list.getByText('Tomorrow · 10:00').waitFor({ timeout: 5000 })
    assert.equal((captureRequest as typeof sent).messages[0].content, spokenText)
    await page.getByRole('button', { name: 'Back to what I said' }).click()
    await page.getByRole('button', { name: 'Clear text' }).click()

    // Silence is reported, never sent.
    const attempts = captureAttempts
    await page.evaluate(() => { (window as unknown as { heldSpeech: string }).heldSpeech = '' })
    await page.getByRole('button', { name: 'Speak', exact: true }).click()
    await sendNow.click()
    await page.getByText('I didn’t hear anything. Try again.').waitFor({ timeout: 3000 })
    assert.equal(captureAttempts, attempts)
    // Without a connection the words wait on this device, and are never sent.
    offline = true
    await dictation.fill('Offline words')
    await continueButton.click()
    await page.getByText(/^No connection\. Your words are still here/).waitFor({ timeout: 5000 })
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('link', { name: 'Back', exact: true }).click()
    assert.equal(await dictation.inputValue(), 'Offline words')
    assert.equal(captureAttempts, attempts)
    offline = false
    await page.getByRole('button', { name: 'Clear text' }).click()
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await page.getByRole('link', { name: 'Full Workspace' }).click()
    await page.waitForURL('**/app/today')
    await page.getByRole('button', { name: 'Set up my day' }).click({ timeout: 5_000 })
    const firstQuestion = page.getByRole('heading', { name: 'What should I call you?' })
    const nextButton = page.getByRole('button', { name: 'Next' })
    await firstQuestion.waitFor({ state: 'visible', timeout: 5_000 })
    await nextButton.waitFor({ state: 'visible', timeout: 5_000 })
    const daySetupViewport = await Promise.all([
      firstQuestion.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom }
      }),
      nextButton.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom }
      }),
    ])
    const viewportHeight = page.viewportSize()?.height ?? 844
    assert.ok(
      daySetupViewport.every((rect) => rect.top >= 0 && rect.bottom <= viewportHeight),
      `day setup did not keep its first question and action in view: ${JSON.stringify(daySetupViewport)}`,
    )

    await page.getByRole('button', { name: 'Not now' }).click()
    const setupBannerHeading = page.getByRole('heading', { name: 'Set up your day', exact: true })
    await setupBannerHeading.waitFor({ state: 'visible', timeout: 5_000 })
    await page.getByRole('button', { name: 'Later' }).click()
    await setupBannerHeading.waitFor({ state: 'hidden', timeout: 5_000 })
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'To schedule' }).click()
    await page.getByRole('button', { name: 'Open navigation menu' }).click()
    await page.getByRole('link', { name: 'Full Workspace' }).click()
    await setupBannerHeading.waitFor({ state: 'visible', timeout: 5_000 })

    await page.evaluate(async (modulePath) => {
      const sync = await import(modulePath)
      sync.clearCloudSyncFailure()
      window.dispatchEvent(new Event('offline'))
    }, '/src/hooks/useCloudSync.ts')
    await page.waitForTimeout(100)
    assert.equal(
      await page.getByText('Cloud status unavailable. Changes are safe on this device.').count(),
      0,
      'free v1 attached a Cloud-specific offline listener',
    )
  } finally {
    await browser?.close()
    await server.close()
  }
})
