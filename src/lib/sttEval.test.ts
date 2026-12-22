import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compare, ENOUGH, wordEdits } from '../../tests/stt-eval/score'

const read = (name: string) => JSON.parse(readFileSync(new URL('../../tests/stt-eval/' + name, import.meta.url), 'utf8'))
const evidence = (whisperText: string, finalMs = 1500) => {
  const clips = Array.from({ length: ENOUGH }, (_, i) => ({ id: String(i), language: 'he', text: 'לעדכן את רע מחר', names: [['רע']], deadlines: [['מחר']] }))
  const run = (engine: string, text: string, ms: number) => clips.map(({ id }) => ({ clip: id, engine, text, finalMs: ms, cold: false, memoryMB: 900 }))
  const session = { storageMB: 490, batteryPercent: 3, offline: true }
  return [clips, {
    source: 'device', device: 'iPhone 14 Pro, iOS 27', session: { apple: session, 'whisper-small': session },
    runs: [...run('apple', 'לעדכן את ריאה מחר', 300), ...run('whisper-small', whisperText, finalMs)],
  }] as const
}

test('invented results exercise the scoring but can never recommend an engine', () => {
  const { report, verdicts, missing } = compare(read('clips.json'), read('synthetic-results.json'))
  assert.deepEqual(Object.values(verdicts).map(v => v.verdict), ['insufficient evidence', 'insufficient evidence'])
  assert.ok(missing.includes('real device recordings'))
  assert.ok(missing.includes('whisper-small: battery'))
  assert.equal(report.he.apple!.names[1] - report.he.apple!.names[0], 3)
  assert.equal(report.he['whisper-base']!.invented, 1)
  assert.equal(report.he['whisper-small']!.wordErrorRate, 0)
})

test('complete device evidence is judged against the agreed thresholds', () => {
  const verdict = (...args: Parameters<typeof evidence>) => {
    const { verdicts, missing } = compare(...evidence(...args))
    assert.deepEqual(missing, [])
    return verdicts['whisper-small'].verdict
  }
  assert.equal(verdict('לעדכן את רע מחר'), 'continue pilot')
  assert.equal(verdict('לעדכן את ריאה מחר'), 'keep Apple')
  assert.equal(verdict('לעדכן את רע מחר', 2500), 'keep Apple')
})

test('an engine cannot skip a clip it failed on', () => {
  const [clips, data] = evidence('לעדכן את רע מחר')
  assert.throws(() => compare(clips, { ...data, runs: data.runs.slice(0, -1) }), /exactly one run per clip/)
  assert.throws(() => compare(clips, { ...data, device: null }), /Name the device/)
})

test('word edits ignore case and punctuation, not words', () => {
  assert.deepEqual(wordEdits('Call Dana, today.', 'call dana today'), { edits: 0, words: 3 })
  assert.deepEqual(wordEdits('Call Dana today', 'call Diana'), { edits: 2, words: 3 })
  assert.deepEqual(wordEdits('', 'thanks'), { edits: 1, words: 0 })
})
