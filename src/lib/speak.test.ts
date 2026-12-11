import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextFreeSlot } from './speak'

const now = new Date('2026-12-14T10:05:00')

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
