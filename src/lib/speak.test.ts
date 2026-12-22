import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewContexts, newSpeakCapture, loadSpeakReview, nextFreeSlot, saveReviewedTasks, storeSpeakReview, type SpeakRow } from './speak'

const now = new Date('2026-12-14T10:05:00')

const row = (id: string, title: string): SpeakRow => ({
  id, title, date: '2026-12-15', time: '10:00', category: 'work', suggested: false,
})

/** A Storage stand-in: the Speak screen only needs these three calls. */
function memoryStorage() {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

// #335: a refused calendar used to return before anything was saved.
test('every reviewed task is saved even when calendar access is refused', async () => {
  const saved: string[] = []
  const result = await saveReviewedTasks([row('a', 'Call Danny'), row('b', 'Send invoice')], {
    connectCalendar: async () => false,
    save: async (task) => { saved.push(task.title); return `task-${task.id}` },
    failed: () => 'Not saved. Try again.',
  })

  assert.deepEqual(saved, ['Call Danny', 'Send invoice'])
  assert.deepEqual(result.rows.map((task) => task.savedId), ['task-a', 'task-b'])
  assert.equal(result.calendarConnected, false)
})

test('a saved task is not saved twice, and a failed one stays open with its error', async () => {
  const saved: string[] = []
  const result = await saveReviewedTasks([{ ...row('a', 'Call Danny'), savedId: 'task-a' }, row('b', 'Send invoice')], {
    connectCalendar: async () => true,
    save: async (task) => { saved.push(task.title); throw new Error('offline') },
    failed: (error) => (error as Error).message,
  })

  assert.deepEqual(saved, ['Send invoice'])
  assert.deepEqual(result.rows.map((task) => [task.savedId, task.error]), [['task-a', undefined], [undefined, 'offline']])
  assert.equal(result.calendarConnected, true)
})

test('an unsaved review comes back after a restart, for the same account only', () => {
  const storage = memoryStorage()
  const review = {
    ...newSpeakCapture('user-1'),
    timezone: 'Asia/Tokyo',
    draft: 'Call Danny tomorrow at ten',
    rows: [row('a', 'Call Danny')],
  }
  storeSpeakReview(storage, 'user-1', review)
  assert.deepEqual(loadSpeakReview(storage, 'user-1'), review)
  assert.equal(loadSpeakReview(storage, 'user-2'), null)
  assert.throws(() => storeSpeakReview(storage, 'user-2', review))
  storage.setItem('healthyflow:speak-review:user-2', JSON.stringify(review))
  assert.equal(loadSpeakReview(storage, 'user-2'), null)
  storeSpeakReview(storage, 'user-2', null)
  assert.deepEqual(loadSpeakReview(storage, 'user-1'), review)
  storeSpeakReview(storage, 'user-1', null)
  assert.equal(loadSpeakReview(storage, 'user-1'), null)
  assert.notEqual(newSpeakCapture('user-1').captureId, review.captureId)
})

test('legacy action identifiers are replaced once, preserving saved tasks and errors', () => {
  const storage = memoryStorage()
  const rows = [{ ...row('a', 'Call'), savedId: 'saved' }, { ...row('a', 'Call'), error: 'Offline' }]
  storage.setItem('healthyflow:speak-review:u', JSON.stringify({ draft: 'Call twice', rows }))
  const review = loadSpeakReview(storage, 'u')
  assert.ok(review)
  assert.equal(review.owner, 'u')
  assert.equal(review.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.equal(review.rows[0].savedId, 'saved')
  assert.equal(review.rows[1].error, 'Offline')
  assert.notEqual(review.rows[0].id, review.rows[1].id)
  assert.deepEqual(loadSpeakReview(storage, 'u'), review)
})

test('invalid identity or rows cannot be mistaken for a legacy review', () => {
  const storage = memoryStorage()
  const review = { ...newSpeakCapture('u'), draft: 'Call', rows: [row('a', 'Call')] }
  for (const change of [{ captureId: undefined }, { timezone: 'unknown' }, { rows: [...review.rows, ...review.rows] },
    { rows: [{ ...review.rows[0], date: '2026-02-31' }] }]) {
    storage.setItem('healthyflow:speak-review:u', JSON.stringify({ ...review, ...change }))
    assert.equal(loadSpeakReview(storage, 'u'), null)
  }
})

test('a cleared or unreadable review is not restored', () => {
  const storage = memoryStorage()
  storeSpeakReview(storage, 'user-1', { ...newSpeakCapture('user-1'), draft: 'Call Danny', rows: [] })
  storeSpeakReview(storage, 'user-1', null)
  assert.equal(loadSpeakReview(storage, 'user-1'), null)

  storeSpeakReview(storage, 'user-1', { ...newSpeakCapture('user-1'), draft: 'Call Danny', rows: [] })
  const [key] = [...storage.values.keys()]
  storage.setItem(key, '{"draft": 7')
  assert.equal(loadSpeakReview(storage, 'user-1'), null)
})

test('a suggestion starts at the next half hour and skips busy time', () => {
  assert.deepEqual(
    nextFreeSlot(new Map([['2026-12-14', [{ start: 10 * 60 + 15, end: 11 * 60 + 15 }]]]), now),
    { date: '2026-12-14', time: '11:30' },
  )
})

test('a full day moves the suggestion to the next day', () => {
  assert.deepEqual(
    nextFreeSlot(new Map([['2026-12-15', []], ['2026-12-14', [{ start: 0, end: 24 * 60 }]]]), now),
    { date: '2026-12-15', time: '09:00' },
  )
})

test('no free time is reported, not invented', () => {
  assert.equal(nextFreeSlot(new Map([['2026-12-14', [{ start: 0, end: 24 * 60 }]]]), now), null)
})

test('context belongs to an identified review and same-name mentions remain distinct', () => {
  const storage = memoryStorage()
  const draft = 'Ask Alex and call Alex'
  const person = { kind: 'person', name: 'Alex', evidence: 'Alex' } as const
  const contexts = reviewContexts({
    speaker: 'self', mentions: [person, person],
    actions: ['Ask Alex', 'call Alex'].map((evidence, mentionIndex) => ({
      deadline: null, links: [{ role: 'contact', mentionIndex, evidence, reason: evidence }],
    })),
  }, draft)
  assert.notEqual(contexts[0].links[0].entityId, contexts[1].links[0].entityId)
  assert.deepEqual(contexts.map(action => action.links[0].mention.start),
    [draft.indexOf('Alex'), draft.lastIndexOf('Alex')])
  const rows = contexts.map((context, i) => ({ ...row(String(i), 'Call'), context }))
  const review = { ...newSpeakCapture('u'), draft, rows }
  storeSpeakReview(storage, 'u', review)
  assert.deepEqual(loadSpeakReview(storage, 'u'), review)
  storage.setItem('healthyflow:speak-review:other', JSON.stringify(review))
  assert.equal(loadSpeakReview(storage, 'other'), null)
  storage.setItem('healthyflow:speak-review:other', JSON.stringify({ draft, rows }))
  assert.equal(loadSpeakReview(storage, 'other')?.rows[0].context, undefined)
})

test('a repeated name points at its own place even when the quotes are identical or out of order', () => {
  const draft = 'Alex pays, then Alex signs'
  const person = { kind: 'person', name: 'Alex', evidence: 'Alex' } as const
  const starts = (quotes: string[]) => reviewContexts({
    speaker: 'self', mentions: quotes.map(() => person),
    actions: quotes.map((evidence, mentionIndex) => ({
      deadline: null, links: [{ role: 'contact', mentionIndex, evidence, reason: evidence }],
    })),
  }, draft).map(({ links: [link] }) => [link.mention.start, link.evidence.start])
  assert.deepEqual(starts(['Alex', 'Alex']), [[0, 0], [16, 16]])
  assert.deepEqual(starts(['Alex signs', 'Alex pays']), [[16, 16], [0, 0]])
  // More mentions than occurrences still resolve to words that were said.
  assert.deepEqual(starts(['Alex', 'Alex', 'Alex']), [[0, 0], [16, 16], [0, 0]])
})
