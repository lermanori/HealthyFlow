import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { knownContexts } from '../contextIndex'
import { adoptSpeakReview, loadSpeakReview, newSpeakCapture, storeSpeakReview } from '../speak'
import { clearWidgetForNewOwner } from '../widget'
import { adoptAccountDay, localDayFromExport } from './adopt'
import { createLocalTask } from './day'
import {
  clearLocalDay, emptyLocalDatabase, loadLocalDatabase, localId, memoryDriver, replaceLocalDay,
  resetLocalStore, setLocalStoreDriver, type LocalDatabase,
} from './store'
import { applyIncoming, collectDelta } from './sync'
import { transcriptStore } from './transcripts'

const NAME = 'Private Contact'
const guest = 'guest'
const account = 'account'
const evidence = { start: 0, length: 4 }
const names = (database: LocalDatabase) => knownContexts(database).map(entry => entry.name)
let disk: ReturnType<typeof memoryDriver>

async function linked(owner: string) {
  await createLocalTask(owner, { title: 'Call', type: 'task', category: 'work' }, {
    ...newSpeakCapture(owner), rowId: 'a',
    context: { confirmed: true, deadline: null, links: [
      { entityId: localId(), kind: 'person', role: 'contact', name: NAME, corrected: false, mention: evidence, evidence },
    ] },
  })
  return loadLocalDatabase(owner)
}
beforeEach(() => {
  disk = memoryDriver()
  setLocalStoreDriver(disk)
})

function storage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
    text: () => JSON.stringify([...values]),
  }
}

test('a Guest’s names follow their tasks into an account only when both days are kept', async () => {
  const device = await linked(guest)
  const server = emptyLocalDatabase(account)
  assert.deepEqual(names(adoptAccountDay(device, server, 'keep_both')), [NAME])
  const discarded = adoptAccountDay(device, server, 'discard_device')
  assert.ok(!JSON.stringify(discarded).includes(NAME))
  await replaceLocalDay(discarded, guest)
  for (const file of await disk.list()) assert.ok(!(await disk.read(file))!.includes(NAME))
})

test('signing in again keeps this device’s own names', async () => {
  const device = await linked(account)
  assert.deepEqual(names(adoptAccountDay(device, emptyLocalDatabase(account), 'keep_both')), [NAME])
})

test('names stay out of sync, and an archive cannot bring any in', async () => {
  const day = await linked(account)
  assert.ok(!JSON.stringify(collectDelta(day)).includes(NAME))
  const restored = localDayFromExport(account, { account: { email: 'a@example.com' }, items: day.tasks, captureLinks: day.captureLinks })
  assert.equal(restored.tasks.length, 1)
  assert.deepEqual(restored.captureLinks, [])
  assert.deepEqual(names(applyIncoming(day, {} as never)), [NAME])
  const removed = { ...day.tasks[0], deleted_at: '2099-01-01T00:00:00.000Z', updated_at: '2099-01-01T00:00:00.000Z' }
  assert.deepEqual(names(applyIncoming(day, { tasks: [removed] } as never)), [])
})

test('deleting one account erases its names and leaves another owner’s', async () => {
  await linked(account)
  await linked(guest)
  await clearLocalDay(account)
  resetLocalStore()
  assert.deepEqual(names(await loadLocalDatabase(account)), [])
  assert.deepEqual(names(await loadLocalDatabase(guest)), [NAME])
})

test('a Guest’s transcripts move or go with the day, and keep their expiry', async () => {
  let now = 1_000
  const store = transcriptStore(disk, () => now)
  const capture = newSpeakCapture(guest)
  await store.keep({ ...capture, draft: NAME })
  now += 5_000
  await store.handOver(guest, account, true)
  assert.equal(await store.has(guest), false)
  assert.equal(await store.read({ owner: account, captureId: capture.captureId }), NAME)
  now = 1_000 + 30 * 86_400_000
  assert.equal(await store.read({ owner: account, captureId: capture.captureId }), null)
  await store.keep({ ...capture, draft: NAME })
  await store.handOver(guest, account, false)
  assert.deepEqual(await disk.list(), [])
})

test('a Guest’s unfinished draft moves or goes with the day, never over the account’s own', () => {
  const draft = (owner: string, text: string) => ({ ...newSpeakCapture(owner), draft: text, rows: [] })
  const kept = storage()
  storeSpeakReview(kept, guest, draft(guest, NAME))
  adoptSpeakReview(kept, guest, account, true)
  assert.equal(loadSpeakReview(kept, account)?.draft, NAME)
  assert.equal(loadSpeakReview(kept, guest), null)

  const discarded = storage()
  storeSpeakReview(discarded, guest, draft(guest, NAME))
  adoptSpeakReview(discarded, guest, account, false)
  assert.ok(!discarded.text().includes(NAME))

  const both = storage()
  storeSpeakReview(both, guest, draft(guest, NAME))
  storeSpeakReview(both, account, draft(account, 'Mine'))
  adoptSpeakReview(both, guest, account, true)
  assert.equal(loadSpeakReview(both, account)?.draft, 'Mine')
})

test('the Home Screen widget is cleared whenever the day changes hands', async () => {
  let cleared = 0
  const clear = async () => { cleared++ }
  await clearWidgetForNewOwner(guest, guest, clear)
  assert.equal(cleared, 0)
  await clearWidgetForNewOwner(guest, account, clear)
  await clearWidgetForNewOwner(account, null, clear)
  assert.equal(cleared, 2)
})
