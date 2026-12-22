import { z } from 'zod'

const language = z.enum(['he', 'en', 'de'])
export const engine = z.enum(['apple', 'whisper-small', 'whisper-base'])
type Engine = z.infer<typeof engine>
const clip = z.strictObject({
  id: z.string().min(1),
  language,
  /** What is read aloud. Empty for a recording without speech. */
  text: z.string(),
  /** Each entry lists the spellings that count as heard. */
  names: z.array(z.array(z.string().min(1)).min(1)).default([]),
  deadlines: z.array(z.array(z.string().min(1)).min(1)).default([]),
  correction: z.array(z.array(z.string().min(1)).min(1)).default([]),
})
export const clips = z.array(clip).min(1).refine(all => new Set(all.map(c => c.id)).size === all.length, 'Duplicate clip')
const run = z.strictObject({
  clip: z.string(),
  engine,
  text: z.string(),
  /** From the tap on stop to the final text. */
  finalMs: z.number().nonnegative(),
  /** The first dictation after launch, which includes loading the model. */
  cold: z.boolean(),
  memoryMB: z.number().positive().nullable(),
})
export const results = z.strictObject({
  source: z.enum(['synthetic', 'device']),
  /** Model name and iOS version. Required for real evidence. */
  device: z.string().min(1).nullable(),
  /** Per engine, measured over the whole session. Null when it was not measured. */
  session: z.partialRecord(engine, z.strictObject({
    storageMB: z.number().nonnegative().nullable(),
    batteryPercent: z.number().nonnegative().nullable(),
    offline: z.boolean(),
  })),
  runs: z.array(run).min(1),
}).refine(({ source, device }) => source === 'synthetic' || device, 'Name the device')

const words = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\u0591-\u05c7'’"״׳]/gu, '')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const contains = (text: string, phrase: string) => ` ${words(text).join(' ')} `.includes(` ${words(phrase).join(' ')} `)

/** Word edits needed to turn what was heard into what was said. */
export function wordEdits(said: string, heard: string) {
  const a = words(said)
  const b = words(heard)
  let previous = b.map((_, i) => i + 1)
  previous.unshift(0)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    previous = row
  }
  return { edits: previous[b.length], words: a.length }
}

/** Nearest rank. */
const p95 = (values: number[]) => values.length
  ? [...values].sort((x, y) => x - y)[Math.ceil(values.length * 0.95) - 1] : null

function summary(cases: z.infer<typeof clips>, runs: z.infer<typeof run>[]) {
  const total = { clips: cases.length, wordErrorRate: null as number | null, names: [0, 0], deadlines: [0, 0], corrections: [0, 0], invented: 0 }
  let edits = 0
  let said = 0
  for (const item of cases) {
    const { text } = runs.find(r => r.clip === item.id)!
    if (!item.text) { if (words(text).length) total.invented++; continue }
    const result = wordEdits(item.text, text)
    edits += result.edits
    said += result.words
    for (const [key, expected] of [['names', item.names], ['deadlines', item.deadlines], ['corrections', item.correction]] as const) {
      total[key][0] += expected.filter(spellings => spellings.some(s => contains(text, s))).length
      total[key][1] += expected.length
    }
  }
  const warm = runs.filter(r => !r.cold && cases.some(c => c.id === r.clip))
  const memory = runs.flatMap(r => r.memoryMB ?? [])
  return {
    ...total, wordErrorRate: said ? edits / said : null,
    finalMsP95: p95(warm.map(r => r.finalMs)), warmRuns: warm.length,
    peakMemoryMB: memory.length ? Math.max(...memory) : null,
  }
}

/** Fewest Hebrew clips and warm runs that can support a decision. */
export const ENOUGH = 30

export function compare(rawClips: unknown, rawResults: unknown) {
  const cases = clips.parse(rawClips)
  const data = results.parse(rawResults)
  const engines = engine.options.filter(name => data.runs.some(r => r.engine === name))
  if (!engines.includes('apple') || engines.length < 2) throw new Error('Compare Apple with at least one Whisper model')
  for (const name of engines) {
    const heard = data.runs.filter(r => r.engine === name).map(r => r.clip).sort()
    // A missing clip would flatter the engine that failed on it.
    if (JSON.stringify(heard) !== JSON.stringify(cases.map(c => c.id).sort())) throw new Error(`${name} needs exactly one run per clip`)
  }
  const report = Object.fromEntries(language.options.map(lang => {
    const spoken = cases.filter(c => c.language === lang)
    return [lang, Object.fromEntries(engines.map(name => [name, summary(spoken, data.runs.filter(r => r.engine === name))]))]
  })) as Record<z.infer<typeof language>, Partial<Record<Engine, ReturnType<typeof summary>>>>

  const missing: string[] = []
  if (data.source === 'synthetic') missing.push('real device recordings')
  if (cases.filter(c => c.language === 'he' && c.text).length < ENOUGH) missing.push(`at least ${ENOUGH} Hebrew clips`)
  for (const name of engines) {
    const session = data.session[name]
    if ((report.he[name]?.warmRuns ?? 0) < ENOUGH) missing.push(`${name}: ${ENOUGH} warm Hebrew runs`)
    if (report.he[name]?.peakMemoryMB == null) missing.push(`${name}: memory`)
    if (session?.batteryPercent == null) missing.push(`${name}: battery`)
    if (!session?.offline) missing.push(`${name}: airplane mode run`)
    if (name !== 'apple' && session?.storageMB == null) missing.push(`${name}: storage`)
  }

  const wrong = (item: ReturnType<typeof summary>) =>
    item.names[1] - item.names[0] + item.deadlines[1] - item.deadlines[0]
  const apple = report.he.apple!
  const verdicts = Object.fromEntries(engines.filter(name => name !== 'apple').map(name => {
    const whisper = report.he[name]!
    const fewer = wrong(apple) ? 1 - wrong(whisper) / wrong(apple) : 0
    const passes = fewer >= 0.2 && whisper.corrections[0] >= apple.corrections[0]
      && whisper.invented <= apple.invented && (whisper.finalMsP95 ?? Infinity) <= 2000
    return [name, { fewerNameAndDeadlineErrors: fewer, verdict: missing.length ? 'insufficient evidence' : passes ? 'continue pilot' : 'keep Apple' }]
  }))
  return { source: data.source, device: data.device, report, verdicts, missing }
}
