import { z } from 'zod'

const action = z.object({
  title: z.string().trim().min(1),
  scheduledDate: z.iso.date().nullable(),
})
const row = z.object({ id: z.string().min(1), actions: z.array(action) })
const fixture = row.omit({ actions: true }).extend({
  text: z.string(),
  expected: z.array(action),
  correction: z.boolean().default(false),
})
export const corpus = z.array(fixture).min(1)

function key({ title, scheduledDate }: z.infer<typeof action>) {
  return JSON.stringify([title.normalize().toLowerCase().replace(/\s+/gu, ' '), scheduledDate])
}

export function score(data: unknown, predictions: unknown) {
  const cases = corpus.parse(data)
  const rows = z.array(row).parse(predictions)
  const byId = new Map(rows.map(r => [r.id, r.actions]))
  if (byId.size !== rows.length || rows.length !== cases.length ||
      new Set(cases.map(c => c.id)).size !== cases.length) {
    throw new Error('Expected one prediction row per unique case')
  }
  let hits = 0, extra = 0, missed = 0, corrections = 0, resolved = 0
  const failures = []
  for (const item of cases) {
    const actual = byId.get(item.id)
    if (!actual) throw new Error('Missing predictions for ' + item.id)
    const remaining = item.expected.map(key)
    const unexpected = []
    for (const proposal of actual) {
      const index = remaining.indexOf(key(proposal))
      if (index < 0) unexpected.push(proposal)
      else remaining.splice(index, 1)
    }
    hits += actual.length - unexpected.length
    extra += unexpected.length
    missed += remaining.length
    const exact = !unexpected.length && !remaining.length
    if (!exact) failures.push({ id: item.id, unexpected, missing: remaining.map(k => JSON.parse(k)) })
    if (item.correction) {
      corrections++
      if (exact) resolved++
    }
  }
  return {
    hits, extra, missed, resolved, corrections,
    precision: hits + extra ? hits / (hits + extra) : null,
    recall: hits + missed ? hits / (hits + missed) : null,
    correctionAccuracy: corrections ? resolved / corrections : null,
    failures,
  }
}
