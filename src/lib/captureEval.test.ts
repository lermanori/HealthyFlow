import assert from 'node:assert/strict'
import { it } from 'node:test'
import dev from '../../tests/capture-eval/dev.json'
import { corpus, score } from '../../tests/capture-eval/score'

const call = { title: 'Call Ann', scheduledDate: '2026-12-22' }
const pay = { title: 'Pay Joe', scheduledDate: null }
const corrected = { id: 'a', text: 'Call Ann today no tomorrow', correction: true, expected: [call] }
const quiet = { id: 'b', text: '', expected: [] }

it('scores the final correction once and penalizes abandoned dates, duplicates and silence hallucinations', () => {
  const result = score([corrected, quiet], [
    { id: 'b', actions: [pay] },
    { id: 'a', actions: [call, call, { ...call, scheduledDate: '2026-12-21' }] },
  ])
  assert.equal(result.precision, 1 / 4)
  assert.equal(result.recall, 1)
  assert.equal(result.correctionAccuracy, 0)
  assert.deepEqual(result.failures.map(f => f.id), ['a', 'b'])
})

it('uses micro recall, ignores ordering and whitespace, and preserves names', () => {
  const result = score([corrected, { ...quiet, text: 'Pay Joe and call Ann tomorrow', expected: [pay, call] }], [
    { id: 'a', actions: [{ ...call, title: 'CALL   ann' }] },
    { id: 'b', actions: [call, { ...pay, title: 'Pay Jim' }] },
  ])
  assert.equal(result.correctionAccuracy, 1)
  assert.equal(result.recall, 2 / 3)
  assert.equal(result.missed, 1)
})

it('distinguishes an explicit empty response from failed or mismatched input', () => {
  const empty = { id: 'b', actions: [] }
  const result = score([quiet], [empty])
  assert.deepEqual([result.precision, result.recall, result.correctionAccuracy], [null, null, null])
  assert.throws(() => score([quiet], []))
  assert.throws(() => score([corrected], [empty]))
  assert.throws(() => score([corrected, quiet], [empty, empty]))
  assert.throws(() => score([quiet], [{ id: 'b', actions: [{ title: 'Oops' }] }]))
})

it('validates the development corpus and counts every omission', () => {
  const cases = corpus.parse(dev)
  const result = score(cases, cases.map(({ id }) => ({ id, actions: [] })))
  assert.equal(result.missed, 9)
  assert.equal(result.corrections, 3)
  assert.equal(result.recall, 0)
})
