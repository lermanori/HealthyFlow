import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { syncLocalDayWithDeviceCalendar, type DeviceCalendarLinkedEvent } from '../deviceCalendar'
import { newSpeakCapture, saveReviewedTasks, type SpeakRow } from '../speak'
import { createLocalTask } from './day'
import { collectDelta } from './sync'
import { loadLocalDatabase, memoryDriver, resetLocalStore, setLocalStoreDriver } from './store'

const owner = 'guest'
const capture = newSpeakCapture(owner)
const row = (id: string): SpeakRow => ({
  id, title: 'Call', date: '2026-12-22', time: '10:00', category: 'work', suggested: false,
})
const input = {
  title: 'Call', type: 'task', category: 'work', scheduledDate: '2026-12-22',
  startTime: '10:00', calendarRequested: true,
} as const
const source = (rowId: string) => ({ owner, captureId: capture.captureId, rowId })
const save = async (item: SpeakRow) => (await createLocalTask(owner, input, source(item.id))).id
let disk: ReturnType<typeof memoryDriver>
let writes: number
beforeEach(() => {
  disk = memoryDriver()
  writes = 0
  const write = disk.write
  disk.write = async (name, contents) => {
    writes++
    await write(name, contents)
  }
  setLocalStoreDriver(disk)
})

test('crash after the first commit leaves its source and task together even with a stale review', async () => {
  const stale = [row('a'), row('b')]
  const first = await save(stale[0])
  resetLocalStore()
  const retry = await saveReviewedTasks(stale, {
    connectCalendar: async () => false, save, failed: String,
  })
  assert.equal(retry.rows[0].savedId, first)
  assert.ok(retry.rows[1].savedId)
  assert.notEqual(retry.rows[1].savedId, first)
  assert.equal(writes, 2)
  resetLocalStore()
  const day = await loadLocalDatabase(owner)
  assert.equal(day.tasks.length, 2)
  assert.deepEqual(day.captureLinks, [
    { captureId: capture.captureId, rowId: 'a', taskId: first },
    { captureId: capture.captureId, rowId: 'b', taskId: retry.rows[1].savedId },
  ])
  assert.ok(!JSON.stringify(collectDelta(day)).includes(capture.captureId))
})

test('double tap and a simultaneous distinct row preserve both tasks exactly once', async () => {
  const [first, again, other] = await Promise.all([save(row('a')), save(row('a')), save(row('b'))])
  assert.equal(first, again)
  assert.notEqual(first, other)
  assert.equal(writes, 2)
  resetLocalStore()
  assert.deepEqual((await loadLocalDatabase(owner)).tasks.map(task => task.id), [first, other])
})

test('same row ID in another capture is independent, wrong account is rejected', async () => {
  const first = await save(row('a'))
  const second = await createLocalTask(owner, input, { ...source('a'), captureId: newSpeakCapture(owner).captureId })
  assert.notEqual(first, second.id)
  await assert.rejects(createLocalTask('other', input, source('a')))
  assert.equal(writes, 2)
})

test('a version 5 day keeps its old tasks without inferring sources from titles', async () => {
  const old = await createLocalTask(owner, input)
  disk.contents = JSON.stringify({ version: 5, userId: owner, tasks: [old] })
  resetLocalStore()
  const day = await loadLocalDatabase(owner)
  assert.equal(day.version, 6)
  assert.deepEqual(day.captureLinks, [])
  assert.deepEqual(day.tasks, [old])
  assert.notEqual(await save(row('a')), old.id)
})

test('an unacknowledged local write is checked on disk before trying again', async () => {
  const write = disk.write
  disk.write = async (name, contents) => {
    await write(name, contents)
    throw new Error('Lost reply')
  }
  await assert.rejects(save(row('a')), /Lost reply/)
  disk.write = write
  const id = await save(row('a'))
  assert.equal(writes, 1)
  assert.deepEqual((await loadLocalDatabase(owner)).tasks.map(task => task.id), [id])
})

test('denial, retry of just the failed row, reconnect and a lost calendar reply keep one event per task', async () => {
  const write = disk.write
  disk.write = async (name, contents) => {
    if (writes === 1) throw new Error('Storage full')
    await write(name, contents)
  }
  const first = await saveReviewedTasks([row('a'), row('b')], {
    connectCalendar: async () => false, save, failed: String,
  })
  assert.ok(first.rows[0].savedId)
  assert.match(first.rows[1].error!, /Storage full/)
  disk.write = write

  let denied = true
  const events = new Map<string, string>()
  const linked = new Map<string, DeviceCalendarLinkedEvent>()
  const attempts: string[] = []
  const reconcile = () => syncLocalDayWithDeviceCalendar(owner, {
    readLinked: async (ids) => denied
      ? { state: 'not_connected', reason: 'denied' }
      : { state: 'read', events: ids.map(eventIdentifier =>
          linked.get(eventIdentifier) ?? { state: 'missing' as const, eventIdentifier }) },
    upsert: async ({ itemId, title, scheduledDate, startTime, durationMinutes, location }) => {
      attempts.push(itemId)
      // EventKit looks up the healthyflow://item marker before creating.
      const eventIdentifier = events.get(itemId) ?? 'event-' + attempts.length
      events.set(itemId, eventIdentifier)
      linked.set(eventIdentifier, {
        state: 'present', eventIdentifier, title, scheduledDate, startTime,
        durationMinutes, location, lastModifiedAt: null,
      })
      if (attempts.length === 1) return { state: 'failed', reason: 'Lost reply' }
      return { state: 'synced', eventIdentifier }
    },
    remove: async () => assert.fail('No event should be removed'),
  })
  assert.deepEqual(await reconcile(), { state: 'not_connected', reason: 'denied' })
  assert.equal(events.size, 0)
  denied = false
  const retried: string[] = []
  const second = await saveReviewedTasks(first.rows, {
    connectCalendar: async () => true,
    save: async item => { retried.push(item.id); return save(item) },
    failed: String,
  })
  assert.deepEqual(retried, ['b'])
  const ids = second.rows.map(item => item.savedId)
  assert.deepEqual(await reconcile(), { state: 'connected', failures: [ids[0]] })
  resetLocalStore()
  assert.deepEqual(await reconcile(), { state: 'connected', failures: [] })
  assert.deepEqual(attempts, [...ids, ids[0]])
  assert.deepEqual([...events.keys()], ids)
})

test('only confirmed links survive a restart, together with the task and outside sync', async () => {
  const evidence = { start: 2, length: 4 }
  const link = {
    entityId: newSpeakCapture(owner).captureId, kind: 'person', role: 'contact',
    name: 'Local contact', corrected: true, mention: evidence, evidence,
  } as const
  const context = { confirmed: true as const, links: [link], deadline: null }
  const approved = { ...source('a'), context }
  for (const invalid of [
    { ...context, confirmed: false },
    { ...context, links: [{ ...link, evidence: undefined }] },
    { ...context, links: [{ ...link, name: '  ' }] },
  ]) {
    await assert.rejects(createLocalTask(owner, input, { ...approved, context: invalid } as typeof approved))
  }
  await assert.rejects(createLocalTask('other', input, approved))
  assert.equal(writes, 0)
  const task = await createLocalTask(owner, input, approved)
  resetLocalStore()
  assert.equal(await save(row('a')), task.id)
  const day = await loadLocalDatabase(owner)
  assert.equal(writes, 1)
  assert.deepEqual(day.captureLinks[0].context, context)
  assert.ok(!JSON.stringify([day.tasks, collectDelta(day)]).includes(link.name))
})
