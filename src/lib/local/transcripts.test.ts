import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newSpeakCapture } from '../speak'
import { memoryDriver } from './store'
import { transcriptStore } from './transcripts'

const text = 'Private words שלא נכנסים למשימה'
const capture = newSpeakCapture('guest')
const month = 30 * 86_400_000

test('only approved text is written, isolated by both owner and capture, and retries never renew it', async () => {
  const disk = memoryDriver()
  let now = Date.now()
  const store = transcriptStore(disk, () => now)
  const review = { ...capture, draft: text, audio: 'never' }
  await store.keep(review)
  assert.equal(disk.contents, text)
  assert.equal(await store.read({ ...capture, owner: 'guest2' }), null)
  assert.equal(await store.read(newSpeakCapture('guest')), null)
  now += month - 1
  await store.keep({ ...capture, draft: 'changed' })
  assert.equal(await transcriptStore(disk, () => now).read(capture), text)
  now++
  assert.equal(await store.read(capture), null)
  assert.deepEqual(await disk.list(), [])
})

test('expiry at startup sweeps signed-out owners without opening any text or touching day files', async () => {
  const disk = memoryDriver('day')
  let now = Date.now()
  const store = transcriptStore(disk, () => now)
  await store.keep({ ...capture, draft: text })
  now += month
  const other = newSpeakCapture('other')
  await store.keep({ ...other, draft: 'new' })
  disk.read = async () => { throw new Error('read failed') }
  assert.equal(await store.sweep(), now + month)
  assert.equal((await disk.list()).length, 2)
  await assert.rejects(store.read(other), /read failed/)
  now += month
  assert.equal(await store.sweep(), null)
  assert.equal(disk.contents, 'day')
})

test('immediate erase works per capture or owner even when no linked task remains', async () => {
  const disk = memoryDriver()
  const store = transcriptStore(disk)
  const other = newSpeakCapture('guest2')
  const second = newSpeakCapture(capture.owner)
  for (const item of [capture, second, other]) await store.keep({ ...item, draft: text })
  await store.erase(capture.owner, capture.captureId)
  assert.equal(await store.read(capture), null)
  assert.equal(await store.read(second), text)
  await store.erase(capture.owner)
  assert.equal(await store.read(second), null)
  assert.equal(await store.read(other), text)
  disk.remove = async () => { throw new Error('erase failed') }
  await assert.rejects(store.erase(other.owner), /erase failed/)
})

test('deleting an account also erases a write already queued for that account', async () => {
  const disk = memoryDriver()
  const store = transcriptStore(disk)
  await Promise.all([store.keep({ ...capture, draft: text }), store.erase(capture.owner)])
  assert.equal(await store.has(capture.owner), false)
  assert.deepEqual(await disk.list(), [])
})
